const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackupService, sourceFingerprint } = require('../backup-service');

const copy = x => structuredClone(x);
const legacy = { id: '11111111-1111-4111-8111-111111111111', driveLetter: 'F', baseFolder: 'Old Backups' };
const beta = { ...legacy, id: '22222222-2222-4222-8222-222222222222', backupFormatVersion: 2,
  volumeUniqueId: 'volume-A', manualBetaConfirmedAt: '2026-10-19T00:00:00.000Z' };
const timestamp = '2026-10-19T01:00:00.000Z';
function fixture(v2 = false) {
  let config = { destination: copy(v2 ? beta : legacy), knownDestinations: [copy(legacy), ...(v2 ? [copy(beta)] : [])],
    jobs: [{ id: 'one', enabled: true, type: 'folder', path: 'C:\\fixture-source' }],
    schedule: { enabled: !v2, frequency: 'weekly', time: '18:30' }, reminders: { enabled: !v2, staleDays: 7 }, cloudCheck: { enabled: !v2, detail: 'saved' } };
  let status = {}; let catalog = null; let n = 2;
  const events = [], tasks = [], opens = [], workerCalls = [], refreshes = [];
  const repo = () => ({ computerId: 'pc', ownedByCurrentComputer: true, state: 'committed', currentManifestId: 'sha256:old', currentTransactionId: 'old', committedAt: '2026-10-18T01:00:00.000Z', capabilities: { browse: true, manualBackup: true }, locations: [{ locationId: 'latest', kind: 'latest', partial: false }] });
  const makeCatalog = c => ({ schema: 'datasafe.app-catalog', formatVersion: 1, destinationId: c.destination.id, backupFormatVersion: c.destination.backupFormatVersion || 1,
    connection: 'connected', volumeMatch: true, state: 'committed', lastKnown: false, checkedAtUtc: timestamp, currentComputerId: 'pc', latestCommittedAt: null,
    repositories: c.destination.backupFormatVersion === 2 ? [repo()] : [], legacySnapshots: [], warnings: [] });
  const ports = {
    readConfig: async () => copy(config), writeConfig: async c => { config = copy(c); }, readStatus: async () => copy(status), writeStatus: async s => { status = copy(s); },
    now: () => new Date(timestamp), newId: () => `${++n}3333333-3333-4333-8333-333333333333`, publish: e => events.push(copy(e)),
    taskControl: async (action, c, confirmed) => { tasks.push({ action, c, confirmed }); return { confirmedPaused: action === 'Pause' && confirmed, tasks: [], warnings: [] }; },
    getVolumeIdentity: async () => ({ connected: true, volumeUniqueId: 'volume-A' }),
    openPath: async p => { opens.push(p); return ''; },
    catalogReader: { refresh: async (c, options) => { refreshes.push({ c, options }); catalog = makeCatalog(c); return copy(catalog); }, peek: id => catalog?.destinationId === id ? copy(catalog) : null,
      resolveLocation: async (c, ids) => ({ destinationId: c.destination.id, ...ids, path: 'F:\\DataSafe Backups\\PC\\Latest' }) },
    runWorker: async args => { workerCalls.push(args); return { ok: true, code: 0, message: 'done', data: { schema: 'datasafe.app-backup-result', formatVersion: 1, operationId: args.operationId,
      destinationId: args.config.destination.id, backupFormatVersion: 2, outcome: 'committed', transactionId: 'old', committedAt: '2026-10-18T01:00:00.000Z', recoveryAction: 'none', scanCounts: { files: 1 }, copyBytes: 0, historyCounts: {}, warnings: [], message: 'done' } }; }
  };
  return { ports, service: () => createBackupService(ports), get config() { return config; }, set config(c) { config = c; }, get status() { return status; }, events, tasks, opens, workerCalls, refreshes, makeCatalog };
}
const enroll = service => service.enrollIncrementalTest({ destinationId: legacy.id, confirmedManualTesting: true, confirmedLimitations: true });

test('previewDoesNotEnroll: duplicate labels never select a remembered drive by letter', async () => {
  const f = fixture(true), writes = [];
  f.config.destination.label = 'USB';
  f.ports.writeConfig = f.ports.writeStatus = f.ports.taskControl = x => writes.push(x);
  const service = f.service();
  for (const bad of ['F:\\nested', 'F:\\', 'C:/', { driveLetter:'F' }]) {
    await assert.rejects(service.previewReplacement(bad));
  }
  let volumeUniqueId = 'volume-B', repositories = [], freeBytes = 8e9, lastKnown = false;
  f.ports.inspectReplacement = async c => ({
    label:'USB', segment:'PC', fileSystem:'NTFS', volumeUniqueId, capacityBytes:1e10, freeBytes, requiredBytes:6e9, sourceDigest:'a'.repeat(64),
    catalog:{...f.makeCatalog(c), state:repositories.length ? 'committed' : 'empty', lastKnown, repositories}
  });
  const review = await service.previewReplacement('F');
  assert.equal(review.folder,'F:\\DataSafe Backups\\PC\\Latest Backup');
  assert.equal(review.disposition,'new');
  assert.ok(review.reviewId);
  assert.doesNotMatch(JSON.stringify(review), /volume-B/);
  repositories = [{ownedByCurrentComputer:false, computerId:'foreign', folderName:'Other PC', state:'committed'}];
  const foreign = await service.previewReplacement('F');
  assert.equal(foreign.disposition,'recover');
  assert.equal(foreign.folder,'F:\\DataSafe Backups\\Other PC\\Latest Backup');
  repositories.push({...repositories[0],computerId:'second',folderName:'Second PC'});
  const multiple = await service.previewReplacement('F');
  assert.equal(multiple.disposition,'recover');
  assert.equal(multiple.folder,null);
  repositories = f.makeCatalog(f.config).repositories;
  assert.equal((await service.previewReplacement('F')).disposition,'recover');
  volumeUniqueId = 'volume-A';
  const returning = await service.previewReplacement('G');
  assert.equal(returning.disposition,'known');
  assert.equal(returning.knownId,beta.id);
  repositories = [];
  volumeUniqueId = 'volume-B';
  freeBytes = 5e9;
  assert.equal((await service.previewReplacement('G')).disposition,'blocked');
  freeBytes = 8e9;
  lastKnown = true;
  assert.equal((await service.previewReplacement('G')).reviewId,null);
  lastKnown = false;
  volumeUniqueId = 'volume-A';
  f.config.knownDestinations.push({...beta,id:'33333333-3333-4333-8333-333333333333'});
  assert.equal((await service.previewReplacement('G')).disposition,'blocked');
  volumeUniqueId = ' ';
  assert.equal((await service.previewReplacement('G')).reviewId,null);
  f.ports.inspectReplacement=async()=>{throw new Error('Unsupported drive');};
  assert.equal((await service.previewReplacement('G')).disposition,'blocked');
  f.config.jobs[0].includePublicDesktop = true;
  await assert.rejects(service.previewReplacement('G'),/Public/);
  assert.equal(writes.length,0);
});

test('known replacement rechecks the volume before explicitly changing letters without rebinding',async()=>{
  const f=fixture(true), service=f.service();
  f.ports.inspectReplacement=c=>({
    label:'USB', segment:'PC', fileSystem:'NTFS', volumeUniqueId:'volume-A', capacityBytes:1e10,
    freeBytes:8e9,requiredBytes:6e9,sourceDigest:'a'.repeat(64),
    catalog:{...f.makeCatalog(c),repositories:f.makeCatalog(f.config).repositories}
  });
  const review=await service.previewReplacement('G');
  f.ports.getVolumeIdentity=()=>({connected:true,volumeUniqueId:'swap'});
  await assert.rejects(service.selectKnownReplacement(review.knownId,'G'));
  assert.equal(f.config.destination.driveLetter,'F');
  f.ports.getVolumeIdentity=()=>({connected:true,volumeUniqueId:'volume-A'});
  await service.selectKnownReplacement(review.knownId,'G');
  assert.deepEqual(f.config.destination,{...beta,driveLetter:'G',selectedPath:'G:\\',mode:'driveLetter'});
  assert.equal(f.workerCalls.length,0);
});

