const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '..');
const viewPath = path.join(root, 'backup-view.js');
const view = fs.existsSync(viewPath) ? require(viewPath) : {};
const destinationId = 'beta-destination';
const setup = {
  outcome:'checked', requestId:'11111111-1111-4111-8111-111111111111',
  provider:'OneDrive', verificationScope:'local-configuration', checkedAt:'2025-07-09T12:34:00.000Z',
  installation:'machine', accountConfigured:true, running:true, desktop:'inside', documents:'inside',
  summary:'Exited with code 0. C:\\PRIVATE user@example.com', recommendations:['PRIVATE']
};
test('cloudSetupPresentation renders only verified local observations and actionable gaps',()=>{
  assert.equal(typeof view.projectOneDriveSetup,'function');
  const project = cloud => {
    const p = view.projectOneDriveSetup(cloud);
    assert.doesNotMatch(JSON.stringify(p),/PRIVATE|@|Exited|signed in|uploaded|protected/i);
    return p;
  };
  for (const cloud of [null,{summary:setup.summary,checkedAt:setup.checkedAt},{...setup,running:'yes'}]) {
    assert.equal(project(cloud).checkedLabel,'');
    assert.match(project(cloud).action,/Check OneDrive setup/);
  }
  const good = project(setup);
  assert.match(good.message,/running.*Desktop and Documents are in OneDrive/i);
  assert.match(good.action,/cloud icon.*Windows clock/i);
  assert.match(good.checkedLabel,/12:34:00 PM UTC/);
  for (const [change,step] of [
    [{installation:'absent'},/installation/i], [{running:false},/Start OneDrive/i],
    [{accountConfigured:false},/account/i], [{desktop:'unknown'},/Desktop/],
    [{documents:'outside'},/Documents/]
  ]) {
    const result = project({...setup,...change});
    assert.equal(result.tone,'warning');
    assert.match(result.action,step);
  }
  const failed = project({outcome:'failed',previous:setup});
  assert.match(failed.title,/could not/i);
  assert.match(failed.checkedLabel,/previous/i);
  assert.match(failed.message,/earlier|previous/i);
});

test('albertaClock uses per-instant Windows rules, including earlier OneDrive results',()=>{
  const checkedAt='2026-12-28T15:18:16.797Z', now=Date.parse(checkedAt);
  assert.match(view.formatDisplayTime(checkedAt,-360),/9:18:16 AM$/);
  assert.match(view.formatDisplayTime(checkedAt,330),/8:48:16 PM$/);
  for (const bad of [undefined,841,-841,1.5,'60']) assert.match(view.formatDisplayTime(checkedAt,bad),/3:18:16 PM UTC$/);
  for (const bad of [null,'','oops','18:37']) assert.equal(view.formatDisplayTime(bad,-360),'');
  const previous={...setup,checkedAt};
  const result=view.projectOneDriveSetup({outcome:'failed',previous},now,{[now]:-360});
  assert.match(result.checkedLabel,/Previous check: .*9:18:16 AM$/);
  assert.doesNotMatch(result.checkedLabel,/8:18/);
});

test('late display replies cannot replace newer OneDrive evidence on the dashboard or dialog',async()=>{
  const h=renderer(); await settle();
  const pending=[];
  h.api.displayOffsets=times=>new Promise(resolve=>pending.push(offset=>resolve(Object.fromEntries(times.map(ms=>[ms,offset])))));
  h.context.firstCloud=setup;
  h.run("state.config.knownDestinations=Array.from({length:129},(_,id)=>({id,lastSnapshotAt:Date.UTC(2025,1,1)+id}))");
  h.run('state.status.cloud=firstCloud; renderStatus(); renderOneDriveSetup(true)');
  await settle();
  h.run("state.config.knownDestinations=[]");
  h.run("state.status.cloud={...firstCloud,checkedAt:'2025-07-09T15:18:16.797Z'}; renderStatus(); renderOneDriveSetup(true)");
  await settle();
  assert.equal(pending.length,2);
  pending[1](-360); await settle();
  pending[0](-420); await settle();
  assert.equal(pending.length,2,'obsolete dashboard dates must not start another batch');
  assert.match(h.node('cloud-checked').textContent,/9:18:16 AM$/);
  assert.equal(h.node('result-modal-list').children[0].textContent,h.node('cloud-checked').textContent);
  assert.equal(h.run("formatTimeOfDay('18:37')"),'6:37 PM');
});

test('legacy dates and previous OneDrive evidence share a batch, wall times stay literal',async()=>{
  const f=fixture(), checkedAt='2025-07-09T15:18:16.797Z';
  delete f.config.destination.backupFormatVersion;
  f.catalog=null;
  f.config.terms.acceptedAt=checkedAt;
  f.status.lastBackupAt='2025-07-09T08:18:16.7970000-07:00';
  f.status.cloud={outcome:'failed',previous:{...setup,checkedAt}};
  const h=renderer(f), batches=[];
  h.api.displayOffsets=async times=>{batches.push([...times]);return {[Date.parse(checkedAt)]:-360};};
  await settle();
  h.run('renderOneDriveSetup(true)');
  assert.deepEqual(batches,[[Date.parse(checkedAt)]]);
  assert.match(h.node('last-backup').textContent,/9:18:16 AM$/);
  assert.match(h.node('settings-terms-status').textContent,/9:18:16 AM/);
  assert.match(h.node('result-modal-list').children[0].textContent,/Previous check: .*9:18:16 AM$/);
  assert.match(h.run("formatSnapshotLabel('2025-07-09_15-18-16')"),/3:18/);
});

test('Windows offsets on warnings take priority over the fallback batch',()=>{
  const ms=Date.parse('2026-12-28T15:18:16.797Z');
  const health={issues:['late'],dueAt:ms,dueOffset:-360,lastSuccessAt:ms,verifiedOffset:-360};
  const warning=view.projectHealth(health,{outcome:'failed',attemptedAt:ms},{[ms]:-420});
  assert.match(warning.message,/9:18:16 AM/);
  assert.match(warning.last,/9:18:16 AM/);
  assert.match(warning.attempt,/8:18:16 AM/);
});

test('legacy weekly settings are never saved by OneDrive check or Retry',async()=>{
  const f=fixture();
  delete f.config.destination.backupFormatVersion;
  f.catalog=null;
  f.config.schedule={enabled:true,frequency:'weekly',dayOfWeek:'Saturday',time:'05:47'};
  f.config.retention={days:9,months:4,years:2};
  const h=renderer(f);
  let saves=0,checks=0;
  h.api.saveConfig=async()=>{saves++;return f;};
  h.api.checkCloud=async()=>{
    if(++checks===1) throw Error('Failed');
    return {status:{cloud:setup}};
  };
  await settle();
  assert.equal(h.run('isIncremental()'),false);
  await h.node('run-cloud-check').click();
  await settle();
  await h.node('result-modal-secondary').click();
  await settle();
  assert.equal(checks,2);
  assert.equal(saves,0);
  for(const key of ['schedule','retention']) {
    assert.deepEqual(JSON.parse(h.run('JSON.stringify(state.config.'+key+')')),f.config[key]);
  }
});

test('cloudSetupPresentation check, explicit open, failure, retry and help share a safe result',async()=>{
  const h=renderer();
  await settle();
  let opens=0, checks=0, saves=0;
  h.api.saveConfig=async()=>{saves++; return h.payload;};
  h.api.openOneDrive=async()=>{opens++; throw Error('PRIVATE');};
  h.api.checkCloud=async()=>{
    if (++checks===2) throw Error('PRIVATE');
    return {status:{cloud:setup}};
  };
  await h.node('run-cloud-check').click();
  await settle();
  assert.equal(saves,0);
  assert.equal(opens,0);
  assert.equal(h.node('cloud-summary').textContent,h.node('result-modal-message').textContent);
  assert.match(h.node('cloud-summary').textContent,/running/);
  assert.equal(h.node('result-modal-secondary').textContent,'Open OneDrive');
  await h.node('result-modal-secondary').click();
  await settle();
  assert.equal(opens,1);
  assert.doesNotMatch(h.node('result-modal-message').textContent,/PRIVATE/);
  await h.node('result-modal-close').click();
  await h.node('run-cloud-check').click();
  await settle();
  assert.match(h.node('cloud-checked').textContent,/previous/i);
  assert.equal(h.node('result-modal-title').textContent,h.node('cloud-health-label').textContent);
  assert.equal(h.node('result-modal-secondary').textContent,'Retry');
  await h.node('result-modal-secondary').click();
  await settle();
  assert.equal(checks,3);
  await h.node('result-help').click();
  assert.equal(h.node('support-dialog').open,true);
});
function fixture() {
  const destination = { id: destinationId, driveLetter: 'X', label: 'Sample USB', backupFormatVersion: 2, volumeUniqueId: 'volume-A', manualBetaConfirmedAt: '2026-10-19T00:00:00Z' };
  const repository = { computerId: 'pc', computerName: 'Test PC', ownedByCurrentComputer: true, state: 'committed', currentManifestId: 'manifest-A', currentTransactionId: 'tx-A', committedAt: null, backupCreatedAt: '2026-10-18T10:00:00Z', locations: [{ locationId: 'latest', kind: 'latest', partial: false }, { locationId: 'previous-A', kind: 'previous', partial: true }, { locationId: 'deleted-A', kind: 'deleted', partial: true }], capabilities: { browse: true, manualBackup: true, legacyRestore: false, manualVerify: false, automaticRetention: false } };
  return { config: { destination, knownDestinations: [destination], jobs: [], schedule: { enabled: false }, reminders: { enabled: false }, cloudCheck: { enabled: false }, terms: { version: '2026-03-16', acceptedVersion: '2026-03-16', acceptedAt: '2026-10-19T00:00:00Z' } }, status: { recentSnapshots: [], snapshotCatalog: [] }, catalog: { schema: 'datasafe.app-catalog', formatVersion: 1, destinationId, backupFormatVersion: 2, connection: 'connected', volumeMatch: true, state: 'committed', checkedAtUtc: '2026-10-19T00:00:00Z', lastKnown: false, currentComputerId: 'pc', latestCommittedAt: null, repositories: [repository], legacySnapshots: [], warnings: [] }, lastAttempt: null, activeOperation: null, meta: { version: 'test', isPackaged: false } };
}

test('verified check distinguishes the original version and requires current health and pointer', () => {
  const f = fixture();
  const verifiedAt = '2026-10-19T00:00:00.000Z';
  f.now = Date.parse(verifiedAt);
  f.lastAttempt = { outcome:'verified-unchanged', destinationId, backupFormatVersion:2, verifiedAt,
    transactionId:'tx-A', currentManifestId:'manifest-A', computerId:'pc', message:'No changes found' };
  f.health = { issues:['manual'], level:'info', lastSuccessAt:verifiedAt };
  const result = view.projectBackupView(f);
  assert.match(result.message, /checked just now.*no changes found/i);
  assert.match(result.backupTimeLabel, /last version saved.*2026/i);
  assert.match(view.projectBackupView({...f, now:f.now+120000}).message, /checked .*2026.*no changes found/i);
  for (const change of [
    g => g.health.issues.push('interrupted'), g => g.catalog.lastKnown=true,
    g => g.catalog.repositories[0].currentManifestId='different',
    g => g.catalog.repositories[0].ownedByCurrentComputer=false,
    g => g.health.lastSuccessAt=null, g => g.catalog.checkedAtUtc='2025-03-21',
    g => g.catalog.volumeMatch=false
  ]) {
    const changed = structuredClone(f);
    change(changed);
    const invalid = view.projectBackupView(changed);
    assert.notEqual(invalid.tone, 'good');
    assert.doesNotMatch(invalid.message,/no changes found/i);
  }
});

