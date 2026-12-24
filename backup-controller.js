const { randomUUID, createHash } = require('node:crypto');
const { isDeepStrictEqual: same } = require('node:util');
const { assessHealth, nextAction } = require('./backup-health');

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
    const { enrollment=null, journal={receipts:[]} } = invalid ? {} : saved || {};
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
    const input = { ...state, config, status:await ports.readStatus(), now:now(), enrollment, journal, taskState, invalid, cleanupNeeded };
    if (enrollment) {
      const destinationChanged = hash(config.destination)!==enrollment.destinationHash;
      const notReady = state.catalog?.state==='committed' && !ready(input);
      // Keep inspection evidence separate from authorization. A changed
      // destination must still fail the task gate, including during settlement.
      input.destinationMismatchOnly = destinationChanged && !notReady && taskState?.verified === true;
      if (destinationChanged || notReady) input.taskState = {...taskState,verified:false};
    }
    return input;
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
    return {...summary, cleanupNeeded:input.cleanupNeeded, enabled:Boolean(input.enrollment), schedule:scheduleOf(input.enrollment?.schedule),
      reminders:(input.enrollment?.reminders ?? input.config.reminders?.enabled) === true};
  }
  function evidence(input) {
    if (input.activeOperation || input.journal.pending || !ready(input) ||
        input.lastAttempt?.operationId !== input.lastClean.operationId ||
        !['committed','verified-unchanged'].includes(input.lastAttempt.outcome)) {
      throw Error('Run a verified manual backup before enabling automatic backups.');
    }
    return hash([input.config,input.lastClean]);
  }
  async function review() {
    approval = null;
    const input = await read();
    approval = { reviewId:randomUUID(), evidence:evidence(input), at:now() };
    return { reviewId:approval.reviewId, jobs:input.config.jobs.filter(j=>j.enabled),
      destination:input.config.destination, verifiedAt:input.lastClean.verifiedAt };
  }
  async function enable(id, requested) {
    const token = approval;
    approval = null;
    const schedule = scheduleOf(requested);
    const validate = input => {
      if (!token || token.reviewId!==id || !schedule || now()<token.at || now()-token.at>600000 ||
          evidence(input)!==token.evidence) throw Error('Review your backup choices again.');
    };
    validate(await read());
    await tasks.install();
    const input = await read();
    validate(input);
    if ((await inspect())?.verified!==true) throw Error('Windows task could not be verified.');
    const enrollment = { enabled:true, schedule, enrolledAt:new Date(now()).toISOString(), destinationHash:hash(input.config.destination) };
    enrollment.reminders = (requested.reminders ?? input.config.reminders?.enabled) === true;
    for (const k of fields) enrollment[k]=input.lastClean[k];
    const previous = input.enrollment;
    const unchanged = previous && fields.every(k => previous[k] === enrollment[k]) &&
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
    await store.write({...revoked,cleanupNeeded:true});
    await tasks.remove();
    await store.write(revoked);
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
    await store.write(saved);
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
    const assessment = assessHealth(input);
    if (assessment.notificationKey) {
      const receipts = [...new Set([...input.journal.receipts,...assessment.notificationReceipts])];
      if (await ports.notify(health(input)) !== false) {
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
    tick:()=>serial(tick), getHealth, authorizeScheduled};
}

module.exports = { createBackupController };