test('replacement authority expires, is single-use and rechecks source, config, catalog and same-letter swaps', async () => {
  const f = fixture(true), service = f.service();
  let volumeUniqueId='new', sourceDigest='b'.repeat(64), computer='pc', time=Date.parse(timestamp), fileSystem='NTFS';
  f.ports.now=()=>new Date(time);
  f.ports.inspectReplacement=async c=>({label:'USB',segment:'PC',volumeUniqueId,sourceDigest,fileSystem,
    capacityBytes:1e10,freeBytes:8e9,requiredBytes:6e9,
    catalog:{...f.makeCatalog(c),checkedAtUtc:new Date(time).toISOString(),currentComputerId:computer,state:'empty',repositories:[]}});
  const preview=async()=> (await service.previewReplacement('Z')).reviewId;
  const consume=id=>service.withReplacementReview(id,async ({destination})=>destination.volumeUniqueId);
  let id=await preview();
  assert.equal(await consume(id),'new');
  await assert.rejects(consume(id));
  for (const change of [()=>volumeUniqueId='swapped',()=>sourceDigest='c'.repeat(64),()=>computer='other',
    ()=>fileSystem='EXFAT',()=>f.config.schedule.time='19:30',()=>time+=600000]) {
    id=await preview();
    assert.ok(id);
    change();
    await assert.rejects(consume(id));
  }
  id=await preview();
  await assert.rejects(service.withReplacementReview(id,async ({revalidate})=>{
    volumeUniqueId='late swap';
    await revalidate();
  }));
});

function timedFixture() {
  const f = fixture(true), worker = f.ports.runWorker;
  let time = Date.parse(timestamp), sequence = 0;
  f.ports.now = () => new Date(time);
  f.ports.catalogReader.refresh = async config => {
    const catalog = f.makeCatalog(config);
    Object.assign(catalog.repositories[0], { folderName: 'repo', currentManifestId: 'hash' + sequence,
      currentTransactionId: 'tx' + sequence, committedAt: null });
    return catalog;
  };
  f.start = async () => {
    const service = f.service();
    let ready, release;
    const started = new Promise(resolve => { ready = resolve; });
    f.ports.runWorker = async args => {
      ready(args);
      const outcome = await new Promise(resolve => { release = resolve; });
      const response = await worker(args);
      Object.assign(response.data, { outcome, transactionId: 'tx' + ++sequence, freshScan: true,
        committedAt: null, verifiedAt: f.ports.now().toISOString(), scanCounts: { sourceErrors: 0 } });
      return response;
    };
    const running = service.runBackup();
    const args = await started;
    return {
      service,
      async send(seconds, activity, done = 0, total = 1000, extra = {}) {
        time += seconds * 1000;
        const phase = ['copying', 'verifying'].includes(activity) ? 'staging' : activity;
        const filesChecked = activity === 'scanning' ? done : 100;
        const work = { activity, filesChecked, bytesScanned: filesChecked * (f.fileSize ?? 10) };
        if (phase === 'staging') Object.assign(work, { bytesDone: done, bytesTotal: total, filesDone: 0, filesTotal: total ? 1 : 0 });
        args.onProgress({ operationId: args.operationId, destinationId: args.config.destination.id,
          backupFormatVersion: 2, phase, percent: 99, work, ...extra });
        await new Promise(resolve => setImmediate(resolve));
        return f.events.at(-1)?.timing;
      },
      finish(outcome = 'committed', seconds = 5) { time += seconds * 1000; release(outcome); return running; }
    };
  };
  return f;
}

async function verificationFixture() {
  const f = timedFixture(), worker = f.ports.runWorker;
  const run = await f.start();
  await run.send(0, 'scanning');
  await run.send(2, 'copying');
  await run.send(2, 'verifying');
  await run.send(2, 'applying');
  const before = await run.finish();
  const baseline = { transactionId: 'tx1', currentManifestId: 'hash1', computerId: 'pc', folderName: 'repo',
    volumeUniqueId: 'volume-A', sourceFingerprint: sourceFingerprint(f.config) };
  const history = copy(f.status.appBackups[beta.id].timingHistory);
  const now = '2026-10-20T01:00:00.000Z';
  f.ports.now = () => new Date(now);
  const refresh = f.ports.catalogReader.refresh;
  f.ports.catalogReader.refresh = async config => ({ ...await refresh(config), checkedAtUtc: now });
  f.ports.verifyUnchanged = true;
  f.ports.runWorker = async args => {
    const response = await worker(args);
    Object.assign(response.data, { outcome: 'verified-unchanged', transactionId: 'tx1', committedAt: null,
      verifiedAt: now, baseline: copy(baseline), fullTreeVerified: true, freshScan: true, failureCode: null,
      scanCounts: { files: 100, directories: 2, unchanged: 100, sourceErrors: 0, added: 0, moved: 0,
        contentChanged: 0, metadataChanged: 0 }, filesVerified: 100, bytesVerified: 1000,
      historyCounts: { previousVersions: 0, deletedFiles: 0 } });
    f.mutate?.(response.data);
    return response;
  };
  return Object.assign(f, { before, baseline, history, now, instance: run.service });
}

test('savingTimeline refreshes only on advancing journal work', async () => {
  const f = timedFixture();
  for (const warm of [false,true]) {
    const run = await f.start();
    await run.send(0,'scanning');
    await run.send(2,'copying',0,50000000);
    await run.send(8,'verifying',0,50000000);
    const mark = (seconds, saveSteps) => run.send(seconds,'applying',0,0,
      {work:{activity:'applying',filesChecked:100,bytesScanned:1000,saveSteps}});
    const first = await mark(15,0);
    if (warm) {
      assert.equal(first.etaSeconds,70);
      assert.equal((await mark(9,0)).sampledAt,first.sampledAt);
      assert.equal((await mark(1,3)).etaSeconds,60);
      assert.equal((await mark(31,4)).etaSeconds,null);
    } else {
      await mark(25,1); await mark(25,2);
    }
    await run.finish('committed',20);
  }
});

test('checkingTimeline learns only complete, confirmed checks; current speed adapts on slow catch-up', async () => {
  const f = await verificationFixture(), worker = f.ports.runWorker;
  let time = Date.parse(f.now);
  f.ports.now = () => new Date(time);
  const refresh = f.ports.catalogReader.refresh;
  f.ports.catalogReader.refresh = async config => ({ ...await refresh(config), checkedAtUtc:f.ports.now().toISOString() });
  f.mutate = data => { data.verifiedAt = f.ports.now().toISOString(); };
  const samples = [];
  async function replay(duration, mode) {
    samples.length = 0;
    f.ports.runWorker = async args => {
      for (let i=0; i<=10; i++) {
        if (i) time += duration * 100;
        if (i===10 && mode==='partial') break;
        const work = {activity:'checking',filesChecked:100,bytesScanned:1000,verifiedBytes:i*100,
          verifiedFiles:i===10?100:0,verificationTotalBytes:1000,verificationTotalFiles:100};
        await args.onProgress({operationId:args.operationId,destinationId:args.config.destination.id,backupFormatVersion:2,phase:'checking',work});
        samples.push(f.events.at(-1).timing);
      }
      const response = await worker(args);
      if (mode==='failure') response.ok=false;
      return response;
    };
    return (await f.service().runBackup()).lastAttempt.outcome;
  }
  assert.equal(await replay(39),'verified-unchanged');
  assert.equal(samples[3].etaSeconds,null);
  assert.equal(samples[4].verifiedBytes,400);
  assert.equal(samples[4].verifiedFiles,0);
  assert.equal(samples[4].etaScope,'checking');
  assert.equal(samples[4].etaSeconds,24);
  assert.equal(samples[10].etaSeconds,null);
  const record = () => f.status.appBackups[beta.id];
  assert.equal(record().verificationHistory.length,1);
  assert.equal(await replay(109),'verified-unchanged');
  assert.equal(samples[0].etaSeconds,39);
  assert.equal(samples[4].etaSeconds,66);
  const learned = copy(record().verificationHistory);
  await replay(39,'partial');
  await replay(310);
  assert.equal(await replay(39,'failure'),'failed');
  assert.deepEqual(record().verificationHistory,learned);
  assert.deepEqual(record().timingHistory,f.history);
  for (let i=0; i<5; i++) await replay(39);
  assert.equal(record().verificationHistory.length,5);
  f.config.destination.id=legacy.id;
  f.status.appBackups[legacy.id]=copy(record());
  await replay(39);
  assert.equal(samples[0].etaSeconds,null);
});