test('pending-ready warning shows a verified no-change result in dashboard and dialog',async()=>{
  const f=fixture(), verifiedAt=new Date(Date.now()-1000).toISOString();
  f.catalog.checkedAtUtc=verifiedAt;
  f.lastAttempt={outcome:'verified-unchanged',destinationId,backupFormatVersion:2,verifiedAt,
    transactionId:'tx-A',currentManifestId:'manifest-A',computerId:'pc'};
  f.health={enabled:false,level:'warning',issues:['manual'],lastSuccessAt:verifiedAt,
    replacement:{pending:true,ready:true,canReuse:true},title:'Automatic backups are paused',action:'Review schedule.'};
  const h=renderer(f);
  await settle();
  await h.run("invokeAction('/api/run-backup', { skipSave: true })");
  for(const id of ['protection-message','latest-attempt','result-modal-message']) {
    assert.match(h.node(id).textContent,/no changes found/i);
  }
  assert.equal(h.node('backup-status-card').dataset.level,'warning');
  f.health.replacement.ready=false;
  assert.equal(view.projectBackupView(f).unchanged,false);
});

test('schedule-only warning keeps Settings guidance in the dashboard and manual result',async()=>{
  const f=fixture();
  const verifiedAt=new Date(Date.now()-3000).toISOString();
  f.catalog.checkedAtUtc=verifiedAt;
  f.lastAttempt={outcome:'verified-unchanged',destinationId,backupFormatVersion:2,verifiedAt,
    transactionId:'tx-A',currentManifestId:'manifest-A',computerId:'pc'};
  f.health={enabled:true,level:'warning',issues:['setup'],scheduleMismatchOnly:true,lastSuccessAt:verifiedAt,
    title:'Automatic backups need attention',action:'Review automatic backups in Settings.'};
  const message='Backup checked — no changes found. Automatic backups need attention. Review your schedule in Settings.';
  const result=view.projectBackupView(f);
  assert.equal(result.tone,'warning');
  assert.equal(result.message,message);
  const h=renderer(f);
  await settle();
  await h.run("invokeAction('/api/run-backup', { skipSave: true })");
  assert.equal(h.node('protection-message').textContent,message);
  assert.equal(h.node('latest-attempt').textContent,'Checked just now — no changes found.');
  h.context.Date = class extends Date { static now() { return Date.parse(verifiedAt) + 60001; } };
  h.run('renderStatus()');
  assert.match(h.node('latest-attempt').textContent,/^Checked .*\d.* — no changes found\.$/);
  assert.equal(h.node('protection-message').textContent,message);
  assert.ok(h.node('result-modal-message').textContent.startsWith(message));
  assert.equal(h.node('backup-status-card').dataset.level,'warning');
  for (const change of [g=>delete g.health.scheduleMismatchOnly,g=>g.health.issues.push('partial'),
    g=>g.catalog.lastKnown=true,g=>g.catalog.repositories[0].currentManifestId='other']) {
    const changed=structuredClone(f);
    change(changed);
    assert.doesNotMatch(view.projectBackupView(changed).message,/no changes found/i);
  }
});

test('decimalSizes promotes rounded units without inventing a size', () => {
  for (const [bytes, expected] of [[0,'0 bytes'], [1,'1 byte'], [999,'999 bytes'], [1000,'1 KB'],
    [999949,'999.9 KB'], [999950,'1 MB'], [1500000,'1.5 MB'], [50000000,'50 MB'],
    [999950000,'1 GB'], [1e9,'1 GB'], [1e12,'1 TB']]) assert.equal(view.formatBackupBytes?.(bytes), expected);
  for (const invalid of [-1, null, '12', Infinity, NaN, 1.5]) assert.equal(view.formatBackupBytes(invalid), '');
});

test('only current, browseable history confirms the previous version in the result and dashboard', async () => {
  const f = fixture();
  f.health = { level:'info', issues:[], action:'Ready' };
  const location = f.catalog.repositories[0].locations[1];
  location.transactionId = 'tx-A';
  const a = f.lastAttempt = { destinationId, backupFormatVersion:2, outcome:'committed', transactionId:'tx-A',
    copyBytes:50000000, scanCounts:{files:25, added:0, contentChanged:1, metadataChanged:0, unchanged:24},
    historyCounts:{previousVersions:1, deletedFiles:0} };
  const lead = '1 file updated (50 MB). Your previous version is available.';
  const result = () => view.projectBackupView(f).message;
  assert.ok(result().startsWith(lead), result());
  assert.equal(result().match(/50 MB/g).length, 1);
  assert.match(result(), /24 unchanged/);
  const h = renderer(f); await settle();
  assert.ok(h.node('protection-message').textContent.startsWith(lead));
  assert.equal(a.copyBytes, 50000000);
  location.transactionId = 'old';
  assert.doesNotMatch(result(), /previous version/i);
  location.transactionId = 'tx-A';
  a.historyCounts.previousVersions = 0;
  assert.doesNotMatch(result(), /previous version/i);
  a.scanCounts.contentChanged = 2; a.scanCounts.unchanged = 23;
  assert.match(result(), /^2 files updated \(50 MB\)/);
  a.copyBytes = 0;
  a.scanCounts = { files:1, added:0, contentChanged:0, metadataChanged:1, unchanged:0 };
  assert.match(result(), /1 metadata only.*0 bytes copied/i);
  a.outcome = 'failed';
  assert.doesNotMatch(result(), /updated|copied|available/i);
});

test('mixed changes retain deletion counts even without a browseable history entry', () => {
  const f = fixture();
  f.lastAttempt = { destinationId, backupFormatVersion:2, outcome:'committed', transactionId:'tx-A',
    copyBytes:1500000, scanCounts:{files:5, added:1, moved:1, contentChanged:1, metadataChanged:1, unchanged:1},
    historyCounts:{previousVersions:1, deletedFiles:2} };
  const { message } = view.projectBackupView(f);
  assert.match(message, /1 added.*1 moved.*1 content changed.*1 metadata only.*1 unchanged.*2 deleted.*1.5 MB copied/);
  assert.doesNotMatch(message, /available|now includes/);
});

test('expired save estimates do not suggest confirmation', () => {
  const sampledAt = '2026-10-19T00:00:00Z';
  const operation = { operationId: 'op', destinationId, backupFormatVersion: 2, startedAt: sampledAt,
    phase: 'applying', timing: { activity: 'applying', etaScope: 'total', etaSeconds: 120, sampledAt } };
  const project = age => view.projectBackupProgress({ operation, now: Date.parse(sampledAt) + age * 1000 });
  assert.equal(project(0).etaText, 'About 2 minutes remaining. Keep your drive connected.');
  assert.equal(project(30).etaText, 'Still saving your changes. Keep your drive connected.');
  operation.timing.etaSeconds = 5;
  assert.equal(project(5).etaText, 'Still saving your changes. Keep your drive connected.');
  operation.phase = 'complete';
  assert.equal(project(5).etaText, 'Finishing up…');
});

test('checkingTimeline shows real bytes and verification-only ETA on both surfaces', async () => {
  const f=fixture(), sampledAt=new Date().toISOString();
  const op=f.activeOperation={operationId:'run', destinationId, backupFormatVersion:2, phase:'checking',startedAt:sampledAt,
    timing:{activity:'checking',filesChecked:25,verifiedFiles:0,verificationTotalFiles:25,verifiedBytes:420000000,
      verificationTotalBytes:1000000000,etaScope:'checking',etaSeconds:65,sampledAt}};
  const h=renderer(f); await settle();
  h.run("showResultModal({title:'Backup In Progress', message:'Working'}); refreshBackupProgress()");
  for (const message of [h.node('protection-message').textContent,
    h.node('result-progress-detail').textContent+' '+h.node('result-progress-eta').textContent]) {
    assert.match(message,/420 MB of 1 GB checked/);
    assert.match(message,/0 of 25 files verified/);
    assert.match(message,/minute.*checking/i);
    assert.doesNotMatch(message,/unchanged|complete|25 files checked/i);
  }
  const stale=view.projectBackupProgress({operation:op,now:Date.parse(sampledAt)+31000});
  assert.equal(stale.etaSeconds,null);
  assert.doesNotMatch(stale.etaText,/backup time|left|remaining/i);
  h.subscriptions.progress({...op,timing:{...op.timing,verifiedBytes:530000000,sampledAt:new Date(Date.now()+1000).toISOString()}});
  await settle();
  h.subscriptions.progress(op);
  await settle();
  assert.match(h.node('protection-message').textContent,/530 MB/);
  f.catalog.connection='disconnected';
  await h.run('refreshBackupCatalog();');
  h.run('refreshBackupProgress()');
  for (const message of [h.node('protection-message').textContent,h.node('result-progress-eta').textContent]) {
    assert.doesNotMatch(message,/minute|remaining|left|MB/);
  }
});

test('checkingTimeline: both surfaces age a byte estimate even while empty files advance', async () => {
  const f=fixture(), now=Date.now(), etaSampledAt=new Date(now-31000).toISOString();
  const op=f.activeOperation={operationId:'run',destinationId,backupFormatVersion:2,phase:'checking',
    startedAt:new Date(now-39000).toISOString(),timing:{activity:'checking',filesChecked:100,
      verifiedFiles:0,verificationTotalFiles:100,verifiedBytes:40,verificationTotalBytes:1000,
      etaScope:'checking',etaSeconds:192,etaSampledAt,sampledAt:etaSampledAt}};
  const h=renderer(f); await settle();
  h.run("showResultModal({title:'Backup In Progress', message:'Working'}); refreshBackupProgress()");
  for (const verifiedFiles of [1,2,3]) {
    const sampledAt=new Date(now-31000+verifiedFiles*9000).toISOString();
    h.subscriptions.progress({...op,timing:{...op.timing,verifiedFiles,sampledAt}});
    await settle();
  }
  for (const message of [h.node('protection-message').textContent,
    h.node('result-progress-detail').textContent+' '+h.node('result-progress-eta').textContent]) {
    assert.match(message,/3 of 100 files verified/);
    assert.doesNotMatch(message,/minute|remaining|left/i);
  }
});

test('checking a tree has no copying or saving ETA', () => {
  const operation = { operationId:'run', destinationId, backupFormatVersion:2, phase:'checking',
    startedAt:'2026-10-19T00:00:00Z', timing:{ activity:'checking', filesChecked:4,
      sampledAt:'2026-10-19T00:00:00Z', etaSeconds:50 } };
  const result = view.projectBackupProgress({ operation, now:operation.startedAt });
  assert.match(result.label,/checking.*4 files scanned/i);
  assert.doesNotMatch(result.label,/copy|sav/i);
  assert.equal(result.etaSeconds,null);
});

