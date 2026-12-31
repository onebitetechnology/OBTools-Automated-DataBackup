const test = require('node:test');
const assert = require('node:assert/strict');
const { sourceFingerprint } = require('../backup-service');
const { assessHealth, nextAction, hasDestinationMismatch } = require('../backup-health');

process.env.TZ = 'America/New_York';
const due = Date.parse('2026-01-05T14:00:00Z'); // Monday 09:00
const minute = 60000;
const day = 1440 * minute;

function fixture(now = due) {
  const config = { destination: { id: 'disk', volumeUniqueId: 'vol', backupFormatVersion: 2 },
    jobs: [{ enabled: true, source: 'docs' }], reminders: { enabled: true } };
  const binding = { computerId: 'pc', folderName: 'repo', destinationId: 'disk',
    volumeUniqueId: 'vol', sourceFingerprint: sourceFingerprint(config) };
  return { config, now, taskState: { verified: true },
    enrollment: { ...binding, enabled: true, enrolledAt: '2026-01-04T17:00:00Z',
      schedule: { frequency: 'daily', time: '09:00' } },
    lastClean: { ...binding, verifiedAt: '2026-01-01T12:00:00Z', committedAt: null,
      transactionId: 'tx', currentManifestId: 'm' },
    catalog: { connection: 'connected', destinationId: 'disk', currentComputerId: 'pc',
      volumeMatch: true, state: 'committed', warnings: [], repositories: [{ ownedByCurrentComputer: true,
        computerId: 'pc', folderName: 'repo', state: 'committed', currentTransactionId: 'tx', currentManifestId: 'm' }] } };
}

test('blockedRepeat: reading health and slow verification never count as checks',()=>{
  const input=fixture(due+45*minute);
  input.catalog.connection='disconnected';
  input.enrollment.reminders=false;
  assert.equal(assessHealth(input).overdueIncident,null);
  const first=assessHealth(input,{check:true});
  assert.equal(first.overdueIncident,null);
  input.journal={receipts:first.incidentReceipts};
  assert.equal(assessHealth(input).overdueIncident,null);
  input.activeOperation={operationId:'running'};
  assert.equal(assessHealth(input,{check:true}).overdueIncident,null);
  delete input.activeOperation;
  delete input.lastClean;
  assert.deepEqual(assessHealth(input,{check:true}).overdueIncident,{
    dueAt:new Date(due).toISOString(),lastVerifiedAt:null,reason:'offline'});
});

test('calendar offsets cannot be reused for different verification or attempt instants',()=>{
  const input=fixture();
  input.taskState.calendar={dueAt:due,dueOffset:-300,slotId:'2026-01-05T09:00',
    verifiedMs:1,verifiedOffset:-300,attemptMs:2,attemptOffset:-240};
  const health=assessHealth(input);
  assert.equal(health.verifiedOffset,undefined);
  assert.equal(health.attemptOffset,undefined);
  input.taskState.calendar.verifiedMs=Date.parse(input.lastClean.verifiedAt);
  assert.equal(assessHealth(input).verifiedOffset,-300);
});

test('replacement cutoff wins even when a due enrollment is still present',()=>{
  const input=fixture();
  input.replacement={previousId:'disk'};
  assert.equal(nextAction(input).action,'wait');
  assert.equal(assessHealth(input).dueAt,null);
});

function staleEnrollmentOnly() {
  const input = fixture();
  input.enrollment.volumeUniqueId = 'previous-volume';
  const { verifiedAt: prior, committedAt, destinationId, ...baseline } = input.lastClean;
  const verifiedAt = new Date(due - minute).toISOString();
  Object.assign(input.catalog,{backupFormatVersion:2, lastKnown:false, checkedAtUtc:verifiedAt});
  Object.assign(input.lastClean,{verifiedAt, outcome:'verified-unchanged', operationId:'manual'});
  input.lastCommitted = {destinationId, transactionId:'tx', committedAt};
  input.lastAttempt = {...input.lastCommitted, schema:'datasafe.app-backup-result', formatVersion:1,
    backupFormatVersion:2, baseline, operationId:'manual', outcome:'verified-unchanged', attemptedAt:verifiedAt,
    verifiedAt, freshScan:true, fullTreeVerified:true, failureCode:null, recoveryAction:'none', warnings:[],
    copyBytes:0, bytesVerified:12, filesVerified:1, historyCounts:{previousVersions:0,deletedFiles:0},
    scanCounts:{files:1,directories:1,unchanged:1,sourceErrors:0,added:0,moved:0,contentChanged:0,metadataChanged:0}};
  const {lastClean,lastCommitted,lastAttempt} = input;
  input.status = {appBackups:{disk:{lastClean,lastCommitted,lastAttempt}}};
  return input;
}