test('checkingTimeline: verifying empty files cannot renew a mixed tree byte estimate', async () => {
  const run = await timedFixture().start();
  const mark = (seconds, verifiedBytes, verifiedFiles) => run.send(seconds,'checking',0,0,{work:{
    activity:'checking',filesChecked:100,bytesScanned:1000,verificationTotalBytes:1000,verificationTotalFiles:100,
    verifiedBytes,verifiedFiles}});
  await mark(0,0,0);
  for (const bytes of [10,20,30]) await mark(2,bytes,0);
  const steady = await mark(2,40,0);
  assert.equal(steady.etaSeconds,192);
  for (const n of [1,2,3]) {
    const sample = await mark(9,40,n);
    assert.equal(sample.verifiedFiles,n);
    assert.equal(sample.etaSampledAt,steady.sampledAt);
  }
  assert.equal((await mark(3,40,4)).etaSeconds,null);
  assert.equal((await mark(5,40,5)).etaSeconds,null);
  assert.equal((await mark(2,50,5)).etaSeconds,null);
  await run.finish('failed');
});

test('checkingTimeline drops malformed, regressing and cross-phase work without refreshing a stall', async () => {
  const f = timedFixture(), run = await f.start();
  const work = {activity:'checking',filesChecked:100,bytesScanned:1000,verifiedBytes:420,
    verifiedFiles:2,verificationTotalBytes:1000,verificationTotalFiles:100};
  await run.send(0,'scanning');
  const first = await run.send(2,'checking',0,0,{work});
  assert.equal(first.verifiedBytes,420);
  for (const extra of [{},{verifiedBytes:-1},{verifiedBytes:419},{verifiedBytes:1001},{verifiedFiles:1},
    {verifiedFiles:2.5},{verificationTotalBytes:undefined},{verificationTotalFiles:101},{bytesScanned:1100}]) {
    assert.deepEqual(await run.send(5,'checking',0,0,{work:{...work,...extra}}),first);
  }
  assert.deepEqual(await run.send(1,'applying'),first);
  assert.equal((await run.send(1,'checking',0,0,{work:{...work,verifiedBytes:500}})).etaSeconds,null);
  await run.finish('failed');
  const failure = f.events.at(-1);
  await run.send(1,'checking',0,0,{work:{...work,verifiedBytes:700}});
  assert.equal(f.events.at(-1),failure);
  const empty = await f.start();
  const zero = await empty.send(0,'checking',0,0,{work:{activity:'checking',filesChecked:0,bytesScanned:0,
    verifiedBytes:0,verifiedFiles:0,verificationTotalBytes:0,verificationTotalFiles:0}});
  assert.equal(zero.verificationTotalBytes,0);
  assert.equal(zero.etaSeconds,null);
  await empty.finish('failed');
});

test('savingTimeline ignores an unobserved stall at the end of a measured save', async () => {
  const f=timedFixture(), run=await f.start();
  await run.send(0,'scanning');
  await run.send(1,'copying');
  await run.send(2,'verifying');
  await run.send(3,'applying',0,0,{work:{activity:'applying',filesChecked:100,bytesScanned:1000,saveSteps:0}});
  await run.finish('committed',56);
  assert.deepEqual(f.status.appBackups[beta.id].timingHistory,[]);
});

test('checking progress publishes counts without training ETA; confirmation has local metrics', async () => {
  const f = await verificationFixture(), run = f.ports.runWorker;
  const records = [];
  f.ports.recordMetrics = value => records.push(value);
  f.ports.runWorker = async args => {
    await args.onProgress({operationId:args.operationId,destinationId:beta.id,backupFormatVersion:2,
      phase:'checking',work:{activity:'checking',filesChecked:100,bytesScanned:1000}});
    return run(args);
  };
  await f.instance.runBackup();
  assert.deepEqual(f.events.at(-2).timing,{activity:'checking',filesChecked:100,sampledAt:f.now,etaSeconds:null});
  assert.deepEqual(f.status.appBackups[beta.id].timingHistory,f.history);
  assert.deepEqual(records,[{confirmationMs:0,operationMs:0}]);
});

test('real catalog reader cannot substitute its clock for missing postflight evidence', async () => {
  const f = await verificationFixture();
  const read = f.ports.catalogReader.refresh;
  let finished = false;
  f.mutate = () => { finished = true; };
  f.ports.catalogReader = require('../backup-catalog').createBackupCatalogReader({
    now: f.ports.now,
    async runReadOnly(action, config) {
      const catalog = await read(config);
      if (finished) delete catalog.checkedAtUtc;
      return catalog;
    }
  });
  const after = await f.service().runBackup();
  assert.deepEqual(f.workerCalls.at(-1).verifyBaseline, f.baseline);
  assert.equal(after.lastAttempt.outcome, 'failed');
  assert.deepEqual(after.lastClean, f.before.lastClean);
});

test('verification must follow preflight inspection, not merely operation start', async () => {
  const f = await verificationFixture();
  let time = Date.parse(f.now)-100;
  f.ports.now = () => new Date(time);
  const read = f.ports.catalogReader.refresh;
  f.ports.catalogReader.refresh = async config => { time = Date.parse(f.now); return read(config); };
  f.mutate = data => data.verifiedAt = new Date(time-1).toISOString();
  assert.equal((await f.instance.runBackup()).lastAttempt.outcome,'failed');
});

test('verification refreshes clean evidence without creating a version or training copy estimates', async () => {
  const f = await verificationFixture();
  f.mutate = data => { data.scheduledBinding = 'forged'; };
  const after = await f.instance.runBackup();
  assert.equal(after.lastAttempt.scheduledBinding, undefined);
  assert.deepEqual(f.workerCalls.at(-1).verifyBaseline, f.baseline);
  assert.equal(after.lastAttempt.outcome, 'verified-unchanged');
  assert.deepEqual(after.lastCommitted, f.before.lastCommitted);
  assert.notEqual(after.lastAttempt.operationId, f.before.lastClean.operationId);
  assert.deepEqual(after.lastClean, { ...f.before.lastClean, operationId: after.lastAttempt.operationId, verifiedAt: f.now, outcome:'verified-unchanged' });
  const saved = f.status.appBackups[beta.id];
  assert.deepEqual(saved.lastClean, after.lastClean);
  assert.deepEqual(saved.lastAttempt, after.lastAttempt);
  assert.equal(f.history.length, 1);
  assert.deepEqual(saved.timingHistory, f.history);
});

test('verification rejects replayed, incomplete or contradictory evidence', async () => {
  for (const mutate of [
    d => d.operationId = 'replay', d => d.transactionId = 'other', d => d.fullTreeVerified = false,
    d => d.freshScan = false, d => d.failureCode = 'source', d => d.warnings.push('issue'),
    d => d.verifiedAt = timestamp, d => d.verifiedAt = '2027-01-01T00:00:00.000Z',
    d => d.recoveryAction = 'recovered', d => d.copyBytes = 1, d => d.filesVerified++,
    d => d.bytesVerified = -1, d => d.scanCounts.directories = 0.5, d => d.scanCounts.unchanged--,
    d => d.historyCounts.deletedFiles++, d => d.scanCounts.sourceErrors++, d => delete d.scanCounts.moved,
    d => d.scanCounts.metadataChanged++, d => d.scanCounts.deleted = 1, d => d.baseline.sourceFingerprint = 'other',
    d => d.baseline.computerId = 'other', d => d.baseline.volumeUniqueId = 'other'
  ]) {
    const f = await verificationFixture();
    f.mutate = mutate;
    const after = await f.instance.runBackup();
    assert.equal(after.lastAttempt.outcome, 'failed', String(mutate));
    assert.deepEqual(after.lastClean, f.before.lastClean);
  }
});