// Break caught: extrapolating phase percent into byte progress or a guessed ETA.
test('v2 phases have elapsed time but no guessed ETA', () => {
  for (const phase of ['starting', 'scanning', 'staging', 'applying', 'finished-with-issue']) {
    const result = view.projectBackupProgress({ operation: { backupFormatVersion: 2, startedAt: '2026-10-19T00:00:00Z' }, progress: { phase, percent: 90 }, now: '2026-10-19T00:20:00Z' });
    assert.equal(result.elapsedSeconds, 1200); assert.equal(result.etaSeconds, null); assert.equal(result.indeterminate, true); assert.equal(result.percent, null);
  }
});
test('only fresh matching samples count down, never beyond confirmation', () => {
  const operation = { operationId: 'run', destinationId, backupFormatVersion: 2, startedAt: '2026-10-19T00:00:00Z' };
  const sampledAt = '2026-10-19T00:20:00Z';
  const project = (etaSeconds, age = 0, overrides = {}) => view.projectBackupProgress({
    operation, now: Date.parse(sampledAt) + age * 1000,
    progress: { ...operation, phase: 'scanning', timing: { activity: 'scanning', filesChecked: 1245, sampledAt, etaSeconds }, ...overrides }
  });
  assert.equal(project(150).etaText, 'About 3 minutes remaining');
  assert.equal(project(45).etaText, 'Less than a minute remaining');
  assert.equal(project(65, 10).etaSeconds, 55);
  assert.equal(project(null).label, 'Checking files… ' + (1245).toLocaleString() + ' files checked');
  for (const result of [project(150, 30), project(5, 5), project(150, -1), project('150'),
    project(150, 0, { operationId: 'old' }), project(150, 0, { destinationId: 'other' })]) {
    assert.equal(result.etaSeconds, null);
    assert.doesNotMatch(result.etaText, /remaining|success|complete/i);
  }
  assert.equal(project(150, 0, { phase: 'complete' }).etaText, 'Finishing up…');
});
test('only confirmed incremental scans show complete counts including empty files', () => {
  const f = fixture();
  const a = f.lastAttempt = { destinationId, backupFormatVersion: 2, outcome: 'committed', transactionId: 'tx-A', recoveryAction: 'none', copyBytes: 13,
    scanCounts: { files: 10, added: 1, contentChanged: 2, metadataChanged: 3, unchanged: 4 } };
  assert.match(view.projectBackupView(f).message, /10 files.*1 added.*2 content changed.*3 metadata only.*4 unchanged.*13 bytes copied/i);
  a.copyBytes = 0;
  a.scanCounts = { files: 1, added: 1, contentChanged: 0, metadataChanged: 0, unchanged: 0 };
  assert.match(view.projectBackupView(f).message, /1 added.*0 bytes copied/i);
  assert.doesNotMatch(view.projectBackupView(f).message, /no changes|no file content needed/i);
  a.scanCounts.added = 0;
  a.scanCounts.moved = 1;
  assert.match(view.projectBackupView(f).message, /1 moved.*0 bytes copied/i);
  assert.doesNotMatch(view.projectBackupView(f).message, /no changes|no file content needed/i);
  a.scanCounts = { files: 1 };
  assert.doesNotMatch(view.projectBackupView(f).message, /unchanged|added|%/i);
  a.recoveryAction = 'committed';
  assert.doesNotMatch(JSON.stringify(view.projectBackupView(f)), /up to date|bytes copied|no file content needed/i);
  a.recoveryAction = 'none';
  a.transactionId = 'old';
  a.message = 'Stale success';
  const stale = view.projectBackupView(f);
  assert.doesNotMatch(stale.title + stale.message, /up to date|stale success|bytes copied|no file content needed/i);
  assert.equal(stale.tone, 'warning');
  a.outcome = 'committed-with-warning';
  a.warnings = ['Inspect cleanup'];
  const warning = view.projectBackupView(f);
  assert.doesNotMatch(warning.title + warning.message, /saved|stale success|bytes copied/i);
  assert.match(warning.message, /Inspect cleanup/);
});
// Break caught: presenting transaction history as dated complete snapshots.
test('partial history is not a dated complete snapshot; unchanged does not increase snapshot count', () => {
  const f = fixture(), initial = view.projectBackupView(f);
  assert.equal(initial.repositories[0].locations[0].label, 'Latest Backup');
  assert.equal(initial.repositories[0].locations[0].partial, false);
  const history = initial.repositories[0].locations.slice(1);
  for (const location of history) { assert.equal(location.partial, true); assert.match(location.label, /Earlier Versions/); assert.match(location.explanation, /partial.*not a complete snapshot/i); }
  f.lastAttempt = { destinationId, backupFormatVersion: 2, outcome: 'committed', transactionId: 'tx-A', committedAt: null, copyBytes: 0 };
  const unchanged = view.projectBackupView(f);
  assert.equal(unchanged.snapshotCount, 1); assert.equal(initial.snapshotCount, 1);
  assert.match(unchanged.message, /no file content needed copying/i); assert.match(unchanged.message, /still.*check/i);
  assert.match(unchanged.backupTimeLabel, /backup created/i); assert.doesNotMatch(unchanged.backupTimeLabel, /completed|committed at/i);
});
// Break caught: same-kind groups lose their dates, making recovery navigation ambiguous.
test('same-kind history groups retain distinguishable producer labels as text with partial-history copy', async () => {
  const f = fixture();
  const labels = ['Backup from 2026-10-18 10-00-00 - Previous Versions', 'Backup from 2026-10-19 11-00-00 <sample> - Previous Versions'];
  f.catalog.repositories[0].locations = labels.map((label, i) => ({ locationId: `previous-${i}`, label, kind: 'previous', partial: true }));
  const result = view.projectBackupView(f);
  assert.notEqual(result.repositories[0].locations[0].label, result.repositories[0].locations[1].label);
  const h = renderer(f); await settle();
  const rows = h.node('backup-locations').children;
  for (let i = 0; i < labels.length; i++) {
    assert.ok(result.repositories[0].locations[i].label.includes(labels[i]));
    assert.match(result.repositories[0].locations[i].explanation, /partial.*not a complete snapshot/i);
    const button = rows[i + 1].children[0];
    assert.ok(button.textContent.includes(labels[i]), 'Producer label must be rendered using textContent');
    await button.click(); assert.equal(h.calls.at(-1)[1].locationId, `previous-${i}`);
  }
});

// Break caught: latest failure/warning losing the last committed identity or inventing success.
test('interrupted backups only recommend Run backup when available', () => {
  const f = fixture();
  f.catalog.state = f.catalog.repositories[0].state = 'recovery-required';
  assert.match(view.projectBackupView(f).message, /Run backup.*recover/i);
  f.catalog.repositories[0].capabilities.manualBackup = false;
  assert.doesNotMatch(view.projectBackupView(f).message, /Run backup|catalog-authorized/i);
  assert.match(view.projectBackupView(f).message, /support|contact/i);
});
test('confirmed scan explains where earlier files went without worker paths', () => {
  const f = fixture();
  for (const location of f.catalog.repositories[0].locations) location.transactionId = 'tx-A';
  f.lastAttempt = { destinationId, backupFormatVersion: 2, outcome: 'committed', transactionId: 'tx-A',
    copyBytes: 25, message: 'Incremental backup completed and verified to E:\\DataSafe Backups\\PC',
    scanCounts: { files: 2, added: 0, contentChanged: 1, metadataChanged: 0, unchanged: 1 },
    historyCounts: { previousVersions: 1, deletedFiles: 1 } };
  const { message } = view.projectBackupView(f);
  assert.match(message, /Earlier Versions.*1 previous version.*1 deleted file/i);
  assert.doesNotMatch(message, /E:\\|I\/O/);
  f.lastAttempt.transactionId = 'stale';
  assert.doesNotMatch(view.projectBackupView(f).message, /1 deleted file/);
});
test('warning, rollback and failed attempt retain authoritative latest backup', () => {
  for (const [outcome, recoveryAction, title] of [['committed-with-warning', 'retained', /saved.*attention/i], ['failed', 'rolledBack', /rolled back/i], ['failed', 'none', /needs attention/i], ['busy', 'none', /already running/i]]) {
    const f = fixture(); f.lastAttempt = { destinationId, backupFormatVersion: 2, outcome, recoveryAction, message: 'Check the drive', warnings: ['Cleanup evidence retained'] };
    const result = view.projectBackupView(f); assert.match(result.title, title); assert.equal(result.snapshotCount, 1); assert.match(result.message, /Check the drive/);
    assert.equal(result.repositories[0].locations[0].locationId, 'latest');
  }
  const f = fixture(); f.catalog.state = 'recovery-required'; f.catalog.repositories[0].state = 'recovery-required'; f.catalog.repositories[0].capabilities.browse = false;
  f.lastAttempt = { destinationId, backupFormatVersion: 2, outcome: 'committed-with-warning' };
  const result = view.projectBackupView(f); assert.match(result.title, /saved.*attention/i); assert.equal(result.repositories[0].locations[0].canOpen, false);
});

// Break caught: real worker Code/Message objects vanish into object coercion.
test('structured worker warnings render readable safe Message and Code text', async () => {
  const f = fixture();
  f.lastAttempt = { destinationId, backupFormatVersion: 2, outcome: 'committed-with-warning', warnings: [
    { Code: 'StagingCleanupFailed', Message: 'Staging cleanup needs review <sample>.' },
    { Code: 'JournalFinalizationFailed' }, 'String warning remains visible',
    { Message: { nested: 'not display text' }, Code: 42 }, null
  ] };
  const result = view.projectBackupView(f);
  assert.match(result.message, /Staging cleanup needs review <sample>\./);
  assert.match(result.message, /JournalFinalizationFailed/);
  assert.match(result.message, /String warning remains visible/);
  assert.doesNotMatch(result.message, /\[object Object\]|undefined|null|42/);
  const h = renderer(f); await settle();
  assert.ok(h.node('protection-message').textContent.includes('Staging cleanup needs review <sample>.'));
  assert.doesNotMatch(h.node('protection-message').textContent, /\[object Object\]/);
});
test('disconnected last-known history and other PCs are read-only, estimates and unsupported tools are explicit', () => {
  const f = fixture(); f.catalog.connection = 'disconnected'; f.catalog.lastKnown = true;
  let result = view.projectBackupView(f); assert.match(result.message, /last.known|disconnected/i); assert.equal(result.canManualBackup, false); assert.equal(result.repositories[0].locations[0].canOpen, false);
  f.catalog.connection = 'connected'; f.catalog.lastKnown = false; f.catalog.repositories[0].ownedByCurrentComputer = false;
  result = view.projectBackupView(f); assert.equal(result.repositories[0].readOnly, true); assert.equal(result.repositories[0].locations[0].canOpen, true);
  assert.match(result.storageEstimate, /not calculated/i);
  for (const key of ['manualVerify', 'automaticRetention', 'legacyRestore']) assert.equal(result.capabilities[key], false);
  assert.match(result.limitations, /verify/i); assert.match(result.limitations, /assisted restore/i); assert.match(result.limitations, /automatic retention/i);
});
test('Public sources refuse enrollment without changing jobs; foreign catalog and attempt cannot import success', () => {
  const f = fixture(); f.config.destination.backupFormatVersion = 1; f.config.jobs = [{ enabled: true, includePublicFolder: 'Documents', path: 'C:\\sample' }];
  const before = JSON.stringify(f.config.jobs); let result = view.projectBackupView(f);
  assert.equal(result.canEnroll, false); assert.match(result.enrollmentIssue, /Public/); assert.equal(JSON.stringify(f.config.jobs), before);
  f.config.destination.backupFormatVersion = 2; f.catalog.destinationId = 'other'; f.lastAttempt = { destinationId: 'other', backupFormatVersion: 2, outcome: 'committed', copyBytes: 0 };
  result = view.projectBackupView(f); assert.equal(result.snapshotCount, 0); assert.notEqual(result.title, 'Your backup is up to date'); assert.equal(result.repositories.length, 0);
});

test('Save changes follows edits, undo, failed saves and successful saves, not automatic review fields', async () => {
  const f = fixture();
  f.config.jobs = [{id:'one',name:'Test',type:'folder',path:'C:\\Test',enabled:true}];
  const h = renderer(f); await settle();
  const save = h.node('save-config'), drawer = h.node('settings-drawer');
  const phone = h.node('support-phone'), original = phone.value;
  assert.equal(save.disabled, true);
  h.node('automatic-time').value = '09:20';
  drawer.listeners.change();
  assert.equal(save.disabled, true);
  phone.value = '555-0100';
  drawer.listeners.input();
  assert.equal(save.disabled, false);
  phone.value = original;
  drawer.listeners.input();
  assert.equal(save.disabled, true);
  h.run("state.config.jobs[0].enabled = false; renderJobs()");
  assert.equal(save.disabled, false);
  h.run("state.config.jobs[0].enabled = true; renderJobs()");
  assert.equal(save.disabled, true);
  phone.value = '555-0100';
  drawer.listeners.change();
  const originalSave = h.api.saveConfig;
  h.api.saveConfig = async () => { throw new Error('Write failed'); };
  await assert.rejects(h.run('saveConfig(false)'), /Write failed/);
  assert.equal(save.disabled, false);
  h.api.saveConfig = originalSave;
  await save.click();
  assert.equal(save.disabled, true);
  phone.value = original;
  drawer.listeners.input();
  assert.equal(save.disabled, false);
});

