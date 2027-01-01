const { randomUUID, createHash } = require('node:crypto');
const { isDeepStrictEqual: same } = require('node:util');
const { assessHealth, nextAction, hasDestinationMismatch } = require('./backup-health');

const hash = config => createHash('sha256').update(JSON.stringify(config)).digest('hex');
// Notification receipts may change while an interrupted check awaits reconciliation.
const scheduledBinding = (enrollment, journal) => hash([enrollment,journal.slotId,journal.attempts,journal.pending]);
const text = value => typeof value === 'string' && Boolean(value.trim());
const utc = value => text(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const fields = ['destinationId','computerId','volumeUniqueId','folderName','sourceFingerprint'];
const failures = ['access','low-space','source','warning','partial','interrupted','integrity','failed','busy','transient'];

function scheduleOf(value) {
  const { frequency, time, dayOfWeek } = value || {};
  if (typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  if (frequency === 'daily') return { frequency, time };
  if (frequency === 'weekly' && ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].includes(dayOfWeek)) {
    return { frequency, time, dayOfWeek };
  }
  return null;
}

function validState(value) {
  const { enrollment:e, journal:j } = value || {};
  if (value?.version === 2) {
    const r = value.replacement;
    return e===undefined && j===undefined && utc(r?.startedAt) && text(r.previousId) && text(r.destinationId) &&
      text(r.volumeUniqueId) && text(r.previousVolumeUniqueId) && r.previousId !== r.destinationId &&
      (r.proposal === null || (scheduleOf(r.proposal?.schedule) && typeof r.proposal.reminders === 'boolean' &&
        ['computerId','sourceFingerprint'].every(k=>text(r.proposal[k])))) && value.checksum === hash(r);
  }
  if (value?.replacement !== undefined) return false;
  if (value?.version !== 1 || !Array.isArray(j?.receipts) || !j.receipts.every(text)) return false;
  if (e === null) return same(j, { receipts:[] });
  // Detect partial/corrupt records, including dropped pending or retry fields.
  // This is not authentication against an attacker with local write access.
  if (value.checksum !== hash([e,j])) return false;
  if (e?.enabled !== true || !utc(e.enrolledAt) || !scheduleOf(e.schedule) ||
      !fields.every(k=>text(e[k])) || !text(e.destinationHash)) return false;
  if (j.slotId === undefined) return same(j,{ receipts:j.receipts });
  if (!text(j.slotId) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(j.slotId) ||
      !utc(j.slotId+':00.000Z') || !j.slotId.endsWith(e.schedule.time) || ![1,2,3].includes(j.attempts)) return false;
  if ((j.failureCode !== undefined || j.firstFailureAt !== undefined) &&
      (!failures.includes(j.failureCode) || !utc(j.firstFailureAt))) return false;
  return j.pending === undefined || (utc(j.pending?.startedAt) &&
    ['operationId','priorTransactionId','priorManifestId','configHash'].every(k=>text(j.pending[k])));
}

function ready(input) {
  const { config, catalog, lastClean, lastAttempt } = input;
  if (config.destination.backupFormatVersion !== 2 || !lastClean || !text(lastClean.operationId) ||
      !utc(lastClean.verifiedAt) || !fields.every(k=>text(lastClean[k])) ||
      catalog?.repositories?.find(r=>r.ownedByCurrentComputer)?.capabilities?.manualBackup !== true) return false;
  const health = assessHealth({ ...input, enrollment:null, journal:{} });
  if (health.issues.some(issue=>issue !== 'manual' && issue !== 'failed' && issue !== 'access' && issue !== 'low-space')) return false;
  return !lastAttempt || lastAttempt.outcome !== 'committed' || lastAttempt.operationId === lastClean.operationId;
}

function createBackupController(ports) {
  const { service, store, tasks } = ports;
  const now = () => ports.now().getTime();
  let approval, queue = Promise.resolve();
  const serial = fn => {
    const result = queue.then(fn);
    queue = result.catch(()=>{});
    return result;
  };
  const inspect = async timing => {
    try { return await tasks.inspect(timing); } catch { return {verified:false,calendar:null}; }
  };
  function inspectSchedule(enrollment,state) {
    const verifiedMs = Date.parse(state.lastClean?.verifiedAt) || 0;
    return inspect({
      after:Math.max(Date.parse(enrollment.enrolledAt), verifiedMs),
      schedule:enrollment.schedule, verifiedMs,
      attemptMs:Date.parse(state.lastAttempt?.attemptedAt) || 0
    });
  }
  let lastInspection;
  async function read(projection) {
    let saved;
    try { saved = await store.read(); } catch { saved = false; }
    const invalid = saved !== null && !validState(saved);
    const { enrollment=null, journal={receipts:[]}, replacement=null } = invalid ? {} : saved || {};
    const config = await ports.readConfig();
    const state = projection ?? await service.getState({refresh:true,strictFresh:true});
    if (!same(config,await ports.readConfig())) throw Error('Backup selection changed.');
    // Reuse evidence only for a read-only progress projection. Authorizing
    // a write and all ordinary health checks still inspect Windows afresh.
    let taskState = null;
    if (enrollment) {
      if (projection?.activeOperation && same(lastInspection?.enrollment,enrollment)) {
        taskState = lastInspection.taskState;
      } else {
        taskState = await inspectSchedule(enrollment,state);
        lastInspection = {enrollment,taskState};
      }
    }
    const cleanupNeeded = !invalid && !enrollment && saved?.cleanupNeeded === true;
    const input = { ...state, config, status:await ports.readStatus(), now:now(), enrollment, journal, taskState, invalid, cleanupNeeded, replacement };
    if (enrollment) {
      const destinationChanged = hash(config.destination)!==enrollment.destinationHash;
      input.destinationChanged = destinationChanged;
      const notReady = state.catalog?.state==='committed' && !ready(input);
      // Keep inspection evidence separate from authorization. A changed
      // destination must still fail the task gate, including during settlement.
      input.destinationMismatchOnly = destinationChanged && !notReady && taskState?.verified === true;
      if (destinationChanged || notReady) input.taskState = {...taskState,verified:false};
    }
    return input;
  }
  async function writeChecked(state) {
    await store.write(state);
    if (!same(state,await store.read())) throw Error('Automatic backup settings were not saved.');
  }

  async function confirmReplacement(id) {
    approval=null;
    const prior=await store.read();
    if (prior !== null && (!validState(prior) || prior.journal?.pending || prior.cleanupNeeded)) {
      throw Error('Resolve automatic backup issues before replacing the drive.');
    }
    return service.commitReplacement(id,async (config,destination)=>{
      if (!same(prior,await store.read())) throw Error('Automation changed during review.');
      const e=prior?.enrollment;
      const proposal=typeof e?.reminders==='boolean' ? {
        schedule:scheduleOf(e.schedule), reminders:e.reminders, computerId:e.computerId, sourceFingerprint:e.sourceFingerprint
      } : prior?.replacement?.proposal ?? null;
      const replacement={proposal,previousId:config.destination.id,previousVolumeUniqueId:config.destination.volumeUniqueId,
        previousOperationId:(await ports.readStatus()).appBackups?.[config.destination.id]?.lastClean?.operationId ?? null,
        destinationId:destination.id,volumeUniqueId:destination.volumeUniqueId,startedAt:destination.manualBetaConfirmedAt};
      // No executable enrollment in this state, even if the config write never lands.
      const state={version:2,replacement,checksum:hash(replacement)};
      if (!validState(state)) throw Error('Cannot confirm replacement.');
      await writeChecked(state);
    });
  }

  function replacementInfo(input) {
    const {replacement:r,config,lastAttempt:a,lastClean:c,lastCommitted:v,enrollment}=input;
    if (!r && !hasDestinationMismatch(input)) return null;
    const proposal=r ? r.proposal : enrollment;
    const d=config.destination;
    const durable=input.status?.appBackups?.[d.id];
    const selected=!r || (d.id===r.destinationId && d.volumeUniqueId===r.volumeUniqueId) ||
      (d.id===r.previousId && d.volumeUniqueId===r.previousVolumeUniqueId && c?.operationId!==r.previousOperationId);
    // Another remembered set may start a new schedule, never inherit the proposal.
    const otherKnown=r && d.id!==r.destinationId && d.id!==r.previousId &&
      config.knownDestinations?.some(k=>k.id===d.id && k.backupFormatVersion===2 && k.volumeUniqueId===d.volumeUniqueId);
    const checked=Date.parse(input.catalog?.checkedAtUtc);
    const verified=Boolean((selected || otherKnown) && !input.activeOperation && !input.journal.pending && ready(input) &&
      input.catalog.backupFormatVersion===2 && input.catalog.lastKnown===false &&
      checked>=Date.parse(c.verifiedAt) && checked<=input.now &&
      a?.freshScan===true && !Object.hasOwn(a,'scheduledBinding') && a.operationId===c.operationId &&
      (a.outcome==='verified-unchanged' || (a.outcome==='committed' && a.manualRun===true)) && utc(a.attemptedAt) &&
      (!r || a.attemptedAt>=r.startedAt) && a.attemptedAt<=c.verifiedAt && a.verifiedAt===c.verifiedAt &&
      a.destinationId===d.id && a.transactionId===c.transactionId && v?.transactionId===c.transactionId &&
      v.destinationId===d.id && v.committedAt===c.committedAt && same(durable?.lastAttempt,a) &&
      same(durable?.lastClean,c) && same(durable?.lastCommitted,v));
    const canReuse=verified && selected && typeof proposal?.reminders==='boolean' &&
      proposal.computerId===c.computerId && proposal.sourceFingerprint===c.sourceFingerprint;
    if (!r && !canReuse) return null;
    return {pending:true,previousId:r?.previousId ?? enrollment?.destinationId,
      destinationId:r?.destinationId ?? d.id,ready:verified,canReuse};
  }

  function health(input) {
    const {notificationKey,notificationReceipts,...summary} = assessHealth(input);
    if (input.invalid) {
      summary.issues.unshift('setup');
      Object.assign(summary,{level:'warning',title:'Automatic backups need attention',
        action:'Review automatic backups in Settings.',message:'Review automatic backups in Settings. Get help in DataSafe.'});
    }
    if (input.cleanupNeeded) {
      const title = 'Automatic backups are off';
      const action = 'Retry Windows checker removal in Settings. Get help if removal still fails.';
      summary.issues.unshift('cleanup');
      Object.assign(summary,{level:'warning', title, action, message:title + '. ' + action});
    }
    const replacement=replacementInfo(input);
    if (replacement) {
      summary.replacement=replacement;
      if (input.replacement && !input.activeOperation) {
        const title='Automatic backups are paused';
        const action=replacement.ready ? 'Review the schedule in Settings.' : 'Complete a manual backup or switch back to your previous drive.';
        Object.assign(summary,{level:'warning',title,action,message:title+'. '+action});
      }
    }
    return {...summary, cleanupNeeded:input.cleanupNeeded, enabled:Boolean(input.enrollment), schedule:scheduleOf(input.enrollment?.schedule),
      reminders:(input.enrollment?.reminders ?? input.config.reminders?.enabled) === true};
  }
  function evidence(input) {
    if (input.activeOperation || input.journal.pending || !ready(input) || replacementInfo(input)?.ready===false ||
        input.lastAttempt?.operationId !== input.lastClean.operationId ||
        !['committed','verified-unchanged'].includes(input.lastAttempt.outcome)) {
      throw Error('Run a verified manual backup before enabling automatic backups.');
    }
    return hash([input.config,input.lastClean,input.lastAttempt,input.lastCommitted,input.replacement,input.enrollment]);
  }
  async function review() {
    approval = null;
    const input = await read();
    approval = { reviewId:randomUUID(), evidence:evidence(input), at:now() };
    return { reviewId:approval.reviewId, jobs:input.config.jobs.filter(j=>j.enabled),
      destination:input.config.destination, verifiedAt:input.lastClean.verifiedAt };
  }
  async function reviewReplacementSchedule() {
    approval=null;
    const input=await read();
    if (!replacementInfo(input)?.canReuse) throw Error('Complete a manual backup or set up a new schedule.');
    const proposal=input.replacement?.proposal ?? input.enrollment;
    const schedule={...scheduleOf(proposal.schedule),reminders:proposal.reminders};
    const {destination,jobs}=input.config;
    approval={reviewId:randomUUID(),evidence:evidence(input),at:now(),schedule};
    return {reviewId:approval.reviewId,schedule:{...schedule},verifiedAt:input.lastClean.verifiedAt,
      drive:(destination.driveLetter+': '+(destination.label || '')).trim(),
      sources:jobs.filter(j=>j.enabled).map(j=>String(j.path || j.name || 'Unnamed item'))};
  }
  async function resolveReplacement(id,choice,requested) {
    const token=approval;
    if (!token?.schedule || token.reviewId!==id || !['reuse','edit','off'].includes(choice) ||
        (choice==='edit' ? typeof requested?.reminders!=='boolean' : requested!=null)) {
      approval=null;
      throw Error('Review the schedule again.');
    }
    if (choice!=='off') return enable(id,choice==='reuse' ? token.schedule : requested,true);
    approval=null;
    const input=await read();
    if (now()<token.at || now()-token.at>600000 || !replacementInfo(input)?.canReuse ||
        token.evidence!==evidence(input)) throw Error('Review the schedule again.');
    return disable();
  }
  async function enable(id, requested, replacement=false) {
    const token = approval;
    approval = null;
    const schedule = scheduleOf(requested);
    const validate = input => {
      if (!token || Boolean(token.schedule)!==replacement || token.reviewId!==id || !schedule || now()<token.at || now()-token.at>600000 ||
          (replacement && !replacementInfo(input)?.canReuse) ||
          evidence(input)!==token.evidence) throw Error('Review your backup choices again.');
    };
    validate(await read());
    await tasks.install();
    if ((await inspect())?.verified!==true) throw Error('Windows task could not be verified.');
    const input = await read();
    validate(input);
    const enrollment = { enabled:true, schedule, enrolledAt:new Date(now()).toISOString(), destinationHash:hash(input.config.destination) };
    enrollment.reminders = (requested.reminders ?? input.config.reminders?.enabled) === true;
    for (const k of fields) enrollment[k]=input.lastClean[k];
    const previous = input.enrollment;
    const unchanged = !replacement && previous && previous.destinationHash===enrollment.destinationHash &&
      fields.every(k => previous[k] === enrollment[k]) &&
      same(previous.schedule,schedule);
    if (unchanged) enrollment.enrolledAt = previous.enrolledAt;
    await save(enrollment,unchanged ? input.journal : {receipts:[]});
    return getHealth();
  }
  async function disable() {
    approval=null;
    const revoked = {version:1,enrollment:null,journal:{receipts:[]}};
    // Also covers a crash between revocation and confirmed removal. The
    // Windows port treats an already absent checker as successful removal.
    await writeChecked({...revoked,cleanupNeeded:true});
    await tasks.remove();
    await writeChecked(revoked);
    return getHealth();
  }

  // Only the in-memory dispatcher may consume a pending intent. A restarted
  // owner can reconcile the durable record, never relaunch it.
  let dispatching;
  async function authorizeScheduled({enrollment,slotId}, before, config) {
    const intent = dispatching;
    dispatching = null;
    if (!intent || !same(intent.request,enrollment) || slotId!==intent.journal.slotId ||
        !same(intent.saved,await store.read()) || hash(config)!==intent.journal.pending.configHash ||
        !same(before.lastClean,intent.clean)) return false;
    const taskState = await inspectSchedule(intent.input.enrollment,before);
    if (taskState?.verified!==true) return false;
    const input = { ...intent.input,...before,taskState,config,now:now(),activeOperation:null };
    const decision = nextAction(input);
    if (ready(input) && decision.reason==='scheduled') return 'rescheduled';
    return ready(input) && decision.action==='run' && decision.slotId===slotId;
  }
  async function save(enrollment,journal) {
    const saved = {version:1,enrollment,journal,checksum:hash([enrollment,journal])};
    await writeChecked(saved);
    return saved;
  }
  async function settle(input, live) {
    const { journal, enrollment, lastClean, lastAttempt } = input;
    const { pending,...done } = journal;
    if (!pending || input.activeOperation || !enrollment) return input;
    if (lastAttempt?.outcome === 'verified-unchanged') {
      if (!input.status || !ready(input) || input.taskState?.verified !== true ||
          lastAttempt.scheduledBinding !== scheduledBinding(enrollment,journal) ||
          hash(input.config) !== pending.configHash || lastClean.operationId !== pending.operationId ||
          !utc(lastAttempt.attemptedAt) || lastAttempt.attemptedAt < pending.startedAt ||
          lastClean.transactionId !== pending.priorTransactionId || lastClean.currentManifestId !== pending.priorManifestId ||
          !fields.every(k=>lastClean[k]===enrollment[k])) return input;
      delete done.failureCode;
      delete done.firstFailureAt;
    } else if (ready(input) && lastClean.transactionId!==pending.priorTransactionId &&
        lastClean.verifiedAt >= pending.startedAt &&
        (lastClean.operationId === pending.operationId ||
          (utc(lastAttempt?.attemptedAt) && lastAttempt.attemptedAt > pending.startedAt && lastAttempt.freshScan === true)) &&
        lastAttempt?.operationId===lastClean.operationId && lastAttempt.outcome==='committed' &&
        fields.every(k=>lastClean[k]===enrollment[k])) {
      delete done.failureCode;
      delete done.firstFailureAt;
    } else if (live && lastAttempt?.operationId===pending.operationId && lastAttempt.failureCode!=='interrupted') {
      done.failureCode=failures.includes(lastAttempt.failureCode) ? lastAttempt.failureCode : 'failed';
      done.firstFailureAt ??= new Date(now()).toISOString();
    } else return input;
    await save(enrollment,done);
    return {...input,journal:done};
  }
  async function tick() {
    let input = await read();
    const { enrollment, journal, lastClean } = input;
    const { action,slotId } = nextAction(input);
    if (action==='reconcile') input=await settle(input,false);
    if (action==='run') {
      const pending = { operationId:randomUUID(), startedAt:new Date(now()).toISOString(), priorTransactionId:lastClean.transactionId,
        priorManifestId:lastClean.currentManifestId,configHash:hash(input.config) };
      const prior = journal.slotId===slotId ? journal : {receipts:journal.receipts,attempts:0};
      const started = {...prior,slotId,attempts:prior.attempts+1,pending};
      const saved = await save(enrollment,started);
      const request = {...enrollment,operationId:pending.operationId,scheduledIntentHash:hash(saved),
        scheduledBinding:scheduledBinding(enrollment,started)};
      dispatching = {saved,request,journal:started,clean:lastClean,input};
      let result;
      try { result = await service.runScheduled(request,slotId); }
      finally { dispatching=null; }
      // Only the service's positive pre-worker deferral can release this
      // exact intent. Crashes and uncertain launches still need reconciliation.
      if (result?.deferredOperationId===pending.operationId && same(saved,await store.read())) {
        await save(enrollment,journal);
      }
      input = await read();
      if (same(input.journal,started) && same(input.enrollment,enrollment)) input=await settle(input,true);
    }
    const assessment = assessHealth(input,{check:true});
    // Reserve the single escalation before asking Windows. A rejected toast
    // or restart must not erase the warning or cause a second request.
    if (input.enrollment && !same(input.journal.receipts,assessment.incidentReceipts)) {
      input.journal = {...input.journal,receipts:assessment.incidentReceipts};
      await save(input.enrollment,input.journal);
    }
    if (assessment.notificationKey) {
      const receipts = [...new Set([...input.journal.receipts,...assessment.notificationReceipts])];
      const alert = health(input);
      // A new urgent failure retains its own action and click destination.
      if (assessment.notificationKey !== 'care:overdue') alert.overdueIncident = null;
      if (await ports.notify(alert) !== false) {
        await save(input.enrollment,{...input.journal,receipts});
      }
    }
    const summary = health(input);
    // A wake is not proof of protection. Reassess after any dispatch so a
    // successful catch-up never reports the old slot as missed.
    summary.missed = Boolean(summary.enabled && (summary.slotId || input.journal.pending) && !input.activeOperation);
    summary.checkFailed = input.invalid || (summary.enabled && !summary.dueAt);
    return summary;
  }
  async function getHealth(projection) { return health(await read(projection)); }
  return {review:()=>serial(review), enable:(id,s)=>serial(()=>enable(id,s)), disable:()=>serial(disable),
    confirmReplacement:id=>serial(()=>confirmReplacement(id)),reviewReplacementSchedule:()=>serial(reviewReplacementSchedule),
    resolveReplacement:(id,choice,s)=>serial(()=>resolveReplacement(id,choice,s)),
    tick:()=>serial(tick), getHealth, authorizeScheduled};
}

module.exports = { createBackupController };