test('verification requires opt-in, same sources and independent fresh confirmation', async () => {
  for (const issue of ['disabled', 'sources', 'config', 'volume', 'pointer', 'owner', 'cached', 'stale', 'cancelled', 'warning']) {
    const f = await verificationFixture();
    if (issue === 'disabled') delete f.ports.verifyUnchanged;
    if (issue === 'sources') f.config.jobs[0].path += '-other';
    const refresh = f.ports.catalogReader.refresh;
    f.mutate = () => {
      if (issue === 'config') f.config.jobs[0].path += '-other';
      if (issue === 'volume') f.ports.getVolumeIdentity = async () => ({ connected: true, volumeUniqueId: 'other' });
      f.ports.catalogReader.refresh = async config => {
        const c = await refresh(config);
        if (issue === 'pointer') c.repositories[0].currentManifestId = 'other';
        if (issue === 'owner') c.currentComputerId = c.repositories[0].computerId = 'other';
        if (issue === 'cached') c.lastKnown = true;
        if (issue === 'stale') c.checkedAtUtc = timestamp;
        if (issue === 'cancelled') return null;
        if (issue === 'warning') c.warnings.push('issue');
        return c;
      };
    };
    const after = await f.instance.runBackup();
    if (['disabled', 'sources'].includes(issue)) assert.equal(f.workerCalls.at(-1).verifyBaseline, undefined);
    assert.equal(after.lastAttempt.outcome, 'failed', issue);
    assert.deepEqual(after.lastClean, f.before.lastClean);
  }
});

test('verification cannot overwrite a changed durable baseline or changed sources during persistence', async () => {
  for (const change of ['baseline', 'jobs']) {
    const f = await verificationFixture();
    const read = f.ports.readStatus;
    f.ports.readStatus = async () => {
      if (change === 'baseline') f.status.appBackups[beta.id].lastClean.operationId = 'other';
      else f.config.jobs[0].path += '-changed';
      return read();
    };
    await assert.rejects(f.instance.runBackup(), /changed/i);
    assert.deepEqual((await f.instance.getState()).lastClean, f.before.lastClean);
    assert.deepEqual(f.status.appBackups[beta.id].lastAttempt, f.before.lastAttempt);
  }
});

test('verification never rolls back a newer durable warning commit with the same lastClean', async () => {
  const f = await verificationFixture();
  const newer = { ...f.before.lastCommitted, transactionId: 'warning-commit' };
  f.mutate = () => { f.status.appBackups[beta.id].lastCommitted = copy(newer); };
  await assert.rejects(f.instance.runBackup(), /changed/i);
  const saved = f.status.appBackups[beta.id];
  assert.deepEqual(saved.lastCommitted, newer);
  assert.deepEqual(saved.lastClean, f.before.lastClean);
  assert.deepEqual(saved.lastAttempt, f.before.lastAttempt);
});

test('verification retains timing history updated on disk during the run', async () => {
  const f = await verificationFixture();
  const latest = [{ ...f.history[0], applying: 3141 }];
  f.mutate = () => { f.status.appBackups[beta.id].timingHistory = copy(latest); };
  const after = await f.instance.runBackup();
  assert.equal(after.lastAttempt.outcome, 'verified-unchanged');
  assert.deepEqual(f.status.appBackups[beta.id].timingHistory, latest);
});

test('failed verification save leaves prior in-memory evidence intact', async () => {
  const f = await verificationFixture();
  f.ports.writeStatus = async status => {
    assert.equal(status.appBackups[beta.id].lastAttempt.outcome, 'verified-unchanged');
    throw new Error('save failed');
  };
  await assert.rejects(f.instance.runBackup(), /save failed/);
  const after = await f.instance.getState();
  assert.deepEqual(after.lastClean, f.before.lastClean);
  assert.deepEqual(after.lastAttempt, f.before.lastAttempt);
});

test('empty copy plan never announces copying, even after refreshing the operation', async () => {
  const view = require('../backup-view');
  for (const filesTotal of [0, 1]) {
    const run = await timedFixture().start();
    await run.send(0, 'scanning');
    await run.send(2, 'copying', 0, 0, { work: { activity: 'copying', filesChecked: 100,
      bytesScanned: 1000, bytesTotal: 0, bytesDone: 0, filesTotal, filesDone: 0 } });
    const operation = (await run.service.getState()).activeOperation;
    await run.finish();
    const { label } = view.projectBackupProgress({ operation, now: timestamp });
    assert.match(label, filesTotal ? /^Copying files/ : /^No files to copy/);
  }
});

test('coldUsbTimeline: 25 files and 1 GB give no whole-run estimate before confirmation', async () => {
  const f = timedFixture(), run = await f.start();
  const view = require('../backup-view');
  const tree = { filesChecked: 25, bytesScanned: 1_000_000_000 };
  let at = 0;
  async function sample(second, activity, mb) {
    const work = { activity, ...tree };
    if (mb !== undefined) Object.assign(work, { filesTotal: 25, filesDone: Math.floor(mb / 40),
      bytesTotal: tree.bytesScanned, bytesDone: mb * 1_000_000 });
    const timing = await run.send(second - at, activity, 0, 0, { work });
    at = second;
    return timing;
  }
  await run.send(0, 'scanning');
  for (let second = 20; second <= 140; second += 20) await sample(second, 'scanning');
  await sample(149, 'copying', 0);
  await sample(159, 'copying', 250);
  await sample(169, 'copying', 300);
  await sample(175, 'copying', 330);
  await sample(182, 'copying', 365);
  const copy = await sample(189, 'copying', 400);
  assert.equal(copy.etaSeconds, 120);
  assert.equal(copy.etaScope, 'copy');
  const project = async () => view.projectBackupProgress({
    operation: (await run.service.getState()).activeOperation, now: f.ports.now() });
  assert.equal((await project()).etaText, 'About 2 minutes of copying left. Saving and checking come next.');
  await sample(209, 'copying', 600);
  await sample(229, 'copying', 800);
  assert.equal((await sample(246, 'verifying', 0)).etaSeconds, null);
  for (const second of [254, 430]) {
    assert.equal((await sample(second, 'applying')).etaSeconds, null);
    assert.match((await project()).etaText, /Keep your drive connected\.$/);
  }
  await run.finish();
});

test('shortTransfer learns only stable copying over eight seconds, not the 36-second save', async () => {
  const f = timedFixture(), run = await f.start();
  const view = require('../backup-view');
  const tick = done => run.send(2, 'copying', done, 50000000);
  await run.send(0, 'scanning');
  for (const done of [0,6250000,12500000,18750000]) assert.equal((await tick(done)).etaSeconds, null);
  const half = await tick(25000000);
  assert.equal(half.etaScope, 'copy');
  assert.equal(half.etaSeconds, 8);
  assert.equal(half.bytesDone, 25000000);
  assert.equal(half.bytesTotal, 50000000);
  const operation = (await run.service.getState()).activeOperation;
  const project = age => view.projectBackupProgress({ operation, now: Date.parse(half.sampledAt) + age*1000 });
  assert.match(project(0).etaText, /of copying left/);
  assert.equal(project(8).etaSeconds, null);
  assert.doesNotMatch(project(30).etaText, /copied|remaining|left/i);
  for (const done of [25000000,31250000,49000000,50000000]) assert.equal((await tick(done)).etaSeconds, null);
  await run.send(0, 'verifying', 0, 50000000);
  assert.equal((await run.send(1, 'applying')).etaSeconds, null);
  await run.finish('committed', 36);
});