test('automatic settings require review, cancel does not enable, and off is separate',async()=>{
  const f=fixture();
  f.health={enabled:false,issues:['manual'],level:'info',title:'Manual backups',action:'Run backup.'};
  const h=renderer(f);
  h.api.reviewAutomatic=async()=>({reviewId:'token',drive:'USB X:',sources:['Documents']});
  const calls=[];
  h.api.enableAutomatic=async request=>{
    calls.push(request);
    return {...f.health,enabled:true,schedule:request.schedule,reminders:true,issues:[]};
  };
  h.api.disableAutomatic=async()=>{calls.push('off');return f.health;};
  await settle();
  assert.match(h.node('automatic-status').textContent,/manual/i);
  h.node('automatic-frequency').value='weekly';
  h.node('automatic-day').value='Tuesday';
  h.node('automatic-time').value='19:30';
  h.node('automatic-reminders').checked=true;
  await h.node('automatic-review').click();
  const copy=h.node('result-modal-list').children.map(item=>item.textContent).join(' ');
  const assertEmphasis = (action, cancel) => {
    assert.equal(h.node('result-modal-secondary').className, action);
    assert.equal(h.node('result-modal-close').className, cancel);
  };
  assertEmphasis('primary', 'secondary');
  for(const part of ['USB X:', 'Documents','Tuesday','19:30','local']) assert.ok(copy.includes(part),copy);
  await h.node('result-modal-close').click();
  assert.equal(calls.length,0);
  h.run("showResultModal({title:'Warning', message:'Try again', secondaryAction:{label:'Retry', onClick:async()=>{}}})");
  assertEmphasis('secondary', 'primary');
  await h.node('result-modal-close').click();
  await h.node('automatic-review').click();
  await h.node('result-modal-secondary').click(); await settle();
  assert.equal(calls[0].reviewId,'token');
  assert.equal(calls[0].schedule.reminders,true);
  assert.equal(h.node('automatic-off').hidden,false);
  await h.node('automatic-review').click();
  assertEmphasis('secondary', 'primary');
  await h.node('result-modal-close').click();
  assert.equal(calls.length,1);
  await h.node('automatic-off').click();
  assert.equal(calls[1],'off');
});

test('stale history never displaces critical setup guidance, verified date or latest failure',async()=>{
  const f=fixture();
  f.catalog.lastKnown=true;
  f.health={enabled:true,issues:['setup','late'],level:'critical',title:'Automatic backups need attention',
    action:'Review Settings.',lastSuccessAt:'2025-02-01T00:00:00Z',schedule:{frequency:'daily',time:'10:00'}};
  f.lastAttempt={destinationId,backupFormatVersion:2,outcome:'failed',attemptedAt:'2026-01-01T00:00:00Z'};
  const h=renderer(f); await settle();
  assert.match(h.node('automatic-status').textContent,/repair/i);
  assert.equal(h.node('backup-status-card').dataset.level,'critical');
  assert.match(h.node('last-backup').textContent,/2025/);
  assert.match(h.node('latest-attempt').textContent,/failed/i);
  assert.doesNotMatch(h.node('settings-schedule-summary').textContent,/manual|protected/i);
});

test('legacy warnings never present an incomplete attempt as the last success',async()=>{
  const f=fixture();
  f.config.destination.backupFormatVersion=f.catalog.backupFormatVersion=1;
  f.status.lastBackupAt='2026-01-10T12:00:00Z';
  f.status.lastBackupResult='warning';
  f.health={title:'Backup incomplete',action:'Review files.',level:'warning',lastSuccessAt:null,issues:['partial']};
  const h=renderer(f); await settle();
  assert.doesNotMatch(h.node('last-backup').textContent,/2026/);
  assert.match(h.node('latest-attempt').textContent,/warning/);
});

test('failed checker removal shows a specific retry while backups stay off',async()=>{
  const f=fixture();
  f.health={enabled:true,issues:[],schedule:{frequency:'daily',time:'12:00'},level:'info',title:'Ready',action:'Keep connected'};
  const h=renderer(f);
  const manual={enabled:false,issues:['manual'],level:'info',title:'Manual',action:'Run backup'};
  h.api.getHealth=async()=>({...manual,cleanupNeeded:true,action:'Retry checker removal in Settings.'});
  h.api.disableAutomatic=async()=>{throw Error('SECRET')};
  await settle();
  await h.node('automatic-off').click();
  assert.match(h.node('result-modal-message').textContent,/retry.*removal/i);
  assert.match(h.node('automatic-status').textContent,/off/i);
  assert.equal(h.node('automatic-off').hidden,false);
  assert.match(h.node('automatic-off').textContent,/retry/i);
  h.api.disableAutomatic=async()=>manual;
  await h.node('automatic-off').click();
  assert.equal(h.node('automatic-off').hidden,true);
});

class Element {
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() { this.focused = true; }
  constructor(id = '') { this.id = id; this.children = []; this.listeners = {}; this.hidden = false; this.value = ''; this.textContent = ''; this.checked = false; this.disabled = false; this.style = {}; this.dataset = {}; this.nodes = new Map(); this.classList = { add() {}, remove() {}, toggle() {} }; this.content = this; }
  set innerHTML(value) { this.children = []; this.value = ''; }
  get innerHTML() { return ''; }
  appendChild(child) { this.children.push(child); if (child.selected || (this.children.length === 1 && child.value)) this.value = child.value; return child; }
  replaceChildren(...children) { this.children = children; }
  querySelector(selector) { if (!this.nodes.has(selector)) this.nodes.set(selector, new Element()); return this.nodes.get(selector); }
  querySelectorAll() { return []; }
  closest() { return new Element(); }
  cloneNode() { return new Element(); }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  removeAttribute() {}
  setAttribute() {}
  async click() { if (!this.disabled) { await this.listeners.click?.({ target: this }); await this.onclick?.(); } }
}
test('overdueSupport distinguishes blockers and uses original incident dates',()=>{
  const dueAt='2026-12-28T15:18:16.797Z',lastVerifiedAt='2026-12-27T16:18:16.797Z';
  for (const [reason,action] of Object.entries({'wrong-drive':/drive you chose/i,setup:/Settings/,
    integrity:/verification/i,interrupted:/unfinished/i,'low-space':/space/i,access:/permission/i,
    failed:/failed/i,partial:/incomplete/i,never:/manual backup/i,missed:/run a backup/i})){
    const warning=view.overdueSupport({enabled:true,dueOffset:-420,dueAt:lastVerifiedAt,
      overdueIncident:{reason,dueAt,lastVerifiedAt}}, {[Date.parse(dueAt)]:-360});
    assert.match(warning.message,action);
    assert.doesNotMatch(warning.message,/try again automatically/);
    assert.match(warning.detail,/9:18:16 AM.*Last verified.*UTC/);
  }
});

test('persistent dashboard support works without a toast, even after reconnect, until reset or verification',async()=>{
  const f=fixture();
  f.health={enabled:true,issues:['offline'],level:'warning',title:'Disconnected',action:'Connect.',
    schedule:{frequency:'daily',time:'18:37'},overdueIncident:{reason:'offline',lastVerifiedAt:null}};
  const h=renderer(f); await settle();
  assert.equal(h.node('overdue-warning').hidden,false);
  assert.equal(h.node('overdue-message').textContent,'Your backup is overdue. Reconnect your backup drive and leave this PC on and signed in. DataSafe will try again automatically.');
  assert.match(h.node('overdue-detail').textContent,/no verified backup/i);
  for (const [issue,action] of Object.entries({setup:/Settings/,access:/permission/,interrupted:/unfinished/})) {
    h.run(`state.health.issues=['offline','${issue}','never','late']; renderStatus()`);
    const message=h.node('overdue-message').textContent;
    assert.match(message,/Reconnect your backup drive/);
    assert.match(message,action);
    assert.doesNotMatch(message,/try again automatically/);
  }
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
  assert.match(html,/id="overdue-help"[^>]*>Contact One Bite Technology<\/button>/);
  assert.match(html,/id="automatic-reminders"[^<]*<span>[^<]*30 minutes[^<]*off/i);
  await h.node('overdue-help').click();
  assert.equal(h.node('support-dialog').open,true);
  assert.deepEqual(h.calls,[]);
  await h.node('support-dialog').listeners.cancel({preventDefault(){}});
  h.run("state.health.issues=['wrong-drive']; renderStatus()");
  assert.match(h.node('overdue-message').textContent,/connect the drive you chose/i);
  h.run("state.health.issues=['late','access']; renderStatus()");
  assert.match(h.node('overdue-message').textContent,/permission/i);
  for (const issues of [['late'], []]) {
    h.run(`state.health.issues=${JSON.stringify(issues)}; renderStatus()`);
    assert.equal(h.node('overdue-warning').hidden,false);
    assert.match(h.node('overdue-message').textContent,/overdue.*verification is pending/i);
    assert.doesNotMatch(h.node('overdue-message').textContent,/reconnect|try again automatically/i);
  }
  await h.node('overdue-help').click();
  assert.equal(h.node('support-dialog').open,true);
  h.run('state.health.enabled=false; renderStatus()');
  assert.equal(h.node('overdue-warning').hidden,true);
  h.run('state.health.enabled=true; state.health.overdueIncident=null; renderStatus()');
  assert.equal(h.node('overdue-warning').hidden,true);
});

test('dashboard, result, tray and report show a cancellable preview without replacing warning actions',async()=>{
  const h=renderer(); await settle();
  h.run("showResultModal({title:'Warning', message:'Try again',secondaryAction:{label:'Retry', action:async()=>{}}})");
  const events=[];
  h.api.prepareSupport=async()=>({id:'preview',contacts:{name:'Shop',phone:'123',email:'care@example.ca',contactUrl:'https://example.ca/'},subject:'Request',body:'Safe details'});
  h.api.cancelSupport=id=>events.push(['cancel',id]);
  h.api.openDraft=async id=>{events.push(['draft',id]);return false;};
  for (const entry of ['health-help','result-help','automatic-help','report-issue','tray']) {
    if (entry==='tray') await h.subscriptions.support();
    else await h.node(entry).click();
    assert.equal(h.node('support-dialog').open,true);
    assert.equal(h.node('support-cancel').focused,true);
    assert.match(h.node('support-preview').value,/care@example.ca[\s\S]*Request[\s\S]*Safe details/);
    await h.node('support-dialog').listeners.cancel({preventDefault(){}});
    assert.equal(h.node('support-dialog').open,false);
  }
  assert.deepEqual(events,Array(5).fill(['cancel','preview']));
  assert.equal(h.node('result-modal-secondary').textContent,'Retry');
  await h.node('health-help').click();
  await h.node('support-draft').click();
  assert.deepEqual(events.at(-1),['draft','preview']);
  assert.match(h.node('support-feedback').textContent,/copy/i);
  assert.equal(h.node('support-dialog').open,true);
});
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
test('Change confirms a new root without changing job or backup label',async()=>{
  const f=fixture();
  f.config.jobs=[{id:'docs',name:'Docs',enabled:true,path:'C:\\old',type:'folder',relativeDestination:['Docs']}];
  const h=renderer(f); await settle();
  h.api.pickPath=async()=>({type:'folder',path:'C:\\renamed'});
  const card=h.node('jobs-list').children[0].querySelector('.job-card');
  h.api.inspectPath=async()=>({type:null});
  await card.querySelector("[data-action='browse']").click();
  assert.equal(h.node('result-modal-secondary').hidden,true);
  assert.equal(h.run('state.config.jobs[0].path'),'C:\\old');
  await h.node('result-modal-close').click();
  h.api.inspectPath=async()=>({type:'folder'});
  await card.querySelector("[data-action='browse']").click();
  assert.match(h.node('result-modal-message').textContent,/renamed.*keep.*Docs/is);
  assert.equal(h.run('state.config.jobs[0].path'),'C:\\old');
  await h.node('result-modal-secondary').click();
  assert.equal(h.run('state.config.jobs[0].path'),'C:\\renamed');
  assert.equal(h.run('state.config.jobs[0].id'),'docs');
  assert.equal(h.run('state.config.jobs[0].relativeDestination.join("/")'),'Docs');
});
function renderer(payload = fixture(), desktop = true) {
  const nodes = new Map(), calls = [], subscriptions = {};
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  const node = id => { if (!ids.has(id)) return null; if (!nodes.has(id)) nodes.set(id, new Element(id)); return nodes.get(id); };
  const api = { getState: async () => JSON.parse(JSON.stringify(payload)), saveConfig: async config => ({ ...payload, config }), analyzeStorage: async () => ({ storage: { requiredBytes: 123456 } }), refreshBackups: async () => JSON.parse(JSON.stringify(payload)),
    enrollIncrementalTest: async request => { calls.push(['enroll', request]); return payload; }, openBackupLocation: async request => { calls.push(['open', request]); return { opened: true }; },
    runBackup: async () => { calls.push(['backup']); return payload; }, planRestore: async request => { calls.push(['plan', request]); return { plan: { sourceFiles: 1 } }; }, restoreSnapshot: async request => { calls.push(['restore', request]); return {}; },
    onSupport:fn=>{subscriptions.support=fn;},
    onBackupProgress: fn => { subscriptions.progress = fn; }, onStatusChanged: fn => { subscriptions.status = fn; } };
  const context = vm.createContext({ window: desktop ? { onebiteDesktop: api } : {}, document: { getElementById: node, createElement: () => new Element(), body: new Element(), addEventListener() {}, querySelectorAll: () => [] }, console, Intl, Date, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {}, fetch: async () => ({ ok: true, json: async () => payload }) });
  // Execute the actual page's script order, not a test-only order which could
  // hide a missing packaged asset or a load-before-definition failure.
  const bundled = require('../electron-builder.config').files;
  for (const match of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)) {
    assert.ok(bundled.includes(match[1]), `Page script ${match[1]} is not packaged`);
    vm.runInContext(fs.readFileSync(path.join(root, match[1]), 'utf8'), context, { filename: match[1] });
  }
  return { context, node, calls, subscriptions, api, payload, run: source => vm.runInContext(source, context) };
}
test('drive notices require a blocker and independent evidence for each merge',()=>{
  assert.equal(typeof view.projectDriveNotice,'function');
  const result=view.projectDriveNotice({driveBlocked:true, overdue:true, relatedFailure:false});
  assert.deepEqual(result, {combineOverdue:true, combineFailure:false});
  assert.deepEqual(view.projectDriveNotice({driveBlocked:false, overdue:true, relatedFailure:true}),
    {combineOverdue:false, combineFailure:false});
  assert.deepEqual(view.projectDriveNotice({driveBlocked:true, overdue:false, relatedFailure:true}),
    {combineOverdue:false, combineFailure:true});
});