test('stale destination enrollment blocks due writes but preserves a verified manual result',()=>{
  const input = staleEnrollmentOnly();
  const summary = assessHealth(input);
  assert.equal(nextAction(input).action,'blocked');
  assert.equal(summary.scheduleMismatchOnly,true);
  assert.equal(summary.level,'warning');
  assert.deepEqual(summary.issues,['setup']);
  for (const change of [
    f=>f.config.jobs[0].source='other', f=>f.enrollment.sourceFingerprint='other',
    f=>delete f.enrollment.volumeUniqueId, f=>f.catalog.checkedAtUtc='2026-01-01T12:00:00Z',
    f=>f.catalog.repositories[0].currentManifestId='other', f=>delete f.lastAttempt.fullTreeVerified,
    f=>delete f.status, f=>delete f.status.appBackups.disk.lastCommitted,
    f=>f.lastAttempt.scheduledBinding='automatic', f=>f.journal={pending:{}},
    f=>f.journal={failureCode:'access'}, f=>f.activeOperation={}, f=>f.taskState.verified=false,
    f=>{f.enrollment.volumeUniqueId='vol'; f.taskState.verified=false;},
    f=>{f.enrollment.volumeUniqueId='vol'; f.enrollment.sourceFingerprint='other';}
  ]) {
    const changed = staleEnrollmentOnly();
    change(changed);
    assert.ok(!assessHealth(changed).scheduleMismatchOnly,String(change));
  }
});

test('late presentation never grants writes or hides the underlying drive mismatch',()=>{
  const input=staleEnrollmentOnly();
  input.now+=day;
  const summary=assessHealth(input);
  assert.ok(summary.issues.includes('late'));
  assert.equal(nextAction(input).action,'blocked');
  assert.equal(hasDestinationMismatch(input),true);
  input.enrollment.volumeUniqueId='vol';
  assert.equal(hasDestinationMismatch(input),false);
});

test('an incomplete verification cannot advance the schedule or hide the prior failure',()=>{
  const input=fixture();
  input.journal={failureCode:'source',firstFailureAt:new Date(due-minute).toISOString()};
  input.lastAttempt={outcome:'verified-unchanged',operationId:'check'};
  Object.assign(input.lastClean,{...input.lastAttempt,verifiedAt:new Date(due).toISOString()});
  const result=assessHealth(input);
  assert.equal(result.lastSuccessAt,null);
  assert.ok(result.issues.includes('partial'));
  assert.ok(result.notificationKey);
});

test('scheduled source failure advises reconnect or Change without retrying automatically', () => {
  const input = fixture();
  input.journal = {failureCode:'source', firstFailureAt:'2026-01-05T13:59:00Z'};
  assert.match(assessHealth(input).action, /reconnect.*Change/i);
  assert.equal(nextAction(input).action,'blocked');
  input.journal.failureCode = 'warning';
  assert.doesNotMatch(assessHealth(input).action,/reconnect.*Change/i);
});

test('first wake runs at due; grace delays only reminders; active work silences them', () => {
  assert.equal(nextAction(fixture(due - 1)).nextEligibleAt, '2026-01-05T14:00:00.000Z');
  assert.equal(nextAction(fixture()).action, 'run');
  assert.equal(assessHealth(fixture(due + 15 * minute - 1)).notificationKey, null);
  const input = fixture(due + 15 * minute);
  assert.ok(assessHealth(input).notificationKey);
  input.activeOperation = {};
  assert.equal(nextAction(input).action, 'wait');
  assert.equal(assessHealth(input).notificationKey, null);
});

test('sleep coalesces runs but never shifts the escalation anchor; receipts survive restart', () => {
  const receipts = [];
  for (const [days, level] of [[0,'late'], [3,'yellow'], [7,'orange'], [14,'red'], [30,'critical'], [37,'critical']]) {
    const input = { ...fixture(due + (days ? days * day : 15 * minute)), journal: { receipts } };
    const health = assessHealth(input);
    assert.equal(health.dueAt, '2026-01-05T14:00:00.000Z');
    assert.equal(health.level, level);
    assert.ok(health.notificationKey);
    receipts.push(...health.notificationReceipts);
    assert.equal(assessHealth(structuredClone(input)).notificationKey, null);
    if (days === 37) assert.equal(nextAction(input).slotId, '2026-02-11T09:00');
  }
});