test('four uneven advances without stalls do not earn a short copy estimate', async () => {
  const run=await timedFixture().start();
  await run.send(0,'scanning');
  for(const done of [0,1000000,12000000,13000000,25000000]) {
    const sample=await run.send(2,'copying',done,50000000);
    assert.equal(sample.bytesDone,done);
    assert.equal(sample.etaSeconds,null);
  }
  await run.finish('failed');
});

test('whole-run estimate includes learned verification even when more is checked than copied', async () => {
  const f = timedFixture(), seed = await f.start();
  await seed.send(0, 'scanning');
  await seed.send(1, 'copying', 0, 100);
  await seed.send(2, 'verifying', 0, 1000);
  await seed.send(8, 'applying');
  await seed.finish();
  const run = await f.start();
  await run.send(0, 'scanning');
  assert.equal((await run.send(1, 'copying', 0, 100)).etaSeconds, 15);
  assert.equal((await run.send(2, 'verifying', 0, 100)).etaSeconds, null);
  await run.finish('failed');
});

test('same tree with different changed files or bytes cannot borrow a save estimate', async () => {
  const f = timedFixture(), seed = await f.start();
  await seed.send(0, 'scanning');
  await seed.send(1, 'copying');
  await seed.send(2, 'verifying');
  await seed.send(3, 'applying');
  await seed.finish();
  for (const [filesTotal, bytesTotal] of [[5, 1000], [1, 200], [1, 0], [0, 0]]) {
    const run = await f.start();
    await run.send(0, 'scanning');
    for (const activity of ['copying', 'verifying', 'applying']) {
      const timing = await run.send(1, activity, 0, bytesTotal, { work: { activity, filesTotal, bytesTotal,
        filesChecked: 100, bytesScanned: 1000, filesDone: 0, bytesDone: 0 } });
      assert.equal(timing.etaSeconds, null);
    }
    await run.finish('failed');
  }
});

test('500 MB bursty USB copy settles near sustained speed and learns independent reads', async () => {
  const f = timedFixture(), MB = 1_000_000;
  f.fileSize = 96;
  const tiny = await f.start();
  await tiny.send(0, 'scanning');
  await tiny.send(1, 'copying', 0, 480, { work: { activity: 'copying', filesChecked: 5,
    bytesScanned: 480, filesTotal: 5, filesDone: 0, bytesTotal: 480, bytesDone: 0 } });
  await tiny.send(1, 'verifying', 0, 480, { work: { activity: 'verifying', filesChecked: 5,
    bytesScanned: 480, filesTotal: 5, filesDone: 0, bytesTotal: 480, bytesDone: 0 } });
  await tiny.send(1, 'applying', 0, 0, { work: { activity: 'applying', filesChecked: 5, bytesScanned: 480 } });
  await tiny.finish();
  f.fileSize = 5 * MB;
  const run = await f.start();
  const tick = async (seconds, mb) => (await run.send(seconds, 'copying', mb * MB, 500 * MB)).etaSeconds;
  assert.equal((await run.send(0, 'scanning')).etaSeconds, null);
  assert.equal(await tick(15, 0), null);
  assert.equal(await tick(6, 1), null);
  assert.equal(await tick(0.1, 24), null);
  for (let done = 24; done < 480; done += 24) {
    for (const eta of [await tick(5.9, done + 1), await tick(0.1, done + 24)]) {
      const expected = (500 - done) / 4;
      if (done <= 48) assert.equal(eta, null);
      else assert.ok(Number.isFinite(eta) && eta > 0 && eta >= expected - 35 && eta <= expected + 40, 'unexpected ETA: ' + eta);
    }
  }
  assert.equal(await tick(5, 500), null);
  const verify = await run.send(0, 'verifying', 0, 500 * MB);
  assert.equal(verify.etaSeconds, null);
  await run.send(4, 'applying');
  await run.finish('committed', 56);
  const repeat = await f.start();
  await repeat.send(0, 'scanning');
  const warm = await repeat.send(15, 'copying', 0, 500 * MB);
  assert.equal(warm.etaSeconds, 186);
  assert.equal(warm.etaScope, 'total');
  assert.equal((await repeat.send(1, 'verifying', 0, 500 * MB)).etaSeconds, 60);
  assert.equal((await repeat.send(4, 'applying')).etaSeconds, 56);
  await repeat.finish('failed');
});

test('sparse but timely progress can establish a sustained copy rate', async () => {
  const run = await timedFixture().start();
  await run.send(0, 'scanning');
  await run.send(2, 'copying');
  await run.send(16, 'copying', 100);
  await run.send(16, 'copying', 200);
  assert.equal((await run.send(16, 'copying', 300)).etaSeconds, 112);
  await run.finish('failed');
});

test('cold ETA uses measured copy speed, adapts and drops stalled predictions', async () => {
  const f = timedFixture(), run = await f.start();
  assert.deepEqual(await run.send(0, 'scanning'), { activity: 'scanning', filesChecked: 0, sampledAt: timestamp, etaSeconds: null });
  assert.equal((await run.send(2, 'copying')).etaSeconds, null);
  assert.equal((await run.send(6, 'copying', 100)).etaSeconds, null);
  await run.send(4, 'copying', 200);
  const fast = await run.send(10, 'copying', 300);
  assert.equal(fast.etaSeconds, 47);
  assert.equal(fast.etaScope, 'copy');
  const slow = await run.send(10, 'copying', 310);
  assert.ok(slow.etaSeconds > fast.etaSeconds);
  assert.deepEqual((await run.service.getState()).activeOperation.timing, slow);
  assert.equal((await run.send(40, 'copying', 320)).etaSeconds, null);
  assert.equal((await run.send(2, 'copying', 320)).etaSeconds, null);
  assert.equal((await run.send(5, 'copying', 330)).etaSeconds, null);
  await run.send(5, 'copying', 340);
  assert.ok((await run.send(10, 'copying', 350)).etaSeconds > 400);
  assert.equal((await run.send(-1, 'copying', 360)).etaSeconds, null);
  await run.finish('failed');
  assert.equal(f.status.appBackups[beta.id].timingHistory?.length || 0, 0);
});

test('a tiny change cannot predict unmeasured full-tree reads on a cold or much larger tree', async () => {
  for (const warm of [false, true]) {
    const f = timedFixture();
    if (warm) {
      const small = await f.start();
      await small.send(0, 'scanning');
      await small.send(1, 'copying');
      await small.send(1, 'verifying');
      await small.send(1, 'applying');
      await small.finish();
    }
    f.fileSize = 100_000_000;
    const large = await f.start();
    await large.send(0, 'scanning');
    for (const checked of [20, 40, 60, 80]) await large.send(20, 'scanning', checked);
    await large.send(20, 'copying');
    await large.send(5, 'copying', 100);
    await large.send(5, 'copying', 200);
    assert.equal((await large.send(10, 'copying', 500)).etaScope, 'copy');
    assert.equal((await large.send(1, 'verifying')).etaSeconds, null);
    assert.equal((await large.send(1, 'applying')).etaSeconds, null);
    await large.finish('committed', 210);
    f.fileSize *= 2;
    const larger = await f.start();
    await larger.send(0, 'scanning');
    assert.equal((await larger.send(10, 'copying', 0, 0)).etaSeconds, null);
    await larger.finish('failed');
  }
});

test('hours of silence after a tiny scan cannot train future estimates', async () => {
  const f = timedFixture(), run = await f.start();
  await run.send(0, 'scanning');
  await run.send(2, 'copying');
  await run.send(1, 'verifying');
  await run.send(1, 'applying');
  assert.ok((await run.finish('committed', 7200)).lastClean);
  assert.equal(f.status.appBackups[beta.id].timingHistory.length, 0);
});