for (const issue of ['offline','wrong-drive']) test(issue+' groups dates and drive actions without losing distinct failures',async()=>{
  const f=fixture();
  f.catalog.connection=issue==='offline'?'disconnected':'connected';
  f.catalog.volumeMatch=false;
  f.status.rememberedBackups=[{id:destinationId,computerId:'SECRET-PC'}];
  const dueAt='2026-12-02T12:00:00Z', lastVerifiedAt='2026-11-30T12:00:00Z';
  f.health={enabled:true,level:'warning',issues:[issue,'access','low-space','late'],
    title:'Check drive',action:'Connect drive.',dueAt,lastSuccessAt:lastVerifiedAt,schedule:{frequency:'daily',time:'12:00'},
    overdueIncident:{reason:issue,dueAt,lastVerifiedAt}};
  const {node,api,run}=renderer(f);
  api.previewReplacement=async()=>({});
  await settle();
  assert.equal(node('overdue-warning').hidden,true);
  assert.equal(node('health-help').hidden,true);
  assert.equal(node('replacement-guide').hidden,false);
  assert.equal(node('replacement-help').hidden,false);
  const copy=()=>node('protection-message').textContent+' '+node('replacement-message').textContent;
  assert.match(copy(),/overdue.*Dec 2.*Nov 30/i);
  assert.match(copy(),/permission/i);
  assert.match(copy(),/space/i);
  assert.match(copy(),/Sample USB/);
  assert.doesNotMatch(copy(),/SECRET-PC|automatically|beta-destination/);
  assert.equal(node('run-backup').disabled,true);
  run("state.activeOperation={operationId:'run',destinationId:state.catalog.destinationId,backupFormatVersion:2,phase:'checking',startedAt:new Date().toISOString()}; state.health.action='Keep your backup drive connected.'; renderStatus()");
  assert.match(copy(),/Keep your backup drive connected/);
  assert.match(copy(),/permission/i);
  assert.match(copy(),/space/i);
  assert.equal(copy().match(/overdue/gi).length,1);
  for (const id of ['replacement-reconnect','replacement-setup','run-backup']) assert.equal(node(id).disabled,true);
  run("state.activeOperation=null");
  run("state.health.issues=['access','offline','late']; state.health.action='Review folder permission.'; renderStatus()");
  assert.match(copy(),/Review folder permission/);
  assert.equal(copy().match(/permission/gi).length,1);
  assert.equal(copy().match(/overdue/gi).length,1);
  run("state.actionInFlight=true; state.health.overdueIncident={reason:'offline'}; state.health.dueAt=null; state.health.lastSuccessAt=null; renderStatus()");
  for (const id of ['replacement-reconnect','replacement-setup','run-backup']) assert.equal(node(id).disabled,true);
  assert.doesNotMatch(copy(),/Invalid Date|undefined|Dec 2|Nov 30/);
  run("state.actionInFlight=false; state.catalog.connection='connected'; state.catalog.volumeMatch=true; state.health.issues=['access','late']; state.health.action='Check permission.'; renderStatus()");
  assert.equal(node('overdue-warning').hidden,false);
  assert.equal(node('replacement-guide').hidden,true);
  assert.equal(node('health-help').hidden,false);
  assert.match(node('protection-message').textContent,/permission/i);
});

function replacementJourney(ready=false) {
  const f=fixture();
  f.catalog.volumeMatch=ready;
  if(ready) f.health={enabled:true,level:'warning',issues:['setup'],replacement:{ready:true,canReuse:true,pending:true}};
  const h=renderer(f);
  h.api.previewReplacement=async letter=>({drive:letter+': USB',folder:'Y:/Latest Backup',sources:['Sample'],
    freeBytes:8e9,capacityBytes:10e9,requiredBytes:6e9,disposition:'new',reviewId:'token'});
  h.api.confirmReplacement=async request=>{h.calls.push(['confirm',request]);return f;};
  h.api.reviewReplacementSchedule=async()=>({drive:'X: Sample USB',sources:['C:/Docs'],reviewId:'schedule',
    schedule:{frequency:'weekly',dayOfWeek:'Friday',time:'10:52',reminders:false}});
  h.api.resolveReplacement=async request=>{h.calls.push(['resolve',request]);return {enabled:false,issues:[]};};
  return {...h,r:id=>h.node('replacement-'+id)};
}
test('replacementJourney: mismatch, confirmation, cancel, source edit, stale response and help',async()=>{
  const {r,node,calls,api,run}=replacementJourney(); await settle();
  assert.equal(node('run-backup').disabled,true);
  assert.equal(r('guide')?.hidden,false);
  await r('setup').click();
  r('letter').value='Y';
  await r('preview').click();
  assert.match(r('details').textContent,/Latest Backup.*Sample/s);
  assert.equal(r('confirm').disabled,true);
  await r('cancel').click();
  assert.deepEqual(calls,[]);
  await r('setup').click();
  r('letter').value='Y';
  await r('preview').click();
  for(const key of ['destination','limitations']){
    r(key).checked=true;
    r(key).listeners.change();
  }
  assert.equal(r('confirm').disabled,false);
  run('state.config.jobs.push({id:"edited"})');
  await r('confirm').click();
  assert.deepEqual(calls,[]);
  run('state.config.jobs.pop()');
  let release;
  api.previewReplacement=()=>new Promise(done=>{release=done;});
  const pending=r('preview').click(); await settle();
  await r('cancel').click();
  release({disposition:'new',reviewId:'late',sources:[]});
  await pending;
  assert.equal(r('dialog').open,false);
  await r('help').click();
  assert.equal(node('support-dialog').open,true);
});
test('replacementJourney: known drive return, recovery and blocked previews cannot enroll',async()=>{
  const {r,calls,api}=replacementJourney(); await settle();
  assert.equal(r('setup')?.hidden,false);
  await r('setup').click();
  r('letter').value='Y';
  for(const disposition of ['blocked','recover','known']){
    api.previewReplacement=async()=>({drive:'Y: Sample USB',folder:'Y:/Latest Backup',sources:['Docs'],disposition,knownId:destinationId});
    await r('preview').click();
    assert.equal(r('confirm').hidden,true);
    assert.equal(r('recover').hidden,disposition!=='recover');
    assert.equal(r('known').hidden,disposition!=='known');
  }
  api.selectKnownReplacement=async request=>{calls.push(['known',request.letter,request.knownId]);throw Error('PRIVATE');};
  await r('known').click();
  assert.deepEqual(calls,[['known','Y',destinationId]]);
  assert.doesNotMatch(r('details').textContent,/PRIVATE/);
});
test('replacementJourney: returning to a known drive focuses the status card when guidance closes',async()=>{
  const {r,api,payload,node}=replacementJourney();
  await settle();
  await r('setup').click();
  r('letter').value='Y';
  api.previewReplacement=async()=>({drive:'Y: Sample USB',folder:'Y:/Latest Backup',sources:['Docs'],disposition:'known',knownId:destinationId});
  await r('preview').click();
  api.selectKnownReplacement=async()=>{
    payload.catalog.volumeMatch=true;
    payload.config.destination.driveLetter='Y';
    return payload;
  };
  await r('known').click();
  assert.equal(r('guide').hidden,true);
  assert.equal(node('backup-status-card').focused,true);
});

test('replacementJourney: confirmed drive waits for first manual run; failure offers retry and switch back',async()=>{
  const {r,calls,payload}=replacementJourney(); await settle();
  assert.equal(r('setup')?.hidden,false);
  await r('setup').click();
  r('letter').value='Y'; await r('preview').click();
  payload.catalog.volumeMatch=true;
  payload.health={enabled:false,issues:[],replacement:{pending:true,ready:false,previousId:'old'}};
  payload.lastAttempt={destinationId,backupFormatVersion:2,outcome:'failed'};
  for(const key of ['destination','limitations']){r(key).checked=true;r(key).listeners.change();}
  await r('confirm').click();
  assert.deepEqual(calls.map(c=>c[0]),['confirm']);
  assert.match(r('manual').textContent,/retry/i);
  assert.equal(r('switch').hidden,false);
});
test('pending without reuse can be abandoned explicitly from Settings',async()=>{
  const f=fixture();
  f.health={enabled:false,level:'warning',issues:['manual'],replacement:{pending:true,ready:false,canReuse:false}};
  const h=renderer(f);
  let removals=0;
  h.api.disableAutomatic=async()=>{removals++;return {enabled:false,level:'info',issues:['manual']};};
  await settle();
  assert.equal(h.node('automatic-off').hidden,false);
  assert.match(h.node('automatic-status').textContent,/discard|abandon/i);
  assert.equal(removals,0);
  await h.node('automatic-off').click();
  assert.equal(removals,1);
  assert.equal(h.node('automatic-off').hidden,true);
});

test('replacementJourney: switch back accepts only the previous remembered set',async()=>{
  const {payload,r,run}=replacementJourney();
  payload.catalog.volumeMatch=true;
  payload.health={enabled:false,issues:[],replacement:{pending:true,ready:false,previousId:'old'}};
  payload.config.knownDestinations.push({...payload.config.destination,id:'old'});
  await settle();
  await run('load()');
  await r('switch').click();
  assert.equal(r('letter').value,'X');
  await r('preview').click();
  assert.equal(r('confirm').hidden,true);
  assert.equal(r('known').hidden,true);
  assert.match(r('details').textContent,/previous/i);
});