test('weekly success exactly on due skips that slot; catch-up clears overdue', () => {
  const input = fixture(due + 10 * day);
  input.enrollment.schedule = { frequency: 'weekly', dayOfWeek: 'Monday', time: '09:00' };
  input.lastClean.verifiedAt = '2026-01-05T14:00:00Z';
  assert.equal(assessHealth(input).level, 'yellow');
  assert.equal(nextAction(input).slotId, '2026-01-12T09:00');
  input.lastClean.verifiedAt = '2026-01-15T14:00:00Z';
  assert.equal(assessHealth(input).notificationKey, null);
  assert.equal(nextAction(input).nextEligibleAt, '2026-01-19T14:00:00.000Z');
});

test('spring gap starts at first valid minute and repeated hour uses only one slot', () => {
  const spring = fixture(Date.parse('2026-03-08T07:00:00Z'));
  spring.enrollment.enrolledAt = '2026-03-07T17:00:00Z';
  spring.enrollment.schedule.time = '02:30';
  assert.equal(assessHealth(spring).dueAt, '2026-03-08T07:00:00.000Z');
  const fall = fixture(Date.parse('2026-11-01T06:45:00Z'));
  fall.enrollment.enrolledAt = '2026-10-31T17:00:00Z';
  fall.enrollment.schedule.time = '01:30';
  assert.equal(assessHealth(fall).dueAt, '2026-11-01T05:30:00.000Z');
  fall.journal = { slotId: '2026-11-01T01:30', attempts: 1 };
  assert.notEqual(nextAction(fall).action, 'run');
  fall.now -= day;
  assert.notEqual(nextAction(fall).action, 'run');
});

test('legacy error and warning keep only this destination’s clean date across reloads',()=>{
  const input=fixture();
  input.config.destination.backupFormatVersion=1;
  for(const result of ['error','warning']){
    input.status={legacyCleanAt:{disk:'2026-01-02T10:00:00Z'},lastBackupResult:result,lastBackupAt:'2026-01-03T10:00:00Z'};
    const health=assessHealth(JSON.parse(JSON.stringify(input)));
    assert.equal(health.lastSuccessAt,'2026-01-02T10:00:00.000Z');
    assert.ok(health.issues.includes(result==='error'?'failed':'partial'));
  }
});
test('a late mismatch with a separate failed attempt remains blocked and independently reportable',()=>{
  const input=fixture(due+day);
  input.catalog.volumeMatch=false;
  input.lastAttempt={outcome:'failed',failureCode:'access'};
  const health=assessHealth(input);
  assert.deepEqual(health.issues,['wrong-drive','access','late']);
  assert.equal(nextAction(input).action,'blocked');
  const {projectDriveNotice}=require('../backup-view');
  assert.equal(typeof projectDriveNotice,'function');
  const result=projectDriveNotice({driveBlocked:health.issues.includes('wrong-drive'),
    overdue:health.issues.includes('late'),relatedFailure:false});
  assert.deepEqual(result, {combineOverdue:true, combineFailure:false});
});

test('offline escalation explains how long the backup has been overdue',()=>{
  const input=fixture(due+14*day);
  input.catalog.connection='disconnected';
  assert.match(assessHealth(input).message,/14 days/);
});

test('offline blocks immediately and consumes missed receipt; reconnect retains partial issue', () => {
  const input = fixture();
  input.lastAttempt = { outcome: 'committed-with-warning', message: 'SECRET' };
  const offline = { ...input, catalog: { connection: 'disconnected', lastKnown: true } };
  const alert = assessHealth(offline);
  assert.ok(alert.notificationKey);
  assert.equal(nextAction(offline).reason, 'offline');
  input.now += 16 * minute;
  input.journal = { receipts: alert.notificationReceipts };
  const health = assessHealth(input);
  assert.ok(health.issues.includes('partial'));
  assert.ok(!health.issues.includes('offline'));
  assert.ok(!JSON.stringify(health).includes('SECRET'));
  assert.match(health.notificationKey, /:partial:/);
  assert.equal(nextAction(input).action, 'run');
});

test('offline receipt covers only the displayed issue; urgent failures still alert on reconnect', () => {
  for (const code of ['access','low-space']) {
    const input = fixture();
    input.journal = {failureCode:code, firstFailureAt:new Date(input.now).toISOString()};
    const offline = {...input, catalog:{connection:'disconnected'}};
    input.journal.receipts = assessHealth(offline).notificationReceipts;
    assert.equal(assessHealth(offline).notificationKey,null);
    const exposed = assessHealth(input);
    assert.ok(exposed.notificationKey?.includes(code));
    input.journal.receipts.push(...exposed.notificationReceipts);
    assert.equal(assessHealth(input).notificationKey,null);
  }
});