test('a stalled copy cannot supply a verification rate or train the next run', async () => {
  const f = timedFixture(), run = await f.start();
  await run.send(0, 'scanning');
  await run.send(2, 'copying');
  await run.send(40, 'copying', 100);
  assert.equal((await run.send(1, 'verifying')).etaSeconds, null);
  await run.send(1, 'applying');
  assert.ok((await run.finish()).lastClean);
  assert.equal(f.status.appBackups[beta.id].timingHistory.length, 0);
});

test('long preflight still learns; tiny past changes cannot predict a much larger copy', async () => {
  const f = timedFixture(), first = await f.start();
  await first.send(45, 'scanning');
  await first.send(2, 'copying', 0, 1);
  await first.send(1, 'verifying', 0, 1);
  await first.send(1, 'applying');
  await first.finish();
  const next = await f.start();
  assert.equal(f.status.appBackups[beta.id].timingHistory.length, 1);
  assert.equal((await next.send(0, 'scanning')).etaSeconds, null);
  assert.equal((await next.send(2, 'copying', 0, 100000)).etaSeconds, null);
  assert.equal((await next.send(1, 'copying', 1000, 100000)).etaSeconds, null);
  await next.finish('failed');
});

test('only comparable clean timings survive restart, excluding unrelated zero-change overhead', async () => {
  const f = timedFixture();
  for (const seconds of [2, 2, 2, 2, 2, 12]) {
    const run = await f.start();
    await run.send(0, 'scanning');
    await run.send(seconds, 'copying');
    await run.send(1, 'verifying');
    await run.send(3, 'applying');
    const state = await run.finish();
    assert.ok(state.lastClean);
    assert.equal('timingHistory' in state, false);
  }
  const history = f.status.appBackups[beta.id].timingHistory;
  assert.equal(history.length, 5);
  assert.doesNotMatch(JSON.stringify(history), /fixture-source/);
  const repeat = await f.start();
  assert.equal((await repeat.send(0, 'scanning')).etaSeconds, null);
  assert.equal((await repeat.send(2, 'copying')).etaSeconds, 9);
  await repeat.finish('failed');
  const unchanged = await f.start();
  await unchanged.send(0, 'scanning');
  assert.equal((await unchanged.send(2, 'copying', 0, 0)).etaSeconds, null);
  assert.equal((await unchanged.send(1, 'verifying', 0, 0)).etaSeconds, null);
  await unchanged.send(1, 'applying');
  await unchanged.finish('failed');
  assert.deepEqual(f.status.appBackups[beta.id].timingHistory, history);
  for (const change of ['source', 'destination']) {
    f.config.jobs[0].path = change === 'source' ? 'C:\\other' : 'C:\\fixture-source';
    if (change === 'destination') f.config.destination.id = '55555555-5555-4555-8555-555555555555';
    const other = await f.start();
    assert.equal((await other.send(0, 'scanning')).etaSeconds, null);
    assert.equal((await other.send(2, 'copying')).etaSeconds, null);
    await other.finish('failed');
  }
});

test('regressions, malformed counters, late config reads and worker terminals cannot replace current progress', async () => {
  const f = timedFixture(), run = await f.start(), read = f.ports.readConfig;
  await run.send(0, 'scanning');
  await run.send(1, 'copying');
  let resolve;
  f.ports.readConfig = () => new Promise(r => { resolve = r; });
  await run.send(1, 'copying', 50);
  f.ports.readConfig = read;
  await run.send(1, 'copying', 100);
  const count = f.events.length;
  resolve(await read());
  await run.send(1, 'scanning');
  await run.send(1, 'scanning', 0, 0, { work: undefined });
  for (const done of [-1, 50, NaN, 1001, '101']) await run.send(1, 'copying', done);
  for (const extra of [{ destinationId: legacy.id }, { operationId: 'x' }, { backupFormatVersion: 1 },
    { phase: 'complete' }, { phase: 'finished-with-issue' }]) await run.send(1, 'copying', 150, 1000, extra);
  assert.equal(f.events.length, count);
  await run.finish();
  await run.send(1, 'verifying');
  assert.equal(f.events.length, count + 1);
  assert.equal(f.events.at(-1).phase, 'complete');
});

test('invalid sample clock clears a running estimate without affecting clean result', async () => {
  const f = timedFixture(), run = await f.start(), now = f.ports.now;
  await run.send(0, 'scanning');
  await run.send(2, 'copying');
  await run.send(5, 'copying', 30);
  await run.send(5, 'copying', 60);
  assert.ok((await run.send(10, 'copying', 100)).etaSeconds > 0);
  f.ports.now = () => new Date(NaN);
  assert.equal((await run.send(1, 'copying', 150)).etaSeconds, null);
  f.ports.now = now;
  await run.send(1, 'verifying');
  await run.send(1, 'applying');
  assert.ok((await run.finish()).lastClean);
  assert.equal(f.status.appBackups[beta.id].timingHistory.length, 0);
});

test('only a verified fresh transaction advances clean evidence across restarts', async () => {
  const f = fixture(true), worker = f.ports.runWorker;
  let sequence = 0, variant = 'clean';
  f.ports.catalogReader.refresh = async config => {
    const catalog = f.makeCatalog(config), own = catalog.repositories[0];
    Object.assign(own, { folderName: 'repo', currentManifestId: 'hash' + sequence,
      currentTransactionId: 'tx' + sequence, committedAt: null });
    if (variant === 'pc' && sequence > 1) own.computerId = catalog.currentComputerId = 'other';
    if (variant === 'stale' && sequence > 1) catalog.lastKnown = true;
    if (variant === 'folder' && sequence > 1) own.folderName = 'replacement';
    if (variant === 'catalog date' && sequence > 1) own.committedAt = '2099-01-01T00:00:00.000Z';
    return catalog;
  };
  f.ports.runWorker = async args => {
    const response = await worker(args), data = response.data;
    if (variant !== 'repeat') sequence++;
    Object.assign(data, { transactionId: 'tx' + sequence, freshScan: true, committedAt: null,
      verifiedAt: timestamp, failureCode: null, scanCounts: { files: 0, directories: 0, sourceErrors: 0 } });
    if (variant === 'absent') delete data.freshScan;
    if (variant === 'recovery') Object.assign(data, { recoveryAction: 'committed', freshScan: false });
    if (variant === 'warning') data.outcome = 'committed-with-warning';
    if (variant === 'warnings') data.warnings = ['attention'];
    if (variant === 'source') data.scanCounts.sourceErrors = 1;
    if (variant === 'date') data.verifiedAt = null;
    if (variant === 'future') data.verifiedAt = '2099-01-01T00:00:00.000Z';
    if (variant === 'code') data.failureCode = 'untrusted text';
    if (variant === 'changed jobs') f.config.jobs[0].path = 'C:\\different';
    if (variant === 'catalog date') data.committedAt = '2099-01-01T00:00:00.000Z';
    return response;
  };
  assert.equal((await f.service().getState()).lastClean, null);
  const clean = (await f.service().runBackup()).lastClean;
  assert.equal(f.status.appBackups[beta.id].lastAttempt.manualRun,true);
  assert.deepEqual(clean, { destinationId: beta.id, volumeUniqueId: 'volume-A', computerId: 'pc',
    folderName: 'repo', currentManifestId: 'hash1', transactionId: 'tx1', committedAt: null,
    verifiedAt: timestamp, sourceFingerprint: sourceFingerprint(f.config),
    operationId: f.workerCalls[0].operationId });
  assert.deepEqual((await f.service().getState()).lastClean, clean);
  const baseline = copy(f.status);
  for (variant of ['repeat', 'absent', 'recovery', 'warning', 'warnings', 'source', 'date', 'future', 'code', 'stale', 'pc', 'folder', 'catalog date', 'changed jobs']) {
    sequence = 1;
    await f.ports.writeStatus(baseline);
    const state = await f.service().runBackup();
    assert.deepEqual(state.lastClean, clean, variant);
    assert.deepEqual(f.status.appBackups[beta.id].lastClean, clean, variant);
    assert.notEqual(state.lastAttempt.failureCode, 'untrusted text');
    if (variant === 'absent') assert.equal(state.lastAttempt.freshScan, false);
  }
  assert.notEqual(sourceFingerprint(f.config), clean.sourceFingerprint);
});