test('replacementJourney: failed schedule review has a retry and never leaks worker details',async()=>{
  const {r,api,calls}=replacementJourney(true); await settle();
  const success=api.reviewReplacementSchedule;
  api.reviewReplacementSchedule=async()=>{throw Error('PRIVATE');};
  await r('schedule').click();
  assert.doesNotMatch(r('details').textContent,/PRIVATE/);
  assert.equal(r('retry')?.hidden,false);
  api.reviewReplacementSchedule=success;
  await r('retry').click();
  assert.equal(r('reuse').hidden,false);
  assert.deepEqual(calls,[]);
});

test('replacementJourney: config persisted before a catalog failure is reconciled without another confirmation',async()=>{
  const {r,run,api,payload,calls}=replacementJourney(); await settle();
  await r('setup').click();
  r('letter').value='Y'; await r('preview').click();
  for(const key of ['destination','limitations']){r(key).checked=true;r(key).listeners.change();}
  api.confirmReplacement=async()=>{
    payload.config.destination={...payload.config.destination,id:'persisted',driveLetter:'Y',volumeUniqueId:'volume-B'};
    payload.config.knownDestinations.push(payload.config.destination);
    payload.catalog.destinationId='persisted';
    payload.catalog.volumeMatch=true;
    payload.health={enabled:false,issues:[],replacement:{pending:true,ready:false,previousId:destinationId}};
    throw Error('PRIVATE');
  };
  await r('confirm').click();
  assert.equal(run('state.config.destination.id'),'persisted');
  assert.equal(r('dialog').open,false);
  assert.equal(r('manual').disabled,false);
  assert.equal(r('switch').hidden,false);
  assert.deepEqual(calls,[]);
});

for(const phase of ['review','edit']) test('replacementJourney: stale schedule at '+phase+' allows immediate retry',async()=>{
  const {r,run,api,calls}=replacementJourney(true); await settle();
  const success=api.reviewReplacementSchedule;
  if(phase==='review') api.reviewReplacementSchedule=async()=>{
    await run('refreshBackupCatalog()');
    return success();
  };
  await r('schedule').click();
  if(phase==='edit'){
    await run('refreshBackupCatalog()');
    await r('edit').click();
  }
  assert.equal(r('reuse').hidden,true);
  assert.equal(r('retry').hidden,false);
  api.reviewReplacementSchedule=success;
  await r('retry').click();
  assert.equal(r('reuse').hidden,false);
  assert.deepEqual(calls,[]);
});

test('replacementJourney: a late selection response cannot replace a newer selection',async()=>{
  const {r,run,api,payload}=replacementJourney(); await settle();
  await r('setup').click();
  r('letter').value='Y'; await r('preview').click();
  for(const key of ['destination','limitations']){r(key).checked=true;r(key).listeners.change();}
  let release;
  api.confirmReplacement=()=>new Promise(done=>{release=done;});
  const pending=r('confirm').click(); await settle();
  run("state.config.destination.id='different'; clearBackupSelection()");
  release(payload); await pending;
  assert.equal(run('state.config.destination.id'),'different');
});

for(const choice of ['reuse','edit','off']) test('replacementJourney: pilot dismissal, reopen and explicit '+choice,async()=>{
  const {r,calls,node}=replacementJourney(true); await settle();
  assert.equal(r('schedule')?.hidden,false);
  await r('schedule').click();
  for(const detail of [/Friday/,/10:52 AM/,/off/i,/Sample USB/,/Docs/]) assert.match(r('details').textContent,detail);
  await r('cancel').click();
  assert.equal(r('schedule').hidden,false);
  await r('schedule').click();
  assert.deepEqual(calls,[]);
  await r(choice).click();
  if(choice==='edit'){
    assert.deepEqual(calls,[]);
    assert.equal(node('automatic-time').value,'10:52');
    assert.equal(node('automatic-reminders').checked,false);
    node('automatic-time').value='15:27';
    await node('automatic-review').click();
    assert.equal(calls[0][1].schedule.time,'15:27');
  }
  assert.equal(calls.length,1);
  assert.equal(calls[0][1].choice,choice);
  assert.equal(calls[0][1].reviewId,'schedule');
});

test('actual preload maps enrollment, refresh, opaque browse and unsubscribes progress/status', async () => {
  let api; const calls = [], listeners = new Map();
  const ipcRenderer = { invoke: async (...args) => { calls.push(args); return 'ok'; }, on: (channel, fn) => listeners.set(channel, fn), removeListener: (channel, fn) => { assert.equal(listeners.get(channel), fn); listeners.delete(channel); } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), { require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } }, ipcRenderer }) });
  const request = { destinationId, computerId: 'pc', locationId: 'latest' };
  assert.equal(await api.enrollIncrementalTest({ confirmedManualTesting: true }), 'ok'); await api.refreshBackups(); await api.openBackupLocation(request);
  assert.equal(calls[0][0], 'beta:enroll-incremental'); assert.equal(calls[1][0], 'backups:refresh'); assert.equal(calls[2][0], 'backups:open-location'); assert.equal(calls[2][1], request);
  for (const [method, channel] of [['onBackupProgress', 'backup:progress'], ['onStatusChanged', 'status:changed']]) { let received; const off = api[method](p => { received = p; }); listeners.get(channel)({}, request); assert.equal(received, request); off(); assert.equal(listeners.has(channel), false); }
});
test('renderer refuses v2 restore even with forged selectors; legacy still previews and restores', async () => {
  const h = renderer(); await settle(); h.node('restore-snapshot-select').value = '2026-10-18_10-00-00'; h.node('restore-job-select').value = 'job'; h.node('restore-mode-select').value = 'original';
  await h.run('runRestore()'); await h.run('performRestore()'); assert.equal(h.calls.some(c => ['plan', 'restore'].includes(c[0])), false);
  h.payload.config.destination.backupFormatVersion = 1; h.payload.catalog = null; h.payload.config.jobs = [{ id: 'job', name: 'Sample', path: 'C:\\sample' }];
  h.payload.status.recentSnapshots = ['2026-10-18_10-00-00']; h.payload.status.snapshotCatalog = [{ name: '2026-10-18_10-00-00', jobs: [{ id: 'job', name: 'Sample', sourcePath: 'C:\\sample' }] }];
  await h.run('load()'); await h.run('runRestore()'); await h.run('performRestore()'); assert.deepEqual(h.calls.filter(c => ['plan', 'restore'].includes(c[0])).map(c => c[0]), ['plan', 'restore']);
});
test('shortTransfer shows measured bytes then one saving message per surface', async () => {
  const f = fixture(), sampledAt = new Date().toISOString();
  const op = f.activeOperation = { operationId:'run', destinationId, backupFormatVersion:2, startedAt:sampledAt,
    phase:'staging', timing:{activity:'copying', bytesDone:20000000, bytesTotal:50000000, sampledAt} };
  const h = renderer(f); await settle();
  h.run("showResultModal({title:'Backup In Progress', message:'Working'}); refreshBackupProgress()");
  const surfaces = () => [h.node('protection-message').textContent,
    ['result-modal-message','result-progress-detail','result-progress-eta'].map(id => h.node(id).textContent).join(' ')];
  for (const message of surfaces()) assert.match(message, /20 MB of 50 MB copied/);
  h.subscriptions.progress({...op, phase:'applying', timing:{activity:'applying', sampledAt, etaScope:'total', etaSeconds:120}});
  await settle();
  for (const message of surfaces()) {
    assert.equal(message.match(/Saving changes/g)?.length, 1);
    assert.match(message, /About 2 minutes remaining\. Keep your drive connected\./);
    assert.doesNotMatch(message, /copied|finishing/i);
  }
  h.run("state.activeOperation.startedAt=new Date(Date.now()-56000).toISOString(); state.activeOperation.timing=null; state.backupProgress.timing.sampledAt=new Date(Date.now()-31000).toISOString(); refreshBackupProgress()");
  for (const message of surfaces()) {
    assert.match(message,/Still saving your changes\. Keep your drive connected\./);
    assert.doesNotMatch(message,/remaining|complete|finishing|Saving changes…/i);
  }
});
test('reopened dashboard updates on the timer without replacing another dialog or masking disconnects', async () => {
  const f = fixture();
  const now = Date.now();
  f.activeOperation = { operationId: 'active', destinationId, backupFormatVersion: 2,
    startedAt: new Date(now - 120000).toISOString(), phase: 'staging',
    timing: { activity: 'copying', filesChecked: 21, sampledAt: new Date(now).toISOString(), etaSeconds: 160 } };
  const h = renderer(f);
  let tick;
  h.context.setInterval = (fn, ms) => { if (ms === 1000) tick = fn; return 1; };
  await settle();
  const message = () => h.node('protection-message').textContent;
  assert.match(message(), /Copying.*21 files checked.*Elapsed: 2m.*About 3 minutes remaining/);
  h.run("showResultModal({title:'Settings', message:'Other dialog'})");
  h.run("state.activeOperation.timing.sampledAt = new Date(Date.now() - 31000).toISOString()");
  tick();
  assert.doesNotMatch(message(), /remaining/);
  assert.equal(h.node('result-modal-message').textContent, 'Other dialog');
  h.run("showResultModal({title:'Backup In Progress', message:'Working'})");
  h.subscriptions.progress({ ...f.activeOperation, timing: { ...f.activeOperation.timing, activity: 'verifying', etaSeconds: 45 } });
  await settle();
  assert.match(message(), /Verifying.*Less than a minute remaining/);
  assert.equal(h.node('result-progress-eta').textContent, 'Less than a minute remaining');
  f.catalog.connection = 'disconnected';
  await h.run('refreshBackupCatalog()');
  tick();
  assert.doesNotMatch(message(), /remaining/);
  assert.doesNotMatch(h.node('result-progress-eta').textContent, /minute/);
});
test('newer snapshots supersede earlier events and final markers wait for confirmation', async () => {
  const f = fixture();
  const now = Date.now();
  const op = f.activeOperation = { operationId: 'active', destinationId, backupFormatVersion: 2,
    startedAt: new Date(now - 120000).toISOString(), phase: 'scanning' };
  const h = renderer(f);
  await settle();
  h.subscriptions.progress({ ...op, timing: { activity: 'scanning', filesChecked: 5, sampledAt: new Date(now - 10000).toISOString(), etaSeconds: 200 } });
  await settle();
  op.phase = 'staging';
  op.timing = { activity: 'copying', filesChecked: 20, sampledAt: new Date(now).toISOString(), etaSeconds: 45 };
  await h.run('refreshBackupCatalog()');
  assert.match(h.node('protection-message').textContent, /Copying.*Less than a minute/);
  h.subscriptions.progress({ ...op, phase: 'complete' });
  await settle();
  assert.match(h.node('protection-message').textContent, /Finishing up/);
  assert.equal(h.node('protection-state').textContent, 'Backup in progress');
});
test('renderer ignores foreign/stale progress and raw status success; old workers show activity', async () => {
  const f = fixture(); f.activeOperation = { operationId: 'op-current', destinationId, backupFormatVersion: 2, startedAt: '2026-10-19T00:00:00Z' };
  const h = renderer(f); await settle();
  h.subscriptions.progress({ operationId: 'op-old', destinationId, backupFormatVersion: 2, phase: 'complete', percent: 100 }); await settle(); assert.equal(h.run('state.backupProgress'), null);
  h.subscriptions.progress({ operationId: 'op-current', destinationId: 'other', backupFormatVersion: 2, phase: 'scanning', percent: 90 }); await settle(); assert.equal(h.run('state.backupProgress'), null);
  h.subscriptions.progress({ operationId: 'op-current', destinationId, backupFormatVersion: 2, phase: 'scanning', percent: 90 }); await settle();
  assert.equal(h.run('getBackupProgressView().indeterminate'), true); assert.match(h.run('getBackupProgressView().timing.etaText'), /calculating/i);
  assert.match(h.node('protection-message').textContent, /Checking files/);
  h.subscriptions.status({ status: { lastBackupResult: 'success', lastBackupAt: '2099-01-01', recentSnapshots: ['forged'] }, catalog: { ...f.catalog, destinationId: 'other' } }); await settle();
  assert.notEqual(h.node('last-backup').textContent, '2099-01-01'); assert.equal(h.node('snapshot-count').textContent, '1');
});
test('manual incremental start saves only edited plans before dispatch', async () => {
  const f = fixture();
  f.config.jobs = [{ id: 'sample', name: 'Sample', type: 'folder', path: 'C:\\sample', enabled: true }];
  const h = renderer(f); await settle();
  const save = h.api.saveConfig;
  h.api.saveConfig = async config => {
    h.calls.push(['save', config.jobs[0].path]);
    return save(config);
  };
  await h.run("invokeAction('/api/run-backup')");
  assert.deepEqual(h.calls, [['backup']]);
  h.run("state.config.jobs[0].path = 'C:/edited'");
  await h.run("invokeAction('/api/run-backup')");
  assert.deepEqual(h.calls.slice(1), [['save', 'C:/edited'], ['backup']]);
});