test('manual and legacy never launch; legacy success and integrity are independent', () => {
  const input = fixture();
  delete input.enrollment;
  delete input.lastClean;
  assert.ok(assessHealth(input).issues.includes('never'));
  assert.ok(assessHealth(input).issues.includes('manual'));
  assert.equal(assessHealth(input).dueAt, null);
  assert.notEqual(nextAction(input).action, 'run');
  input.config.destination.backupFormatVersion = 1;
  input.status = { lastBackupAt: '2026-01-04T13:00:00-05:00', lastBackupResult: 'success', integrity: { level: 'error' } };
  assert.equal(assessHealth(input).lastSuccessAt, '2026-01-04T18:00:00.000Z');
  assert.ok(assessHealth(input).issues.includes('integrity'));
  assert.notEqual(nextAction(input).action, 'run');
});

test('fail closed on unknown evidence, unsafe media and setup loss', () => {
  for (const value of ['2025-02-30T12:00:00Z', '2026-01-06T00:00:00Z', '2025-12-01', null]) {
    const input = fixture();
    input.lastClean.verifiedAt = value;
    assert.equal(assessHealth(input).lastSuccessAt, null);
    assert.equal(nextAction(input).action, 'blocked');
  }
  const input = fixture();
  assert.equal(nextAction({ ...input, taskState: null }).reason, 'setup');
  assert.equal(nextAction({ ...input, journal: { pending: true } }).action, 'reconcile');
  input.catalog.volumeMatch = false;
  assert.equal(nextAction(input).reason, 'wrong-drive');
  input.catalog.volumeMatch = true;
  input.catalog.repositories[0].currentTransactionId = 'unknown';
  assert.equal(nextAction(input).reason, 'integrity');
});

test('unconfirmed attempted slot warns once even with routine reminders off',()=>{
  const input=fixture();
  input.config.reminders.enabled=false;
  input.journal={slotId:nextAction(input).slotId,attempts:1};
  const health=assessHealth(input);
  assert.equal(health.title,'Scheduled backup not confirmed');
  assert.ok(health.notificationKey);
  input.journal.receipts=health.notificationReceipts;
  assert.equal(assessHealth(input).notificationKey,null);
});

test('urgent failures survive muted reminders; transient retries only at +15/+60', () => {
  const input = fixture(due + 15 * minute);
  input.config.reminders.enabled = false;
  assert.equal(assessHealth(input).notificationKey, null);
  input.journal = { slotId: '2026-01-05T09:00', attempts: 1, firstFailureAt: '2026-01-05T14:00:00Z' };
  for (const failureCode of ['access','low-space','interrupted','failed']) {
    input.journal.failureCode = failureCode;
    assert.equal(nextAction(input).action, 'blocked');
    assert.ok(assessHealth(input).issues.includes(failureCode));
    assert.ok(assessHealth(input).notificationKey);
  }
  input.journal.failureCode = 'busy';
  assert.equal(nextAction(input).action, 'run');
  input.journal.attempts++;
  assert.equal(nextAction(input).nextEligibleAt, '2026-01-05T15:00:00.000Z');
  input.now += 45 * minute;
  assert.equal(nextAction(input).action, 'run');
  input.journal.attempts++;
  assert.equal(nextAction(input).action, 'blocked');
});

test('older reminders stay consumed after sleeping through a threshold then rolling the clock back', () => {
  const input = fixture(due + 14 * day);
  input.journal = { receipts: assessHealth(input).notificationReceipts };
  input.now -= day;
  assert.equal(assessHealth(input).notificationKey, null);
  input.journal.slotId = '2026-01-19T09:00';
  assert.equal(nextAction(input).reason, 'clock');
});

test('recovery is not clean, changed sources require setup and untrusted schedules cannot run', () => {
  const input = fixture();
  input.lastAttempt = { operationId: 'new', outcome: 'committed', freshScan: false };
  assert.ok(assessHealth(input).issues.includes('partial'));
  assert.equal(nextAction(input).action, 'blocked');
  delete input.lastAttempt;
  input.enrollment.schedule.time = ['09:00'];
  assert.equal(nextAction(input).reason, 'setup');
  input.enrollment.schedule.time = '09:00';
  input.config.jobs[0].source = 'pictures';
  assert.equal(nextAction(input).reason, 'setup');
});

test('legacy preserves drive guidance without issuing incremental reminders', () => {
  const input = fixture();
  input.config.destination.backupFormatVersion = 1;
  input.status = { destinationStatus: 'Drive Not Connected' };
  assert.ok(assessHealth(input).issues.includes('offline'));
  input.status.destinationStatus = 'Destination Not Recognized';
  assert.ok(assessHealth(input).issues.includes('wrong-drive'));
  assert.equal(assessHealth(input).notificationKey, null);
});