test('enrollment preserves legacy records, source choices and full previous automation', async () => {
  const f = fixture(), before = copy(f.config), s = f.service(); await enroll(s);
  assert.notEqual(f.config.destination.id, legacy.id); assert.equal(f.config.destination.backupFormatVersion, 2);
  assert.deepEqual(f.config.jobs, before.jobs); assert.deepEqual(f.config.knownDestinations.find(d => d.id === legacy.id), legacy);
  assert.deepEqual(f.config.betaTest.previousAutomation, { schedule: before.schedule, reminders: before.reminders, cloudChecks: before.cloudCheck });
  assert.equal(f.config.betaTest.previousDestinationId, legacy.id); assert.equal(f.config.schedule.enabled, false); assert.equal(f.config.cloudCheck.enabled, false);
  assert.equal(f.config.destination.volumeUniqueId, 'volume-A'); assert.equal(f.config.destination.manualBetaConfirmedAt, timestamp);
  assert.equal(f.refreshes.at(-1).c.destination.id, f.config.destination.id);
});
test('same letter replacement volume blocks a backup before the worker starts', async () => {
  const f = fixture(true), s = f.service();
  await s.getState();
  f.ports.getVolumeIdentity = async () => ({ connected: true, volumeUniqueId: 'volume-B' });
  const result = await s.runBackup();
  assert.equal(result.lastAttempt.outcome, 'blocked');
  assert.match(result.lastAttempt.message, /volume/i);
  assert.equal(f.workerCalls.length, 0);
});
test('same volume cannot acquire duplicate v2 target regardless of base folder', async () => {
  const f = fixture(); f.config.knownDestinations.push({ ...beta, baseFolder: 'different' });
  await assert.rejects(enroll(f.service()), /already|duplicate/i); assert.equal(f.tasks.length, 0); assert.equal(f.config.destination.id, legacy.id);
});
test('unconfirmed, failed pause and swapped volume retain legacy selection', async () => {
  const f = fixture(), s = f.service(); await assert.rejects(s.enrollIncrementalTest({ destinationId: legacy.id }), /confirm/i);
  assert.equal(f.tasks.filter(t => t.action === 'Pause').length, 0);
  f.ports.taskControl = async () => ({ confirmedPaused: false, tasks: [], warnings: ['One task is still running'] });
  await assert.rejects(enroll(s), /pause|running/i); assert.equal(f.config.destination.id, legacy.id);
  f.ports.taskControl = async () => { f.ports.getVolumeIdentity = async () => ({ connected: true, volumeUniqueId: 'volume-B' }); return { confirmedPaused: true }; };
  await assert.rejects(enroll(s), /volume.*paused/i); assert.equal(f.config.destination.id, legacy.id);
});
test('config revision race and incompatible Public sources stop enrollment', async () => {
  const f = fixture(); f.ports.taskControl = async () => { f.config.jobs.push({ id: 'changed' }); return { confirmedPaused: true }; };
  await assert.rejects(enroll(f.service()), /changed/i); assert.equal(f.config.destination.id, legacy.id);
  const g = fixture(); g.config.jobs[0].includePublicFolder = 'Documents';
  await assert.rejects(enroll(g.service()), /Public/i); assert.equal(g.tasks.length, 0);
});
test('renderer cannot forge enrollment, erase records, change binding or inherit internal flag', async () => {
  const f = fixture(), s = f.service(); await s.saveConfig({ ...f.config, destination: beta, knownDestinations: [beta], incrementalFormatVersion: 2, betaTest: { forged: true } });
  assert.equal(f.config.destination.backupFormatVersion, 1); assert.equal(f.config.destination.volumeUniqueId, undefined); assert.equal(f.config.betaTest, undefined); assert.equal(f.config.incrementalFormatVersion, undefined);
  assert.ok(f.config.knownDestinations.some(d => d.id === legacy.id));
  const g = fixture(true); await g.service().saveConfig({ ...g.config, destination: { ...beta, volumeUniqueId: 'forged', backupFormatVersion: 1 }, knownDestinations: [], schedule: { enabled: true }, cloudCheck: { enabled: true } });
  assert.equal(g.config.destination.backupFormatVersion, 2); assert.equal(g.config.destination.volumeUniqueId, 'volume-A'); assert.equal(g.config.schedule.enabled, false); assert.equal(g.config.cloudCheck.enabled, false); assert.equal(g.config.knownDestinations.length, 2);
});
test('switching back never resumes automation, even when candidate carries old choices', async () => {
  const f = fixture(), old = copy(f.config), s = f.service(); await enroll(s); await s.saveConfig(old);
  assert.equal(f.config.destination.id, legacy.id); assert.equal(f.config.schedule.enabled, false); assert.equal(f.tasks.filter(t => t.action === 'Pause').length, 1);
  assert.equal(f.config.betaTest.previousAutomation.cloudChecks.detail, 'saved');
});
test('busy exit zero and failed attempt preserve authoritative previous commit', async () => {
  for (const outcome of ['busy', 'failed', 'blocked']) {
    const f = fixture(true), worker = f.ports.runWorker; f.ports.runWorker = async a => { const r = await worker(a); r.data.outcome = outcome; return r; };
    const s = f.service(), before = await s.getState({ refresh: true }), after = await s.runBackup();
    assert.equal(after.lastAttempt.outcome, outcome); assert.equal(after.lastCommitted.committedAt, before.lastCommitted.committedAt);
    assert.equal(f.events.some(e => e.phase === 'complete'), false);
  }
});
test('worker correlation mismatches never import success or its fields', async () => {
  for (const field of ['operationId', 'destinationId', 'backupFormatVersion']) {
    const f = fixture(true), worker = f.ports.runWorker; f.ports.runWorker = async a => { const r = await worker(a); r.data[field] = 'forged'; r.data.message = 'foreign success'; return r; };
    const after = await f.service().runBackup(); assert.equal(after.lastAttempt.outcome, 'failed'); assert.notEqual(after.lastAttempt.message, 'foreign success');
  }
});
test('commit confirmation uses owned transaction and manifest, not aggregate timestamp', async () => {
  for (const change of ['transaction', 'manifest', 'time']) {
    const f = fixture(true), worker = f.ports.runWorker; f.ports.runWorker = async a => { const r = await worker(a); if (change === 'time') r.data.committedAt = timestamp; else r.data.transactionId = 'new'; return r; };
    const refresh = f.ports.catalogReader.refresh; f.ports.catalogReader.refresh = async (...a) => { const c = await refresh(...a); c.latestCommittedAt = timestamp; if (change === 'manifest') { c.repositories[0].currentTransactionId = 'new'; c.repositories[0].currentManifestId = null; } return c; };
    assert.equal((await f.service().runBackup()).lastAttempt.outcome, 'failed');
  }
});
test('warning and rollback preserve fields and do not manufacture new snapshot/time', async () => {
  const f = fixture(true), worker = f.ports.runWorker; f.ports.runWorker = async a => { const r = await worker(a); r.data.outcome = 'committed-with-warning'; r.data.recoveryAction = 'rolledBack'; r.data.warnings = ['cleanup']; return r; };
  const s = f.service(), before = await s.getState({ refresh: true }), after = await s.runBackup();
  assert.deepEqual(after.lastCommitted, before.lastCommitted); assert.equal(after.lastAttempt.outcome, 'committed-with-warning'); assert.equal(after.lastAttempt.recoveryAction, 'rolledBack'); assert.deepEqual(after.lastAttempt.scanCounts, { files: 1 });
  assert.equal(f.events.at(-1).phase, 'finished-with-issue');
});
test('stage 100 and worker complete wait for authoritative completion; external destination change drops late result', async () => {
  const f = fixture(true); let finish, started; const start = new Promise(r => { started = r; }); const worker = f.ports.runWorker;
  f.ports.runWorker = async a => { a.onProgress({ operationId: a.operationId, destinationId: beta.id, backupFormatVersion: 2, phase: 'copy', percent: 100 }); a.onProgress({ operationId: a.operationId, destinationId: beta.id, backupFormatVersion: 2, phase: 'complete', percent: 100 }); started(); await new Promise(r => { finish = r; }); return worker(a); };
  const s = f.service(), running = s.runBackup(); await start;
  assert.equal(f.events.some(e => e.phase === 'complete'), false); assert.ok((await s.getState()).activeOperation);
  f.config = { ...f.config, destination: copy(legacy) }; const changed = await s.getState({ refresh: true }); assert.equal(changed.catalog.destinationId, legacy.id);
  finish(); const after = await running; assert.equal(after.catalog.destinationId, legacy.id); assert.equal(after.lastAttempt, null); assert.equal(after.activeOperation, null);
});
test('simultaneous dashboard initial reads share one inspection, strict decisions remain independent',async()=>{
  const f = fixture(true), s = f.service();
  const read = f.ports.catalogReader.refresh;
  f.ports.catalogReader.refresh = async (...args) => {
    await new Promise(resolve => setImmediate(resolve));
    return read(...args);
  };
  const states = await Promise.all([s.getState(),s.getState(),s.getState({strictFresh:true})]);
  assert.ok(states.every(state=>state.catalog?.state==='committed'));
  assert.equal(f.refreshes.length,2);
});