test('reverting a source after a rejected write re-saves the displayed plan before backup', async () => {
  const f = fixture();
  f.config.jobs = [{ id: 'sample', name: 'Sample', type: 'folder', path: 'C:/sample', enabled: true }];
  const h = renderer(f); await settle();
  const save = h.api.saveConfig, backup = h.api.runBackup;
  let diskSource = 'C:/sample';
  h.api.saveConfig = async config => {
    diskSource = config.jobs[0].path;
    if (diskSource === 'C:/edited') throw new Error('Post-write refresh failed');
    return save(config);
  };
  const sources = [];
  h.api.runBackup = async (...args) => {
    sources.push(diskSource);
    return backup(...args);
  };
  const button = h.node('save-config');
  h.run("state.config.jobs[0].path = 'C:/edited'; renderJobs()");
  await assert.rejects(button.click(), /Post-write refresh failed/);
  h.run("state.config.jobs[0].path = 'C:/sample'; renderJobs()");
  const retryEnabled = !button.disabled;
  await h.run("invokeAction('/api/run-backup')");
  assert.deepEqual(sources, ['C:/sample']);
  assert.equal(retryEnabled, true);
  assert.equal(button.disabled, true);
});

test('renderer stale refresh cannot import a catalog after selection changes', async () => {
  const h = renderer(); await settle(); let resolve;
  h.api.refreshBackups = () => new Promise(r => { resolve = r; });
  const pending = h.run('refreshBackupCatalog()'); await settle(); h.run("state.config.destination = { id: 'new-destination', backupFormatVersion: 2 }");
  resolve(h.payload); await pending; assert.notEqual(h.run('state.catalog?.destinationId'), destinationId);
});
// Break caught: a same-destination read started before a terminal action can
// resurrect its old operation or erase the terminal attempt after it arrives.
for (const [snapshot, force, outcome] of [['active', true, 'failed'], ['idle', false, 'failed'], ['active', false, 'committed'], ['idle', true, 'committed']]) {
  test(`older same-destination ${snapshot} refresh cannot replace a newer ${outcome} action result`, async () => {
    const f = fixture(), h = renderer(f); await settle();
    const old = JSON.parse(JSON.stringify(f));
    old.catalog.repositories[0].currentTransactionId = 'older-transaction';
    old.activeOperation = snapshot === 'active' ? { operationId: 'old-op', destinationId, backupFormatVersion: 2, startedAt: '2026-10-19T00:00:00Z' } : null;
    let resolve;
    h.api[force ? 'refreshBackups' : 'getState'] = () => new Promise(r => { resolve = r; });
    const pending = h.run(`refreshBackupCatalog({ force: ${force} })`); await settle();
    const terminal = { ...f, lastAttempt: { operationId: 'new-op', destinationId, backupFormatVersion: 2, outcome, transactionId: 'tx-A', message: 'Latest run result' }, activeOperation: null };
    h.api.runBackup = async () => terminal;
    await h.run("invokeAction('/api/run-backup', { skipSave: true })");
    const expectedTitle = outcome === 'failed' ? 'Backup needs attention' : 'Your backup is up to date';
    assert.equal(h.node('protection-state').textContent, expectedTitle);
    resolve(old); await pending;
    assert.equal(h.node('protection-state').textContent, expectedTitle);
    assert.equal(h.node('run-backup').disabled, false);
    assert.equal(h.run('state.activeOperation'), null);
    assert.equal(h.run('state.lastAttempt.operationId'), 'new-op');
    assert.equal(h.run('state.catalog.repositories[0].currentTransactionId'), 'tx-A');
  });
}
test('a current same-destination refresh and matching progress still apply after a terminal result', async () => {
  const f = fixture(), h = renderer(f); await settle();
  h.api.runBackup = async () => ({ ...f, lastAttempt: { destinationId, backupFormatVersion: 2, outcome: 'failed', message: 'Earlier run failed' } });
  await h.run("invokeAction('/api/run-backup', { skipSave: true })");
  const current = { ...f, activeOperation: { operationId: 'next-op', destinationId, backupFormatVersion: 2, startedAt: '2026-10-19T00:00:00Z' } };
  h.api.refreshBackups = async () => current; await h.run('refreshBackupCatalog()');
  assert.equal(h.node('protection-state').textContent, 'Backup in progress');
  assert.equal(h.node('run-backup').disabled, true);
  h.subscriptions.progress({ operationId: 'next-op', destinationId, backupFormatVersion: 2, phase: 'scanning', percent: 90 }); await settle();
  assert.equal(h.run('state.backupProgress.operationId'), 'next-op');
  assert.equal(h.run('state.backupProgress.phase'), 'scanning');
  assert.equal(h.run('getBackupProgressView().indeterminate'), true);
});
test('dashboard shows a checked date and original version, not stale success after drive replacement',async()=>{
  const f = fixture();
  const verifiedAt = new Date(Date.now()-3000).toISOString();
  f.catalog.checkedAtUtc = verifiedAt;
  f.health = {issues:['manual'], level:'info', lastSuccessAt:verifiedAt, title:'Manual backups',action:'Run a manual backup.'};
  f.lastAttempt = {outcome:'verified-unchanged',destinationId,backupFormatVersion:2,verifiedAt,
    transactionId:'tx-A',currentManifestId:'manifest-A',computerId:'pc'};
  const h = renderer(f);
  await settle();
  assert.match(h.node('latest-attempt').textContent,/checked just now.*no changes found/i);
  let expire;
  h.context.setTimeout = (fn, ms) => { if (ms > 0 && ms <= 60000) expire = fn; return 1; };
  h.run('renderStatus()');
  assert.equal(typeof expire, 'function');
  h.context.Date = class extends Date { static now() { return Date.parse(verifiedAt) + 60001; } };
  expire();
  assert.doesNotMatch(h.node('latest-attempt').textContent,/just now/i);
  assert.doesNotMatch(h.node('protection-message').textContent,/just now/i);
  assert.match(h.node('last-backup').textContent,/last version saved/i);
  for (const change of ["state.config.jobs=[{id:'other',enabled:true}]", "state.config.destination.volumeUniqueId='replacement'"]) {
    assert.match(h.node('protection-message').textContent,/no changes found/i);
    assert.ok(h.node('backup-locations').children.length);
    h.run(change);
    await h.run('refreshBackupCatalog()');
    assert.doesNotMatch(h.node('health-detail-copy').textContent,/no changes found/i);
    assert.doesNotMatch(h.node('protection-message').textContent,/no changes found/i);
    assert.doesNotMatch(h.node('last-backup').textContent,/last version saved/i);
    assert.notEqual(h.node('backup-status-card').dataset.level,'info');
    assert.equal(h.node('backup-locations').children.length,0);
    h.run("state.config.jobs=[]; state.config.destination.volumeUniqueId='volume-A'");
    await h.run('refreshBackupCatalog()');
  }
  f.config.destination.volumeUniqueId = 'different';
  f.catalog.volumeMatch = false;
  const swapped = renderer(f);
  await settle();
  assert.doesNotMatch(swapped.node('latest-attempt').textContent,/no changes found/i);
});

test('dashboard shows a local creation time and never invents a completion', async () => {
  const f = fixture(), repo = f.catalog.repositories[0];
  repo.backupCreatedAt = '2026-12-18T00:30:07.6502626Z';
  const h = renderer(f); await settle();
  assert.match(h.node('last-backup').textContent, /^Backup created: .*12:30:07 AM UTC$/);
  repo.createdOffsetMinutes = -360;
  assert.match(view.projectBackupView(f).backupTimeLabel,/6:30:07 PM$/);
  repo.committedAt = '2026-12-18T00:35:00Z';
  assert.match(view.projectBackupView(f).backupTimeLabel, /^Completed: .*2026/);
  repo.committedAt = repo.backupCreatedAt = 'invalid';
  assert.doesNotMatch(view.projectBackupView(f).backupTimeLabel, /invalid/i);
});
test('dashboard uses this PC’s actual backup folder in all three locations', async () => {
  const f = fixture();
  f.catalog.repositories[0].folderName = 'Test PC (2)';
  const h = renderer(f); await settle();
  for (const id of ['destination-health-summary','destination-final-summary','beta-summary']) {
    assert.ok(h.node(id).textContent.includes('X:\\DataSafe Backups\\Test PC (2)\\Latest Backup'), id);
  }
});
test('dashboard never treats offline or mismatched media as zero backups', async () => {
  for (const connection of ['disconnected','connected']) {
    const f = fixture();
    Object.assign(f.catalog, {connection, volumeMatch:false, currentComputerId:null, repositories:[]});
    const h = renderer(f); await settle();
    assert.equal(h.node('snapshot-count').textContent, connection === 'disconnected' ? 'Drive disconnected' : 'Unavailable');
    assert.equal(h.node('run-backup').disabled, true);
  }
});
test('drive changes disable backup on removal and only re-enable for the matched volume', async () => {
  const h = renderer(); await settle();
  const fresh = fixture();
  h.api.refreshBackups = async () => structuredClone(fresh);
  const change = async () => { h.subscriptions.status({ driveChanged: true }); await settle(); };
  fresh.catalog.connection = 'disconnected';
  await change();
  assert.match(h.node('protection-state').textContent, /disconnected/i);
  assert.match(h.node('protection-message').textContent, /reconnect/i);
  assert.equal(h.node('run-backup').disabled, true);
  fresh.catalog.connection = 'connected'; fresh.catalog.volumeMatch = false;
  await change();
  assert.equal(h.node('run-backup').disabled, true);
  fresh.catalog.volumeMatch = true;
  await change();
  assert.equal(h.node('run-backup').disabled, false);
  h.api.refreshBackups = async () => { throw new Error('drive gone'); };
  await change();
  assert.equal(h.node('run-backup').disabled, true);
});
test('untagged stale status notifications do not import v2 success into a selected Legacy set', async () => {
  const f = fixture(); f.config.destination.backupFormatVersion = 1; f.catalog.backupFormatVersion = 1; f.catalog.volumeMatch = null; f.catalog.repositories = [];
  const h = renderer(f); await settle();
  h.subscriptions.status({ status: { lastBackupResult: 'success', lastBackupAt: '2099-01-01', recentSnapshots: ['old-v2-success'] } }); await settle();
  assert.equal(h.node('snapshot-count').textContent, '0'); assert.equal(h.run('state.status.lastBackupAt'), undefined);
});
test('setup and backup errors keep raw IPC diagnostics out of the dashboard and reset details', async () => {
  const f = fixture(); f.config.destination.backupFormatVersion = 1; f.catalog.backupFormatVersion = 1; f.catalog.volumeMatch = null;
  f.config.jobs = [{ id: 'sample', enabled: true, path: 'C:\\sample', type: 'folder' }];
  const h = renderer(f); await settle();
  const raw = "Error invoking remote method 'beta:enroll-incremental': Error: Automation pause is incomplete; legacy remains selected. OneBiteBackupRun: current ownership is not verified.";
  h.api.enrollIncrementalTest = async () => { throw new Error(raw); };
  h.node('beta-confirm-manual').checked = h.node('beta-confirm-limitations').checked = true;
  h.run('renderStatus()');
  await h.node('enroll-incremental').click();
  const message = h.node('result-modal-message');
  assert.match(message.textContent, /verify.*scheduled tasks/i);
  assert.doesNotMatch(message.textContent, /OneBite|remote method/);
  const details = h.node('result-modal-details');
  assert.equal(details.hidden, false); assert.equal(details.open, false);
  assert.equal(h.node('result-modal-diagnostic').textContent, raw);
  details.open = true;
  h.api.runBackup = async () => { throw new Error("Error invoking remote method 'backup:run': TypeError: Cannot read properties of null"); };
  await h.run("invokeAction('/api/run-backup', { skipSave: true })");
  assert.match(message.textContent, /try again/i);
  assert.doesNotMatch(h.node('protection-message').textContent + message.textContent, /TypeError|remote method/);
  assert.equal(details.open, false);
  assert.match(h.node('result-modal-diagnostic').textContent, /TypeError/);
  h.run("showResultModal({title:'Done', message:'OK'})");
  assert.equal(details.hidden, true); assert.equal(h.node('result-modal-diagnostic').textContent, '');
});
test('renderer enrollment requires both confirmations and compatible jobs; browse sends IDs only', async () => {
  const f = fixture(); f.config.destination.backupFormatVersion = 1; f.catalog.backupFormatVersion = 1; f.catalog.volumeMatch = null; f.config.jobs = [{ id: 'sample', enabled: true, path: 'C:\\sample', type: 'folder' }];
  const h = renderer(f); await settle(); await h.run('enrollIncrementalTest()'); assert.equal(h.calls.length, 0);
  h.node('beta-confirm-manual').checked = true; await h.run('enrollIncrementalTest()'); assert.equal(h.calls.length, 0);
  h.node('beta-confirm-limitations').checked = true; await h.run('enrollIncrementalTest()'); assert.equal(h.calls[0][0], 'enroll'); assert.equal(h.calls[0][1].destinationId, destinationId);
  f.config.destination.backupFormatVersion = 2; f.catalog.backupFormatVersion = 2; f.catalog.volumeMatch = true; await h.run('load()');
  await h.run("openBackupLocation('pc', 'latest')"); assert.deepEqual(JSON.parse(JSON.stringify(h.calls.at(-1))), ['open', { destinationId, computerId: 'pc', locationId: 'latest' }]);
  await h.run("openBackupLocation('pc', '../forged')"); assert.equal(h.calls.filter(c => c[0] === 'open').length, 1);
});
test('preview renderer offers no real v2 enrollment, backup or open action', async () => {
  const h = renderer(fixture(), false); await settle(); h.node('beta-confirm-manual').checked = true; h.node('beta-confirm-limitations').checked = true;
  await h.run('enrollIncrementalTest()'); await h.run("openBackupLocation('pc', 'latest')"); await h.run("invokeAction('/api/run-backup', { skipSave: true })");
  assert.equal(h.node('run-backup').disabled, true); assert.match(h.node('protection-message').textContent, /preview|installed/i); assert.doesNotMatch(h.node('result-modal-title').textContent, /Backup Complete/);
});
test('actual renderer result is destination-bound and a failed run never animates success', async () => {
  const f = fixture(), h = renderer(f); await settle();
  h.api.runBackup = async () => ({ ...f, status: { lastBackupResult: 'success', lastBackupAt: '2099-01-01' }, lastAttempt: { destinationId, backupFormatVersion: 2, outcome: 'failed', message: 'Source unavailable' } });
  await h.run("invokeAction('/api/run-backup', { skipSave: true })");
  assert.match(h.node('result-modal-title').textContent, /needs attention/i); assert.equal(h.node('result-progress-shell').hidden, true); assert.equal(h.node('snapshot-count').textContent, '1');
  let resolve; h.api.runBackup = () => new Promise(r => { resolve = r; }); const pending = h.run("invokeAction('/api/run-backup', { skipSave: true })"); await settle();
  h.run("state.config.destination = { id: 'switched', backupFormatVersion: 2 }; clearBackupSelection(); renderStatus()");
  resolve({ ...f, lastAttempt: { destinationId, backupFormatVersion: 2, outcome: 'committed', copyBytes: 0 } }); await pending;
  assert.equal(h.node('snapshot-count').textContent, '0'); assert.notEqual(h.node('result-modal-title').textContent, 'Your backup is up to date');
});
test('actual rendered limitations, manual-only settings and other-PC browse stay capability-driven', async () => {
  const f = fixture(); f.catalog.repositories.push({ ...f.catalog.repositories[0], computerId: 'other-pc', ownedByCurrentComputer: false, computerName: 'Other laptop' });
  const h = renderer(f); await settle();
  for (const id of ['schedule-enabled', 'reminders-enabled', 'cloud-check-enabled', 'retention-days', 'install-automation', 'run-restore']) assert.equal(h.node(id).disabled, true, id);
  assert.match(h.node('backup-size-estimate').textContent, /not calculated/i); assert.match(h.node('destination-integrity-summary').textContent, /unavailable/i);
  assert.match(h.node('beta-limitations').textContent, /assisted restore.*automatic retention/i);
  const rows = h.node('backup-locations').children; assert.ok(rows.some(row => /Other PC.*read-only/.test(row.textContent)));
  const otherLatest = rows[5].children[0]; await otherLatest.click(); assert.equal(h.calls.at(-1)[1].computerId, 'other-pc');
  f.catalog.repositories[1].capabilities = { ...f.catalog.repositories[1].capabilities, browse: false }; await h.run('load()');
  assert.equal(h.node('backup-locations').children[5].children[0].disabled, true);
});
test('Public jobs and stale legacy catalog cannot enroll via the actual handler', async () => {
  const f = fixture(); f.config.destination.backupFormatVersion = 1; f.catalog.backupFormatVersion = 1; f.catalog.volumeMatch = null;
  f.config.jobs = [{ id: 'sample', enabled: true, path: 'C:\\sample', includePublicDesktop: true }];
  const h = renderer(f); await settle(); h.node('beta-confirm-manual').checked = true; h.node('beta-confirm-limitations').checked = true;
  await h.run('enrollIncrementalTest()'); assert.equal(h.calls.length, 0); assert.match(h.node('beta-summary').textContent, /Public/);
  h.run("state.config.jobs[0].includePublicDesktop = false; state.catalog.destinationId = 'stale'"); await h.run('enrollIncrementalTest()'); assert.equal(h.calls.length, 0);
});
test('enrollment refuses unsaved source and automation drafts without saving or enrolling; displayed choices are current', async () => {
  const f = fixture(); f.config.destination.backupFormatVersion = 1; f.catalog.backupFormatVersion = 1; f.catalog.volumeMatch = null;
  f.config.jobs = [{ id: 'sample', enabled: true, path: 'C:\\saved-samples', type: 'folder' }];
  f.config.schedule = { enabled: true, frequency: 'weekly', dayOfWeek: 'Monday', time: '12:00' };
  f.config.betaTest = { previousAutomation: { schedule: { enabled: false }, reminders: { enabled: false }, cloudChecks: { enabled: false } } };
  const h = renderer(f); await settle(); let saves = 0; h.api.saveConfig = async () => { saves++; };
  assert.match(h.node('beta-summary').textContent, /Schedule: enabled/);
  h.node('beta-confirm-manual').checked = true; h.node('beta-confirm-limitations').checked = true;
  h.run("state.config.jobs[0].path = 'C:\\\\draft-samples'");
  await h.run('enrollIncrementalTest()'); assert.equal(h.calls.length, 0); assert.equal(saves, 0); assert.match(h.node('result-modal-message').textContent, /save.*before/i);
  h.node('beta-confirm-manual').checked = true; h.node('beta-confirm-limitations').checked = true;
  h.run("state.config.jobs[0].path = 'C:\\\\saved-samples'"); h.node('schedule-time').value = '14:00';
  await h.run('enrollIncrementalTest()'); assert.equal(h.calls.length, 0); assert.equal(saves, 0);
  h.node('schedule-time').value = '12:00'; h.node('beta-confirm-manual').checked = true; h.node('beta-confirm-limitations').checked = true;
  await h.run('enrollIncrementalTest()'); assert.equal(h.calls.filter(c => c[0] === 'enroll').length, 1);
});
test('non-backup responses keep the validated v2 catalog and stale terminal errors do not replace the selected view', async () => {
  const f = fixture(), h = renderer(f); await settle();
  h.api.checkCloud = async () => ({ status: { cloud: { summary: 'Reviewed', level: 'info' } } });
  await h.run("invokeAction('/api/check-cloud', { skipSave: true })");
  assert.equal(h.node('snapshot-count').textContent, '1'); assert.equal(h.run('state.catalog.destinationId'), destinationId);
  let reject; h.api.runBackup = () => new Promise((_resolve, r) => { reject = r; });
  const pending = h.run("invokeAction('/api/run-backup', { skipSave: true })"); await settle();
  h.run("state.config.destination = { id: 'new-target', backupFormatVersion: 2 }; clearBackupSelection(); renderStatus()");
  reject(new Error('old destination failure')); await pending;
  assert.notEqual(h.node('protection-message').textContent, 'old destination failure'); assert.notEqual(h.node('result-modal-message').textContent, 'old destination failure');
});
test('preview cannot forge enrollment through a legacy config save and legacy simulation is disclosed', async () => {
  const f = fixture(); f.config.destination.backupFormatVersion = 1;
  let saved = 0;
  const context = vm.createContext({ require: name => name === 'http' ? { createServer: () => ({ listen() {} }) } : name === 'fs' ? { readFileSync: filename => JSON.stringify(String(filename).endsWith('config.json') ? f.config : f.status), writeFileSync: () => { saved++; } } : name.endsWith('package.json') ? { version: 'test' } : require(name.startsWith('./') ? path.join(root, name) : name), __dirname: root, process: { platform: 'darwin', env: {} }, console, URL });
  vm.runInContext(fs.readFileSync(path.join(root, 'server.js'), 'utf8'), context);
  const request = async (url, body) => {
    const req = new EventEmitter(); req.method = 'POST'; req.url = url; let code, result;
    context.req = req; context.res = { writeHead: value => { code = value; }, end: value => { result = JSON.parse(value); } };
    const pending = vm.runInContext('handleApi(req, res)', context); queueMicrotask(() => { req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); }); await pending; return { code, result };
  };
  const forged = await request('/api/config', { ...f.config, destination: { ...f.config.destination, backupFormatVersion: 2 } }); assert.equal(forged.code, 409); assert.equal(saved, 0);
  const simulation = await request('/api/run-backup', {}); assert.equal(simulation.code, 200); assert.match(simulation.result.status.lastBackupMessage, /Preview mode: simulated backup/);
});
test('preview server rejects v2 mutation routes without worker, config or status writes', async () => {
  const f = fixture(), writes = [], workers = [];
  const memory = { readFileSync: filename => JSON.stringify(String(filename).endsWith('config.json') ? f.config : f.status), writeFileSync: (...args) => writes.push(args) };
  const context = vm.createContext({ require: name => name === 'http' ? { createServer: () => ({ listen() {} }) } : name === 'fs' ? memory : name === 'child_process' ? { spawn: (...args) => workers.push(args) } : name.endsWith('package.json') ? { version: 'test' } : require(name.startsWith('./') ? path.join(root, name) : name), __dirname: root, process: { platform: 'darwin', env: {} }, console, URL });
  vm.runInContext(fs.readFileSync(path.join(root, 'server.js'), 'utf8'), context);
  for (const url of ['/api/enroll-incremental', '/api/open-backup-location', '/api/run-backup', '/api/install-automation', '/api/restore-plan', '/api/restore-snapshot', '/api/config']) {
    const req = new EventEmitter(); req.method = 'POST'; req.url = url; let code, result;
    context.req = req; context.res = { writeHead: value => { code = value; }, end: value => { result = JSON.parse(value); } };
    const pending = vm.runInContext('handleApi(req, res)', context); queueMicrotask(() => { req.emit('data', Buffer.from(JSON.stringify(f.config))); req.emit('end'); }); await pending;
    assert.equal(code, 409, url); assert.match(result.error, /preview|installed/i);
  }
  assert.equal(writes.length, 0); assert.equal(workers.length, 0);
});