test('superseded null refresh never clears the selected catalog and timer reads do not refresh', async () => {
  const f = fixture(true), s = f.service(); const before = await s.getState({ refresh: true }); const count = f.refreshes.length;
  await s.getState(); assert.equal(f.refreshes.length, count); f.ports.catalogReader.refresh = async () => null;
  assert.deepEqual((await s.getState({ refresh: true })).catalog, before.catalog);
});
test('open is capability checked, freshly resolved, volume checked and never exposes private paths', async () => {
  const f = fixture(true), s = f.service(); const request = { destinationId: beta.id, computerId: 'pc', locationId: 'latest' };
  const result = await s.openLocation(request); assert.deepEqual(result, { opened: true, message: 'Backup location opened.' }); assert.equal(f.opens.length, 1);
  for (const reason of ['traversal', 'reparse', 'stale']) {
    f.ports.catalogReader.resolveLocation = async () => { throw new Error(reason); }; assert.equal((await s.openLocation(request)).opened, false);
  }
  f.ports.getVolumeIdentity = async () => ({ connected: true, volumeUniqueId: 'other' }); assert.equal((await s.openLocation(request)).opened, false); assert.equal(f.opens.length, 1);
  assert.equal((await s.openLocation({ ...request, path: 'C:\\anything' })).opened, false);
});
test('single owned recovery is runnable but invalid and foreign recovery are blocked', async () => {
  for (const state of ['recovery-required', 'invalid', 'foreign']) {
    const f = fixture(true), refresh = f.ports.catalogReader.refresh; f.ports.catalogReader.refresh = async (...a) => { const c = await refresh(...a); c.state = state === 'foreign' ? 'recovery-required' : state; c.repositories[0].state = c.state; if (state === 'foreign') c.repositories[0].ownedByCurrentComputer = false; return c; };
    await f.service().runBackup(); assert.equal(f.workerCalls.length, state === 'recovery-required' ? 1 : 0);
  }
});
test('queued save does not modify frozen worker config before completion', async () => {
  const f = fixture(true); let finish, started; const start = new Promise(r => { started = r; }); const worker = f.ports.runWorker;
  f.ports.runWorker = async a => { started(); await new Promise(r => { finish = r; }); return worker(a); };
  const s = f.service(), run = s.runBackup(); await start; const save = s.saveConfig({ ...f.config, destination: legacy });
  assert.equal(f.config.destination.id, beta.id); finish(); await run; await save; assert.equal(f.config.destination.id, legacy.id);
});
test('unchanged transaction cannot authorize a substituted manifest', async () => {
  const f = fixture(true), refresh = f.ports.catalogReader.refresh; let reads = 0;
  f.ports.catalogReader.refresh = async (...args) => { const c = await refresh(...args); if (++reads > 1) c.repositories[0].currentManifestId = 'sha256:substituted'; return c; };
  assert.equal((await f.service().runBackup()).lastAttempt.outcome, 'failed');
});
test('status persistence error releases operation state and serialization queue', async () => {
  const f = fixture(true), s = f.service(); f.ports.writeStatus = async () => { throw new Error('status write denied'); };
  await assert.rejects(s.runBackup(), /write denied/); assert.equal((await s.getState()).activeOperation, null);
  await s.saveConfig({ ...f.config, destination: legacy }); assert.equal(f.config.destination.id, legacy.id);
});
test('missing local identity is allowed only for explicitly enrolled safe new repository', async () => {
  const f = fixture(true); f.ports.catalogReader.refresh = async c => ({ ...f.makeCatalog(c), state: 'identity-missing', currentComputerId: null, repositories: [] });
  await f.service().runBackup(); assert.equal(f.workerCalls.length, 1);
});
test('new authoritative transaction commits with unknown time and persists independently of legacy status', async () => {
  const f = fixture(true), worker = f.ports.runWorker, refresh = f.ports.catalogReader.refresh; let completed = false;
  f.ports.runWorker = async args => { const result = await worker(args); completed = true; result.data.transactionId = 'new'; result.data.committedAt = null; return result; };
  f.ports.catalogReader.refresh = async (...args) => { const c = await refresh(...args); if (completed) { c.repositories[0].currentTransactionId = 'new'; c.repositories[0].currentManifestId = 'sha256:new'; c.repositories[0].committedAt = null; } return c; };
  const s = f.service(), result = await s.runBackup();
  assert.equal(result.lastAttempt.outcome, 'committed'); assert.deepEqual(result.lastCommitted, { destinationId: beta.id, transactionId: 'new', committedAt: null });
  assert.equal(f.events.at(-1).phase, 'complete'); assert.equal(f.status.lastBackupAt, undefined);
  assert.deepEqual((await f.service().getState()).lastCommitted, result.lastCommitted);
});
test('selection change during status persistence suppresses old completion event', async () => {
  const f = fixture(true), write = f.ports.writeStatus;
  f.ports.writeStatus = async status => { await write(status); f.config = { ...f.config, destination: legacy }; };
  const result = await f.service().runBackup(); assert.equal(result.catalog.destinationId, legacy.id);
  assert.equal(f.events.some(e => e.phase === 'complete'), false);
});
test('matching retained-cleanup warning is saved-with-attention, never browse authority', async () => {
  for (const variant of ['matching', 'wrong-transaction', 'invalid']) {
    const f = fixture(true), worker = f.ports.runWorker, refresh = f.ports.catalogReader.refresh; let completed = false, cached = null;
    f.ports.runWorker = async args => { const r = await worker(args); completed = true; r.data.outcome = 'committed-with-warning'; r.data.warnings = [{ Code: 'StagingCleanupFailed', Message: 'Cleanup retained' }]; return r; };
    f.ports.catalogReader.refresh = async (...args) => {
      const c = await refresh(...args);
      if (completed) { c.state = variant === 'invalid' ? 'invalid' : 'recovery-required'; c.repositories[0].state = c.state; c.repositories[0].capabilities.browse = false; c.repositories[0].locations = []; if (variant === 'wrong-transaction') c.repositories[0].currentTransactionId = 'different'; }
      cached = copy(c); return c;
    };
    f.ports.catalogReader.peek = () => copy(cached);
    const result = await f.service().runBackup();
    assert.equal(result.lastAttempt.outcome, variant === 'matching' ? 'committed-with-warning' : 'failed');
    assert.equal(result.catalog.repositories[0].capabilities.browse, false); assert.equal(f.events.at(-1).phase, 'finished-with-issue');
  }
});
