const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const crypto = require('node:crypto');
const mainPath = path.resolve(__dirname, '../main.js');
test('displayOffsets limits and deduplicates dates and validates returned minutes',async t=>{
  const h=harness(t);
  const display=times=>h.invoke('display:offsets',times);
  for(const invalid of [[1.5],['1'],[253402300800000],[-62135596800001],Array(129).fill(0),null,[]])
    assert.deepEqual(Object.keys(await display(invalid)),[]);
  assert.equal(h.calls.length,0);
  h.context.offsets={1:-360,2:841,3:'60',4:0.1,5:100};
  assert.deepEqual({...await display([1,1,2,3,4])},{1:-360});
  assert.equal(h.calls.length,1);
  const {args,options}=h.calls[0];
  assert.ok(options.timeout>0 && options.timeout<=10000);
  assert.equal(args[args.indexOf('-Action')+1],'DisplayOffsets');
  assert.equal(args[args.indexOf('-EpochMs')+1],'1,2,3,4');
});

test('a delayed support response cannot replace a newer preview',async t=>{
  const h=harness(t);
  const hold=h.hold('inspect-backup-catalog.ps1');
  const first=h.invoke('support:prepare');
  await hold.started;
  const second=h.invoke('support:prepare');
  hold.release();
  const [old,current]=await Promise.allSettled([first,second]);
  assert.equal(old.status,'rejected');
  assert.equal(current.status,'fulfilled');
});
test('support IPC uses only the prepared recipient, never opens logs; tray requests preview',async t=>{
  const h=harness(t,false);
  h.context.external=[];
  vm.runInContext('shell.openExternal=url=>external.push(url); app.getApplicationNameForProtocol=()=>"Mail"',h.context);
  const p=await h.invoke('support:prepare',{body:'SECRET'});
  assert.equal(p.contacts.phone,'587-290-0200');
  assert.doesNotMatch(p.body,/SECRET|fixture|Documents/);
  assert.equal(await h.invoke('support:draft',{id:p.id,email:'evil@example.com'}),false);
  assert.equal(await h.invoke('support:draft',p.id),true);
  assert.match(h.context.external[0],/^mailto:info@onebitetechnology.ca\?/);
  assert.deepEqual(h.opens,[]);
  vm.runInContext('healthRuntime.open=()=>{}; mainWindow={webContents:{isDestroyed:()=>false,isLoadingMainFrame:()=>false,send:s=>external.push(s)}}; contactSupportFromTray()',h.context);
  assert.equal(h.context.external[1],'support:show');
});
test('overdueSupport activation waits for renderer load and opens only support',async t=>{
  const h=harness(t), contents=new EventEmitter(), calls=[];
  Object.assign(contents,{isDestroyed:()=>false,isLoadingMainFrame:()=>false,getURL:()=>'',send:s=>calls.push(s)});
  h.context.contents=contents;
  await vm.runInContext(`
    healthRuntime.open=()=>{mainWindow={webContents:contents}};
    alerts.notify({overdueIncident:{reason:'offline'}});
  `,h.context);
  assert.deepEqual(calls,[]);
  contents.emit('did-finish-load');
  assert.deepEqual(calls,['support:show']);
  assert.deepEqual(h.opens,[]);
});

const realRequire = createRequire(mainPath);
const id = '22222222-2222-4222-8222-222222222222';
const legacyId = '11111111-1111-4111-8111-111111111111';
function harness(t, v2 = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'datasafe-main-ipc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const legacy = { id: legacyId, driveLetter: 'X', selectedPath: root, baseFolder: path.relative(path.parse(root).root, path.join(root, 'backups')) };
  const beta = { ...legacy, id, backupFormatVersion: 2, volumeUniqueId: 'volume-A', manualBetaConfirmedAt: '2026-10-19T00:00:00.000Z' };
  const config = { installId: 'fixture', destination: v2 ? beta : legacy, knownDestinations: [legacy, ...(v2 ? [beta] : [])], jobs: [{ id: 'one', name: 'Documents', enabled: true, path: '%USERPROFILE%\\Documents', type: 'folder' }], schedule: { enabled: false }, reminders: { enabled: false }, cloudCheck: { enabled: false } };
  const configPath = path.join(root, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config)); fs.writeFileSync(path.join(root, 'status.json'), '{}');
  fs.writeFileSync(path.join(root, 'incremental-computer-id.json'), 'identity-test-sentinel');
  const handlers = new Map(), calls = [], opens = [], events = [];
  const electron = { app: { isPackaged: false, isReady: () => true, getPath: () => root, getVersion: () => '1.0.0-beta', setAppUserModelId() {}, disableHardwareAcceleration() {}, whenReady: () => new Promise(() => {}), on() {}, quit() {} },
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (channel, payload) => events.push({ channel, payload }) } }] },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, shell: { openPath: async p => { opens.push(p); return ''; } }, Menu: {},
    Notification: class extends EventEmitter {
      static isSupported(){return Boolean(context.contents);}
      show(){this.emit('show');this.emit('click');}
    }, Tray: function() {}, dialog: {} };
  let resolveError = null, held = null;
  const spawn = (_exe, args, options) => {
    if (args.some(arg => path.basename(arg) === 'scan-applications.ps1')) {
      const child = Object.assign(new EventEmitter(), {
        stdin:new EventEmitter(), stdout:new EventEmitter(), stderr:new EventEmitter(), kill(){ this.killed=true; return true; }
      });
      calls.push({exe:_exe,args,options,child});
      return child;
    }
    if (args.includes('-RequestPath')) {
      const file = args[args.indexOf('-RequestPath')+1];
      calls.push({file, request:JSON.parse(fs.readFileSync(file,'utf8')), args});
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      queueMicrotask(()=>{
        child.stdout.emit('data', Buffer.from('__OB_RESULT__:'+JSON.stringify({volumeId:context.volumeId || 'secret',pcs:[]})+'\n'));
        child.emit('close',0);
      });
      return child;
    }
    const script = path.basename(args[args.indexOf('-File') + 1]); const supplied = args[args.indexOf('-ConfigPath') + 1]; const c = JSON.parse(fs.readFileSync(supplied, 'utf8')); const action = args[args.indexOf('-Action') + 1];
    calls.push({ script, supplied, config: c, args, options, identityAdjacent: fs.existsSync(path.join(path.dirname(supplied), 'incremental-computer-id.json')) });
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    queueMicrotask(async () => {
      if (held?.script === script) { held.started(); await held.gate; }
      if (script === 'check-cloud-health.ps1' && context.cloudReply) {
        const { stdout, stderr = '', code = 0 } = context.cloudReply(args[args.indexOf('-RequestId') + 1]);
        child.stdout.emit('data', Buffer.from(stdout));
        child.stderr.emit('data', Buffer.from(stderr));
        child.emit('close', code);
        return;
      }
      let data, code = 0;
      if (action==='DisplayOffsets') data=context.offsets;
      else if (script === 'manage-beta-test-tasks.ps1') data = { confirmedPaused: action === 'Pause', tasks: [], warnings: [] };
      else if (action === 'InspectReplacement') data = { label:'USB', segment:'Catalog PC', fileSystem:'NTFS',
        capacityBytes:1e10, freeBytes:8e9, requiredBytes:6e9, sourceDigest:'d'.repeat(64), volumeUniqueId:'volume-B',
        catalog:{schema:'datasafe.app-catalog', formatVersion:1, destinationId:c.destination.id, connection:'connected',
          volumeMatch:true, lastKnown:false, state:'empty', checkedAtUtc:new Date().toISOString(), repositories:[], warnings:[]} };
      else if (action === 'InspectVolume') data = { connected: true, volumeUniqueId: context.volume || 'volume-A' };
      else if (action === 'ResolveLocation') { data = resolveError ? { error: resolveError } : { destinationId: c.destination.id, computerId: 'pc', locationId: 'latest', path: path.join(root, 'resolved-private') }; code = resolveError ? 1 : 0; }
      else if (script === 'inspect-backup-catalog.ps1') data = { schema: 'datasafe.app-catalog', formatVersion: 1, destinationId: c.destination.id, backupFormatVersion: 2, connection: 'connected', volumeMatch: true, state: 'committed', currentComputerId: 'pc', lastKnown: false, checkedAtUtc: '2026-10-19T00:00:00Z', repositories: [{ computerId: 'pc', ownedByCurrentComputer: true, state: 'committed', currentManifestId: 'sha256:old', currentTransactionId: 'old', committedAt: null, backupCreatedAt: '2026-10-18T00:00:00Z', locations: [{ locationId: 'latest', kind: 'latest', partial: false }], capabilities: { browse: true, manualBackup: true, legacyRestore: false, manualVerify: false, automaticRetention: false } }], legacySnapshots: [], warnings: [], latestCommittedAt: null };
      else if (script === 'backup-engine.ps1') {
        child.stdout.emit('data',Buffer.from('__OB_METRICS__:{"ready":true}\n__OB_METRICS__:{"sourceScanMs":11,"planningMs":3,"verificationMs":9,"verificationBytes":40,"verificationReads":8,"verificationReadMs":3,"verificationHashMs":2,"verificationOtherMs":4,"filesChecked":4,"bytesScanned":40,"path":"PRIVATE","copyBytes":"SECRET"}\n__OB_METRICS__:{"verificationBytes":-1,"verificationReads":-2,"verificationId":"SECRET"}\n'));
        child.stdout.emit('data',Buffer.from('__OB_METRICS__:{"applyMs":42,"journalValidationMs":28,"journalValidationCount":9,"journalWriteMs":31,"journalWriteCount":4,"hashMs":0,"hashCount":8,"commitCheckMs":2,"commitCheckCount":2}\n__OB_METRICS__:{"applyMs":"99","hashCount":-1,"commitCheckMs":"C:/PRIVATE","filePath":12}\n'));
        const operationId = args[args.indexOf('-AppOperationId') + 1];
        child.stdout.emit('data', Buffer.from('__OB_PROGRESS__:' + JSON.stringify({ operationId, destinationId: c.destination.id, backupFormatVersion: 2, phase: 'complete', percent: 100 }) + '\n'));
        data = { schema: 'datasafe.app-backup-result', formatVersion: 1, operationId, destinationId: c.destination.id, backupFormatVersion: 2, outcome: 'busy', transactionId: null, committedAt: null, warnings: [], message: 'busy' };
      } else data = { message: 'unexpected script' };
      if (action === 'Inspect' && context.fresh) {
        data.checkedAtUtc = new Date().toISOString();
        data.repositories[0].folderName='repo';
        child.stdout.emit('data', Buffer.from('__OB_METRICS__:{"catalogMs":'+(context.catalogMs || 14)+'}\n'));
      }
      child.stdout.emit('data', Buffer.from('__OB_RESULT__:' + JSON.stringify(data) + '\n')); child.emit('close', code);
    }); return child;
  };
  // Load app modules in the same realm as main, as Electron does. Policy
  // deliberately rejects non-plain records; cross-realm VM objects aren't IPC.
  const modules = new Map(); let context;
  const localRequire = name => {
    if (name === 'electron') return electron;
    if (name === 'child_process') return { spawn };
    if (!name.startsWith('./')) return realRequire(name);
    const filename = realRequire.resolve(name);
    if (!modules.has(filename)) {
      const module = { exports: {} }; modules.set(filename, module);
      vm.runInContext(`(function(require, module, exports) { ${fs.readFileSync(filename, 'utf8')}\n})`, context, { filename })(localRequire, module, module.exports);
    }
    const exports = modules.get(filename).exports;
    if (name === './backup-service') return { ...exports, createBackupService(ports) {
      context.workerPort = ports.runWorker;
      return exports.createBackupService(ports);
    }};
    if (name === './health-runtime') return {...exports,startHealthRuntime(options) {
      context.scheduledTick = options.tick;
      return exports.startHealthRuntime(options);
    }};
    return exports;
  };
  context = vm.createContext({ require: localRequire, __dirname: path.dirname(mainPath), process: { platform: 'win32', env: { ...process.env, PUBLIC: root }, on() {} }, console, Buffer, setTimeout: () => 0, setInterval: () => ({ unref() {} }), clearInterval() {} });
  context.clearTimeout=()=>{};
  vm.runInContext('globalThis.structuredClone = value => JSON.parse(JSON.stringify(value))', context);
  vm.runInContext(fs.readFileSync(mainPath, 'utf8'), context, { filename: mainPath });
  return { root, configPath, config, legacy, calls, opens, events, context, handlers,
    hold(script) { let started, release; const start = new Promise(r => { started = r; }); held = { script, started, gate: new Promise(r => { release = r; }) }; return { started: start, release }; },
    set resolveError(v) { resolveError = v; }, invoke: (name, payload) => { assert.ok(handlers.has(name), `Missing ${name}`); context.ipcPayload = payload; const localPayload = payload === undefined ? undefined : vm.runInContext('JSON.parse(JSON.stringify(ipcPayload))', context); return handlers.get(name)({}, localPayload); }, readConfig: () => JSON.parse(fs.readFileSync(configPath, 'utf8')) };
}
test('replacement IPC binds confirmation to review and both safeguards, never starts backup',async t=>{
  const h=harness(t);
  h.context.volume='volume-B';
  await assert.rejects(h.invoke('replacement:preview','X:/folder'));
  await assert.rejects(harness(t,false).invoke('replacement:preview','Y'));
  const preview=await h.invoke('replacement:preview','Y');
  assert.equal(preview.disposition,'new');
  const request={reviewId:preview.reviewId,confirmedDestination:true,confirmedLimitations:true};
  for(const key of ['confirmedDestination','confirmedLimitations']){
    await assert.rejects(h.invoke('replacement:confirm',{...request,[key]:false}));
  }
  assert.deepEqual(h.readConfig(),h.config);
  const selected=await h.invoke('replacement:confirm',request);
  assert.equal(selected.config.destination.driveLetter,'Y');
  assert.equal(selected.health.replacement.pending,true);
  assert.ok(!h.calls.some(c=>c.script==='backup-engine.ps1'));
  await assert.rejects(h.invoke('replacement:known',{knownId:id,letter:'Y'}),/check the drive/i);
  await assert.rejects(h.invoke('replacement:schedule'),/review/i);
  await assert.rejects(h.invoke('replacement:resolve',{reviewId:preview.reviewId,choice:'reuse',schedule:{}}),/review/i);
});

test('replacement host snapshots only the chosen drive root, never a legacy subfolder',async t=>{
  const h = harness(t);
  await assert.rejects(vm.runInContext("backupService.previewReplacement('Y:/other')", h.context));
  assert.equal(h.calls.length,0);
  const review=await vm.runInContext("backupService.previewReplacement('y')",h.context);
  assert.equal(review.folder,'Y:\\DataSafe Backups\\Catalog PC\\Latest Backup');
  assert.ok(review.reviewId);
  assert.equal(h.calls.length,1);
  const [call]=h.calls;
  assert.ok(call.args.includes('InspectReplacement'));
  assert.equal(call.config.destination.selectedPath,'Y:\\');
  assert.equal(call.config.destination.driveLetter,'Y');
  assert.equal(call.config.destination.mode,'driveLetter');
  assert.deepEqual(h.readConfig(),h.config);
});

test('dashboard exposes pending replacement without private enrollment evidence',async t=>{
  const h=harness(t);
  h.context.volume='volume-B';
  await vm.runInContext("backupService.previewReplacement('Y').then(r=>backupController.confirmReplacement(r.reviewId))",h.context);
  const before=h.readConfig().destination;
  const {health}=await h.invoke('state:get');
  assert.equal(JSON.stringify(h.readConfig().destination),JSON.stringify(before));
  assert.equal(health.replacement.pending,true);
  assert.equal(health.replacement.previousId,id);
  assert.equal(health.replacement.ready,false);
  assert.doesNotMatch(JSON.stringify(health),/volume-B|destinationHash|sourceFingerprint/);
});

test('live adapter logs only aggregate timing fields and hides private verification evidence',async t=>{
  const h = harness(t);
  const projected = vm.runInContext(`publicProjection({verificationHistory:[{key:'SECRET'}], timingHistory:[{key:'SECRET'}], lastAttempt:{outcome:'verified-unchanged',scheduledBinding:'SECRET',
    baseline:{sourceFingerprint:'SECRET',currentManifestId:'hash',computerId:'pc'}}})`, h.context);
  assert.doesNotMatch(JSON.stringify(projected),/SECRET/);
  assert.equal(projected.lastAttempt.currentManifestId,'hash');
  h.context.fresh = true;
  const worker = h.hold('backup-engine.ps1');
  const pending = h.invoke('backup:run');
  await worker.started;
  h.context.catalogMs = 777;
  await h.invoke('backups:refresh');
  h.context.catalogMs = 17;
  worker.release();
  await pending;
  const metrics = fs.readFileSync(path.join(h.root,'obtools-launcher.log'),'utf8').split('\n').filter(line=>line.includes('Backup metrics:'));
  const records = metrics.map(line=>JSON.parse(line.split('Backup metrics: ')[1]));
  const data = records.find(record=>record.operationMs !== undefined);
  assert.deepEqual(data.inspections.map(read=>read.catalogMs),[14,undefined,17]);
  assert.ok(data.inspections.every(read=>read.inspectionMs>=0));
  assert.ok(records.some(record=>record !== data && record.inspections?.[0]?.catalogMs===777));
  for(const field of ['launchMs','confirmationMs','operationMs','uiCompletionMs']) assert.ok(data[field]>=0,field);
  assert.equal(data.sourceScanMs,11);
  assert.equal(data.planningMs,3);
  assert.equal(data.verificationMs,9);
  assert.deepEqual([data.verificationBytes,data.verificationReads,data.verificationReadMs,
    data.verificationHashMs,data.verificationOtherMs],[40,8,3,2,4]);
  assert.equal(data.bytesScanned,40);
  assert.equal(data.filesChecked,4);
  assert.equal(data.applyMs,42);
  assert.deepEqual([data.journalValidationMs,data.journalValidationCount],[28,9]);
  assert.deepEqual([data.journalWriteMs,data.journalWriteCount],[31,4]);
  assert.deepEqual([data.hashMs,data.hashCount],[0,8]);
  assert.deepEqual([data.commitCheckMs,data.commitCheckCount],[2,2]);
  assert.equal(data.filePath,undefined);
  assert.doesNotMatch(metrics.join(''),/PRIVATE|SECRET|Documents/);
});

test('desktop activates verification for a fresh bound clean version', async t=>{
  const h = harness(t);
  h.context.fresh = true;
  const lastCommitted = { destinationId:id, transactionId:'old', committedAt:null };
  const lastClean = {...lastCommitted, operationId:'prior', computerId:'pc', folderName:'repo',
    currentManifestId:'sha256:old', volumeUniqueId:'volume-A', verifiedAt:'2025-01-01T00:00:00.000Z',
    sourceFingerprint:require('../backup-service').sourceFingerprint(h.config)};
  fs.writeFileSync(path.join(h.root,'status.json'), JSON.stringify({appBackups:{[id]:{lastCommitted,lastClean}}}));
  await h.invoke('backup:run');
  assert.ok(h.calls.find(c=>c.script==='backup-engine.ps1').args.includes('-VerifyBaseline'));
  assert.match(fs.readFileSync(path.join(h.root,'obtools-launcher.log'),'utf8'),/"catalogMs":14/);
});

test('tray separates a verified check from the saved version and never reuses it on replacement media', async t=>{
  const h = harness(t);
  const state = await h.invoke('state:get');
  const verifiedAt = new Date(Date.now()-120000).toISOString();
  state.catalog.checkedAtUtc = verifiedAt;
  h.context.live = {...state, lastAttempt:{operationId:'current', outcome:'verified-unchanged', verifiedAt,
    destinationId:id, backupFormatVersion:2, transactionId:'old',baseline:{currentManifestId:'sha256:old',computerId:'pc'}}};
  const tray = vm.runInContext(`
    const sampleHealth={level:'info',issues:['manual'],lastSuccessAt:live.lastAttempt.verifiedAt,title:'Manual backups',message:'Keep drive connected.'};
    displayHealth(live.config,sampleHealth,live);
    const sampleStatus={appBackups:{[live.config.destination.id]:{lastAttempt:live.lastAttempt}}};
    summarizeProtectionForTray(live.config,sampleStatus)`,h.context);
  assert.match(tray.message,/checked .*no changes found.*last version saved/i);
  const warning = vm.runInContext(`
    displayHealth(live.config,{...sampleHealth,level:'warning',issues:['setup'],enabled:true,
      scheduleMismatchOnly:true,title:'Automatic backups need attention'},live);
    summarizeProtectionForTray(live.config,sampleStatus)`,h.context);
  assert.equal(warning.level,'warning');
  assert.match(warning.message,/no changes found.*Settings/i);
  state.config.destination.volumeUniqueId = 'replacement';
  assert.doesNotMatch(vm.runInContext('summarizeProtectionForTray(live.config,sampleStatus)',h.context).message,/no changes found/i);
});

test('desktop adapter sends optional UTF-8 verification baseline only when requested', async t => {
  const h = harness(t);
  const baseline = { folderName: 'Büro', computerId: 'pc', transactionId: 'old', currentManifestId: 'hash',
    sourceFingerprint: 'a'.repeat(64), volumeUniqueId: 'volume-A' };
  for (const verifyBaseline of [undefined, baseline]) {
    await h.context.workerPort({ config: h.config, operationId: id, manualBetaRun: true, verifyBaseline, onProgress() {} });
    const args = h.calls.at(-1).args;
    const index = args.indexOf('-VerifyBaseline');
    assert.equal(index >= 0, Boolean(verifyBaseline));
    if (verifyBaseline) assert.deepEqual(JSON.parse(Buffer.from(args[index + 1], 'base64').toString('utf8')), baseline);
  }
});

for (const beta of [true,false]) test(`switch from ${beta?'incremental':'legacy'} to empty legacy isolates saved health`,async t=>{
  const h=harness(t,beta);
  const at=new Date().toISOString();
  const status=beta?{appBackups:{[id]:{lastClean:{verifiedAt:at,operationId:'op'},lastAttempt:{operationId:'op',outcome:'committed'}}}}:
    {lastBackupAt:at,lastBackupResult:'success'};
  fs.writeFileSync(path.join(h.root,'status.json'),JSON.stringify(status));
  assert.equal((await h.invoke('state:get')).health.lastSuccessAt,at);
  const destination={...h.legacy,id:crypto.randomUUID(),driveLetter:'Y'};
  const saved=await h.invoke('config:save',{...h.readConfig(),destination});
  for(const result of [saved,await h.invoke('state:get')]){
    assert.equal(result.health.lastSuccessAt,null);
    assert.equal(result.status.lastBackupAt,null);
    assert.ok(result.health.issues.includes('never'));
  }
  assert.equal((await h.invoke('backup:run')).requiresConfirmation,true);
  assert.equal((await h.invoke('config:save',h.config)).health.lastSuccessAt,at);
});

test('Browse then Save rebinds a reused legacy ID and remembers both drives across saves', async t => {
  const h = harness(t, false);
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(h.root, 'status.json'), JSON.stringify({lastBackupAt:at,lastBackupResult:'success'}));
  const browse = async fields => {
    const config = h.readConfig();
    Object.assign(config.destination, fields);
    return h.invoke('config:save', config);
  };
  const other = {driveLetter:'Y',selectedPath:'Y:\\',baseFolder:'DataSafe Backup'};
  const saved = await browse(other);
  assert.equal(saved.health.lastSuccessAt, null);
  const otherId = saved.config.destination.id;
  assert.notEqual(otherId, legacyId);
  assert.equal((await h.invoke('state:get')).status.lastBackupAt, null);
  assert.equal((await h.invoke('backup:run')).requiresConfirmation, true);
  assert.equal((await browse({selectedPath:'y:\\',label:'new name'})).config.destination.id, otherId);
  const restored = await browse({driveLetter:h.legacy.driveLetter,selectedPath:h.legacy.selectedPath,baseFolder:h.legacy.baseFolder});
  assert.equal(restored.config.destination.id, legacyId);
  assert.equal(restored.health.lastSuccessAt, at);
  assert.equal((await browse(other)).config.destination.id, otherId);
  assert.equal((await browse({baseFolder:'Other backup'})).health.lastSuccessAt, null);
  assert.notEqual(h.readConfig().destination.id, otherId);
});

test('unreadable inspection replaces dashboard and tray evidence until refresh succeeds',async t=>{
  const h=harness(t);
  await h.invoke('state:get');
  vm.runInContext("globalThis.savedPS=runPowerShell; runPowerShell=async()=>({ok:false})",h.context);
  for (const result of [await h.invoke('backups:refresh'),await h.invoke('state:get')]) {
    assert.ok(result.health.issues.includes('integrity'));
    assert.equal(result.catalog.state,'invalid');
    assert.equal(vm.runInContext("trayHealth.summary.title",h.context),result.health.title);
  }
  vm.runInContext('runPowerShell=savedPS',h.context);
  assert.equal((await h.invoke('backups:refresh')).catalog.state,'committed');
});

test('generic saves cannot authorize scheduling and health IPC omits private evidence', async t => {
  const h=harness(t);
  const state=await h.invoke('config:save',{...h.config,enrollment:{enabled:true},reminders:{enabled:true}});
  assert.equal(state.health.enabled,false);
  assert.equal((await h.invoke('state:get')).health.enabled,false);
  assert.equal((await h.invoke('health:get')).enabled,false);
  await assert.rejects(h.invoke('health:review'),/manual backup/i);
  await assert.rejects(h.invoke('health:enable',{reviewId:'fake',schedule:{frequency:'daily',time:'12:00',reminders:true}}));
  assert.equal(fs.existsSync(path.join(h.root,'backup-automation.json')),false);
  vm.runInContext("backupController.review=async()=>({reviewId:'ok',destination:{label:'USB',volumeUniqueId:'SECRET'},jobs:[{path:'A',password:'SECRET'}]})",h.context);
  const review=await h.invoke('health:review');
  assert.deepEqual(Array.from(review.sources),['A']);
  assert.doesNotMatch(JSON.stringify(review),/SECRET/);
});

test('explicit OneDrive open uses installed machine client, never folder fallback or shell diagnostics',async t=>{
  const h=harness(t);
  for (const key of ['USERPROFILE','LOCALAPPDATA','ProgramFiles','ProgramW6432','ProgramFiles(x86)']) h.context.process.env[key]=h.root;
  fs.mkdirSync(path.join(h.root,'OneDrive'));
  assert.equal((await h.invoke('cloud:open-onedrive')).ok,false);
  assert.deepEqual(h.opens,[]);
  const exe=path.join(h.root,'Microsoft OneDrive','OneDrive.exe');
  fs.mkdirSync(path.dirname(exe));
  fs.writeFileSync(exe,'');
  assert.equal((await h.invoke('cloud:open-onedrive')).ok,true);
  assert.deepEqual(h.opens,[exe]);
  vm.runInContext('shell.openPath=async()=>"PRIVATE"',h.context);
  const failed=await h.invoke('cloud:open-onedrive');
  assert.equal(failed.ok,false);
  assert.doesNotMatch(JSON.stringify(failed),/PRIVATE/);
});

function cloudMarker(requestId, overrides = {}) {
  return '__OB_RESULT__:' + JSON.stringify({
    outcome:'checked', requestId, provider:'OneDrive', verificationScope:'local-configuration',
    checkedAt:new Date().toISOString(), installation:'machine', accountConfigured:true,
    running:true, desktop:'inside', documents:'inside', ...overrides
  });
}

test('skippedExitZero and invalid OneDrive responses never record success or expose diagnostics', async t => {
  const h = harness(t);
  const file = path.join(h.root,'status.json');
  h.context.logs = [];
  vm.runInContext('writeLauncherLog = writeRuntimeLog = line => logs.push(line)', h.context);
  for (const reply of [
    () => ({stdout:'__OB_RESULT__:{"outcome":"skipped","backupFormatVersion":2,"entryPoint":"check-cloud-health","reason":"manual-only-beta"}\n'}),
    () => ({stdout:''}),
    () => ({stdout:'__OB_RESULT__:{SECRET'}),
    () => ({stdout:cloudMarker(crypto.randomUUID())}),
    id => ({stdout:cloudMarker(id,{checkedAt:'2001-01-01T00:00:00.000Z'})}),
    id => ({stdout:cloudMarker(id,{checkedAt:'2099-01-01T00:00:00.000Z'})}),
    id => ({stdout:cloudMarker(id,{running:'true'})}),
    id => ({stdout:cloudMarker(id,{provider:'Other'})}),
    id => ({stdout:cloudMarker(id,{verificationScope:'uploads'})}),
    id => ({stdout:cloudMarker(id,{desktop:'SECRET'})}),
    id => ({stdout:cloudMarker(id,{recommendations:['SECRET']})}),
    id => ({stdout:cloudMarker(id)+'\n'+cloudMarker(id)}),
    id => ({stdout:cloudMarker(id),stderr:'SECRET',code:1}),
    id => ({stdout:'__OB_PROGRESS__:{"message":"SECRET"}\n'+cloudMarker(id)})
  ]) {
    fs.writeFileSync(file,JSON.stringify({cloud:{checkedAt:'old',summary:'SECRET'},backup:'keep'}));
    h.context.cloudReply = reply;
    const response = await h.invoke('cloud:check');
    const saved = JSON.parse(fs.readFileSync(file));
    assert.equal(saved.cloud.outcome,'failed');
    assert.equal(saved.cloud.checkedAt,undefined);
    assert.equal(saved.cloud.previous,null);
    assert.equal(saved.backup,'keep');
    assert.doesNotMatch(JSON.stringify([saved,response,h.events,h.context.logs]),/SECRET|Exited with/);
  }
  fs.writeFileSync(file,JSON.stringify({cloud:{outcome:'checked',checkedAt:{toString:'SECRET'}}}));
  assert.equal((await h.invoke('cloud:check')).status.cloud.previous,null);
});

test('legacy weekly schedule and retention survive a failed OneDrive check and retry',async t=>{
  const h=harness(t,false);
  const schedule={enabled:true,frequency:'weekly',dayOfWeek:'Saturday',time:'05:47'};
  const retention={days:9,months:4,years:2};
  fs.writeFileSync(h.configPath,JSON.stringify({...h.config,schedule,retention}));
  for(const outcome of ['failed','checked']){
    h.context.cloudReply=id=>({stdout:outcome==='checked'?cloudMarker(id):''});
    assert.equal((await h.invoke('cloud:check')).status.cloud.outcome,outcome);
    assert.deepEqual(h.readConfig().schedule,schedule);
    assert.deepEqual(h.readConfig().retention,retention);
  }
});

test('OneDrive check merges only cloud into latest status and retains prior evidence on failure', async t => {
  const h = harness(t);
  const file = path.join(h.root,'status.json');
  const hold = h.hold('check-cloud-health.ps1');
  h.context.cloudReply = id => ({stdout:cloudMarker(id)+'\r\n'});
  const pending = h.invoke('cloud:check');
  await hold.started;
  const concurrent = {appBackups:{[id]:{lastClean:{transactionId:'new'}}},other:123};
  fs.writeFileSync(file,JSON.stringify(concurrent));
  hold.release();
  const {status:{cloud}} = await pending;
  assert.equal(cloud.outcome,'checked');
  assert.ok(h.calls[0].args.includes('-InteractiveCheck'));
  assert.equal(cloud.installation,'machine');
  assert.ok(Date.parse(cloud.checkedAt));
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),{...concurrent,cloud:JSON.parse(JSON.stringify(cloud))});
  h.context.cloudReply = () => ({stdout:''});
  for (const platform of ['win32','darwin']) {
    h.context.process.platform = platform;
    const failed = (await h.invoke('cloud:check')).status.cloud;
    assert.equal(failed.outcome,'failed');
    assert.equal(failed.previous.checkedAt,cloud.checkedAt);
    assert.equal(failed.previous.desktop,'inside');
  }
});

test('controller evidence stays private in state, watcher and action responses', async t => {
  const h=harness(t);
  fs.writeFileSync(path.join(h.root,'status.json'), JSON.stringify({baseline:{sourceFingerprint:'SECRET'},appBackups:{[id]:{lastClean:{sourceFingerprint:'SECRET'}}}}));
  for(const response of [await h.invoke('state:get'),await h.invoke('config:save',h.config),await h.invoke('cloud:check')]){
    assert.doesNotMatch(JSON.stringify(response),/SECRET/);
  }
  vm.runInContext('publishStatusChanged(readJson(dataPaths().statusPath))', h.context);
  assert.doesNotMatch(JSON.stringify(h.events),/SECRET/);
});

test('legacy dashboard and tray share safe warning guidance without incremental checks',async t=>{
  const h=harness(t,false);
  fs.writeFileSync(path.join(h.root,'status.json'), JSON.stringify({
    lastBackupAt:'2026-02-02T10:00:00Z',lastBackupResult:'warning',lastBackupMessage:'SECRET'
  }));
  const state=await h.invoke('state:get');
  const tray=vm.runInContext('summarizeProtectionForTray(readJson(dataPaths().configPath), readJson(dataPaths().statusPath))',h.context);
  assert.equal(state.health.title,tray.title);
  assert.equal(state.health.lastSuccessAt,null);
  assert.equal(state.health.level,'warning');
  assert.doesNotMatch(JSON.stringify(tray),/SECRET/);
  assert.ok(!h.calls.some(c=>c.script==='manage-health-task.ps1'));
});

test('legacy tray retries failed delivery, suppresses pending/accepted duplicates and resets on recovery',async t=>{
  const h=harness(t,false);
  const sent=[];
  h.context.sendAlert=()=>new Promise(resolve=>sent.push(resolve));
  vm.runInContext(`tray={setToolTip(){},setContextMenu(){}};
    Menu.buildFromTemplate=items=>items; Notification.isSupported=()=>true;
    alerts.notify=sendAlert;`,h.context);
  const update=(healthy=false)=>{
    fs.writeFileSync(path.join(h.root,'status.json'), JSON.stringify({
      lastBackupAt:new Date().toISOString(), lastBackupResult:healthy?'success':'error'
    }));
    vm.runInContext('updateTrayStatus({notify:true})',h.context);
  };
  update(); update();
  assert.equal(sent.length,1);
  sent[0](false); await new Promise(setImmediate);
  update();
  assert.equal(sent.length,2);
  sent[1](true); await new Promise(setImmediate);
  update(); assert.equal(sent.length,2);
  update(true); update();
  assert.equal(sent.length,3);
  update(true); sent[2](true); await new Promise(setImmediate);
  update(); assert.equal(sent.length,4);
});

test('actual restore and automation handlers fail closed for forged v2 requests', async t => {
  const h = harness(t); for (const name of ['restore:plan', 'restore:run', 'automation:install']) await assert.rejects(async () => h.invoke(name, { snapshotName: 'old', jobId: 'one', backupFormatVersion: 1, destinationId: legacyId }), /incremental|beta|unsupported/i);
  assert.equal(h.calls.length, 0);
});
test('actual state and save round trip v1/v2 identity without adding Public sources', async t => {
  const h = harness(t); const state = await h.invoke('state:get'); assert.equal(state.catalog.destinationId, id); assert.equal(state.config.destination.backupFormatVersion, 2);
  assert.deepEqual(h.readConfig().jobs, h.config.jobs); assert.equal(h.readConfig().knownDestinations.length, 2);
  await h.invoke('config:save', { ...h.config, destination: { ...h.config.destination, backupFormatVersion: 1 }, knownDestinations: [], schedule: { enabled: true } });
  assert.equal(h.readConfig().destination.backupFormatVersion, 2); assert.equal(h.readConfig().schedule.enabled, false); assert.equal(h.readConfig().knownDestinations.length, 2);
  assert.equal(h.calls.some(c => c.script === 'install-scheduled-backup.ps1'), false);
});
test('candidate inspection uses proposed shadow config with adjacent identity; pause uses persisted ownership path', async t => {
  const h = harness(t, false); await h.invoke('beta:enroll-incremental', { destinationId: legacyId, confirmedManualTesting: true, confirmedLimitations: true });
  const enrolled = h.readConfig(); assert.equal(enrolled.destination.backupFormatVersion, 2); assert.notEqual(enrolled.destination.id, legacyId);
  const catalogs = h.calls.filter(c => c.script === 'inspect-backup-catalog.ps1'); assert.ok(catalogs.some(c => c.config.destination.id === enrolled.destination.id));
  for (const c of catalogs) { assert.notEqual(c.supplied, h.configPath); assert.equal(c.identityAdjacent, true); assert.equal(fs.existsSync(c.supplied), false); }
  for (const c of h.calls.filter(c => c.script === 'manage-beta-test-tasks.ps1')) assert.equal(c.supplied, h.configPath);
  assert.equal(fs.readFileSync(path.join(h.root, 'incremental-computer-id.json'), 'utf8'), 'identity-test-sentinel');
  await h.invoke('state:get'); assert.deepEqual(h.readConfig().jobs, h.config.jobs);
});
test('actual browse handler rejects traversal, reparse, stale and raw paths without shell opens', async t => {
  const h = harness(t); for (const reason of ['traversal', 'reparse', 'stale']) { h.resolveError = reason; const r = await h.invoke('backups:open-location', { destinationId: id, computerId: 'pc', locationId: 'latest' }); assert.equal(r.opened, false); }
  const raw = await h.invoke('backups:open-location', { destinationId: id, computerId: 'pc', locationId: 'latest', path: 'C:\\Windows' }); assert.equal(raw.opened, false); assert.equal(h.opens.length, 0);
  h.resolveError = null; const opened = await h.invoke('backups:open-location', { destinationId: id, computerId: 'pc', locationId: 'latest' }); assert.equal(opened.opened, true); assert.equal(JSON.stringify(opened).includes('resolved-private'), false);
});
test('actual v2 worker adapter correlates arguments and withholds complete on busy zero exit', async t => {
  const h = harness(t); const result = await h.invoke('backup:run'); assert.equal(result.lastAttempt.outcome, 'busy');
  const worker = h.calls.find(c => c.script === 'backup-engine.ps1'); assert.ok(worker.args.includes('-ManualBetaRun')); assert.ok(worker.args.includes('-AppOperationId')); assert.notEqual(worker.supplied, h.configPath); assert.equal(fs.existsSync(worker.supplied), false);
  assert.equal(h.events.some(e => e.channel === 'backup:progress' && e.payload.phase === 'complete'), false);
});
test('Windows drive changes invalidate cached backup state once per burst, never start a backup', async t => {
  const h = harness(t);
  await h.invoke('state:get');
  const hooks = new Map(), timers = new Set();
  h.context.driveWindow = { hookWindowMessage: (id, fn) => hooks.set(id, fn), isDestroyed: () => false,
    webContents: { send: (channel, payload) => h.events.push({channel, payload}) } };
  h.context.setTimeout = fn => { timers.add(fn); return fn; };
  h.context.clearTimeout = fn => timers.delete(fn);
  vm.runInContext('watchDriveChanges(driveWindow)', h.context);
  const change = code => { const param = Buffer.alloc(8); param.writeUInt32LE(code); hooks.get(0x219)(param); };
  change(0x8001);
  assert.equal(timers.size, 0);
  for (const code of [0x8004, 0x8000]) {
    change(code); change(7);
    assert.equal(timers.size, 1);
    const [fn] = timers; timers.clear(); await fn();
    assert.equal(h.events.at(-1).channel, 'status:changed');
    assert.equal(h.events.at(-1).payload.driveChanged, true);
  }
  assert.ok(!h.calls.some(c => c.script === 'backup-engine.ps1'));
});
test('selecting an update channel never offers a lower version', async t => {
  const h = harness(t);
  const updater = Object.assign(new EventEmitter(), { allowDowngrade: false });
  // electron-updater enables downgrades on every channel assignment.
  Object.defineProperty(updater, 'channel', { set() { this.allowDowngrade = true; } });
  h.context.testUpdater = updater;
  vm.runInContext('app.isPackaged = true; autoUpdaterConfigured = true; autoUpdater = testUpdater;', h.context);
  for (const channel of ['beta', 'latest', 'beta']) {
    vm.runInContext(`configureAutoUpdates({ updates: { channel: '${channel}' } })`, h.context);
    assert.equal(updater.allowDowngrade, false);
  }
});
test('normal renderer null payload starts a manual backup without authorizing another drive', async t => {
  const h = harness(t);
  await h.invoke('backup:run', null);
  const worker = h.calls.find(c => c.script === 'backup-engine.ps1');
  assert.ok(worker.args.includes('-ManualBetaRun'));
  assert.ok(!worker.args.includes('-AllowNewDestination'));
});
test('status watcher uses cached v2 view without launching catalog or projecting legacy snapshots', async t => {
  const h = harness(t); await h.invoke('state:get'); const before = h.calls.length;
  vm.runInContext('syncExternalStatus({ publish: true })', h.context); assert.equal(h.calls.length, before);
  const state = await h.invoke('state:get'); assert.equal(state.status.recentSnapshots.length, 0); assert.equal(state.catalog.backupFormatVersion, 2);
});
test('legacy settings task installation is serialized before enrollment pause', async t => {
  const h = harness(t, false), hold = h.hold('install-scheduled-backup.ps1');
  const saving = h.invoke('config:save', { ...h.config, schedule: { enabled: true } }); await hold.started;
  const enrolling = h.invoke('beta:enroll-incremental', { destinationId: legacyId, confirmedManualTesting: true, confirmedLimitations: true });
  await new Promise(setImmediate); assert.equal(h.calls.some(c => c.script === 'manage-beta-test-tasks.ps1'), false);
  hold.release(); await saving; await enrolling;
  assert.equal(h.readConfig().destination.backupFormatVersion, 2);
});
test('legacy selection does not grant restore authority to forged v2 or missing snapshot IDs', async t => {
  const h = harness(t, false);
  for (const payload of [{ destinationId: id, backupFormatVersion: 2, snapshotName: '2026-10-19_01-00-00', jobId: 'one' }, { snapshotName: '../Latest', jobId: 'one' }]) {
    for (const action of ['restore:plan', 'restore:run']) await assert.rejects(async () => h.invoke(action, payload), /catalog|snapshot|destination|unsupported/i);
  }
  assert.equal(h.calls.filter(c => c.script === 'restore-snapshot.ps1').length, 0);
});
test('main worker boundary refuses manual integrity verification on v2', async t => {
  const h = harness(t); await assert.rejects(async () => vm.runInContext("runPowerShell('verify-backup-integrity.ps1')", h.context), /incremental|unsupported/i);
  assert.equal(h.calls.length, 0);
});
test('state response stays aligned when external selection changes during catalog inspection', async t => {
  const h = harness(t), hold = h.hold('inspect-backup-catalog.ps1');
  const pending = h.invoke('state:get'); await hold.started;
  fs.writeFileSync(h.configPath, JSON.stringify({ ...h.readConfig(), destination: h.legacy })); hold.release();
  const state = await pending; assert.equal(state.config.destination.id, legacyId); assert.equal(state.catalog.destinationId, legacyId);
});
test('actual delayed worker completion cannot overwrite externally changed selection', async t => {
  const h = harness(t), hold = h.hold('backup-engine.ps1');
  const pending = h.invoke('backup:run'); await hold.started;
  fs.writeFileSync(h.configPath, JSON.stringify({ ...h.readConfig(), destination: h.legacy }));
  const selected = await h.invoke('backups:refresh'); assert.equal(selected.catalog.destinationId, legacyId);
  hold.release(); const result = await pending;
  assert.equal(result.config.destination.id, legacyId); assert.equal(result.catalog.destinationId, legacyId); assert.equal(result.lastAttempt, null); assert.equal(result.activeOperation, null);
  assert.equal(h.events.some(e => e.channel === 'backup:progress' && e.payload.phase === 'complete'), false);
});
test('explicit legacy selection retains validated snapshot catalog and restore path', async t => {
  const h = harness(t, false), snapshotName = '2026-10-19_01-00-00';
  const snapshot = path.join(h.root, 'backups', 'snapshots', snapshotName); fs.mkdirSync(snapshot, { recursive: true });
  const index = path.join(snapshot, '.datasafe-integrity.jsonl'); fs.writeFileSync(index, '');
  const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const manifest = path.join(snapshot, '.datasafe-manifest.json');
  fs.writeFileSync(manifest, JSON.stringify({ formatVersion: 1, snapshotName, jobs: [{ id: 'one', name: 'Test source', type: 'folder' }], integrity: { indexFile: '.datasafe-integrity.jsonl', indexSha256: hash(index) } }));
  fs.writeFileSync(path.join(snapshot, '.datasafe-complete.json'), JSON.stringify({ formatVersion: 1, snapshotName, completedAt: '2026-10-19T01:00:00.000Z', manifestFile: '.datasafe-manifest.json', manifestSha256: hash(manifest), integrityIndexFile: '.datasafe-integrity.jsonl', integrityIndexSha256: hash(index) }));
  const state = await h.invoke('state:get'); assert.equal(state.catalog.schema, 'datasafe.app-catalog'); assert.equal(state.catalog.backupFormatVersion, 1); assert.equal(state.catalog.legacySnapshots[0].name, snapshotName);
  await h.invoke('restore:plan', { snapshotName, jobId: 'one' }); assert.equal(h.calls.filter(c => c.script === 'restore-snapshot.ps1').length, 1);
});
test('drive picker offers only a freshly matched incremental volume and always waits for selection',async t=>{
  const h=harness(t);
  h.config.destination.selectedPath='X:\\';
  fs.writeFileSync(h.configPath,JSON.stringify(h.config));
  const sender=vm.runInContext("dialog.showOpenDialog=async(_,options)=>{ globalThis.options=options; return {canceled:true} }; mainWindow={webContents:{isDestroyed:()=>false,mainFrame:{url:require('url').pathToFileURL(path.join(APP_ROOT,'index.html')).href}}}; mainWindow.webContents",h.context);
  const choose=()=>h.handlers.get('recovery:choose')({sender,senderFrame:sender.mainFrame});
  h.context.volumeId='volume-A';
  assert.equal((await choose()).canceled,true);
  assert.equal(h.context.options.defaultPath,'X:\\');
  h.context.volumeId='volume-B';
  assert.equal((await choose()).canceled,true);
  assert.equal(h.context.options.defaultPath,undefined);
  fs.unlinkSync(h.configPath);
  assert.equal((await choose()).canceled,true);
  assert.equal(h.context.options.defaultPath,undefined);
  assert.equal(fs.existsSync(h.configPath),false);
  assert.deepEqual(h.calls.map(c=>c.request),[{action:'volume',driveRoot:'X:\\'},{action:'volume',driveRoot:'X:\\'}]);
});
test('active guided operation excludes manual, scheduled and legacy operations',async t=>{
  const h=harness(t);
  const sender=vm.runInContext(`
    app.isPackaged=true;
    mainWindow={webContents:{isDestroyed:()=>false,mainFrame:{url:require('url').pathToFileURL(path.join(APP_ROOT,'index.html')).href}}};
    globalThis.started=[];
    backupController.tick=async()=>{started.push('scheduled');throw Error('stop')};
    backupService.runBackup=async()=>{started.push('manual');throw Error('stop')};
    assertLegacyAction=()=>{started.push('legacy');throw Error('stop')};
    globalThis.releasePicker=null;
    dialog.showOpenDialog=()=>new Promise(resolve=>{releasePicker=()=>resolve({canceled:true})});
    mainWindow.webContents`,h.context);
  const active=h.handlers.get('recovery:choose')({sender,senderFrame:sender.mainFrame});
  await new Promise(resolve=>setImmediate(resolve));
  const tasks=Promise.allSettled([h.invoke('backup:run'),h.context.scheduledTick('timer'),h.invoke('restore:run')]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([...h.context.started],[]);
  h.context.releasePicker();
  await active;
  await tasks;
  assert.deepEqual([...h.context.started],['manual','scheduled','legacy']);
});
const runId='ec23cf51-0a66-4f3d-84eb-365428c5b844';
test('application preload delivers only fixed activity payloads and unsubscribes',()=>{
  let api;
  const ipcRenderer=new EventEmitter();
  const contextBridge={exposeInMainWorld(_name,value){api=value;}};
  vm.runInNewContext(fs.readFileSync(path.join(path.dirname(mainPath),'preload.js'),'utf8'),
    {require:()=>({contextBridge,ipcRenderer})});
  const received=[];
  const unsubscribe=api.onApplicationProgress((...args)=>received.push(args));
  const send=payload=>ipcRenderer.emit('application:progress',{private:true},payload);
  const signal={runId,phase:'browsers'};
  send({...signal,extra:'PRIVATE'});
  send({...signal,phase:'PRIVATE'});
  send({...signal,runId:'PRIVATE'});
  send(signal);
  const count={runId,phase:'folders',foldersChecked:0};
  for (const foldersChecked of [-1,1.1,2**53,'9',null]) send({...count,foldersChecked});
  send({...count,phase:'mail'});
  send({...count,path:'PRIVATE'});
  send(count);
  const cumulative={...count,foldersChecked:250001}, expired={runId,phase:'expired'};
  send(cumulative);
  send(expired);
  send({...expired,foldersChecked:0});
  unsubscribe();
  send(signal);
  assert.deepEqual(received,[[signal],[count],[cumulative],[expired]]);
});

test('application IPC restricts scan and cancel to the live local main frame and fixed arguments',async t=>{
  const h=harness(t);
  const scan=h.handlers.get('application:scan'), cancel=h.handlers.get('application:cancel');
  assert.equal(typeof scan,'function');
  const sender=h.context.ownerFixture=new EventEmitter();
  const url=require('url').pathToFileURL(path.join(path.dirname(mainPath),'index.html')).href;
  Object.assign(sender,{isDestroyed:()=>sender.dead,mainFrame:{url}});
  vm.runInContext(`
    mainWindow=Object.assign(new ownerFixture.constructor(),{webContents:ownerFixture});
    watchApplicationOwner(mainWindow);
    writeLauncherLog=()=>{throw Error('unexpected launcher logging')};
  `,h.context);
  const event={sender,senderFrame:sender.mainFrame};
  for(const args of [[],['standard','extra'],[{}],['fast',runId],['deep',runId,{}],['standard',[runId]],['standard']])
    assert.equal((await scan(event,...args)).code,'invalid');
  sender.dead=true;
  assert.equal((await scan(event,'standard',runId)).code,'invalid');
  sender.dead=false;
  sender.mainFrame.url='file:///wrong.html';
  assert.equal((await scan(event,'standard',runId)).code,'invalid');
  sender.mainFrame.url=url;
  assert.equal(h.calls.length,0);
  const pending=scan(event,'deep',runId);
  const sent=[];
  event.senderFrame.send=(channel,data)=>sent.push([channel,{...data}]);
  h.calls[0].child.stderr.emit('data','mail\nfolders\nfolders:250000\n');
  const wrongFrame=[];
  sender.mainFrame={url,send:(...args)=>wrongFrame.push(args)};
  h.calls[0].child.stderr.emit('data','browsers\n');
  sender.mainFrame=event.senderFrame;
  assert.deepEqual(wrongFrame,[]);
  assert.deepEqual(sent,[['application:progress',{runId,phase:'mail'}],
    ['application:progress',{runId,phase:'folders'}],
    ['application:progress',{runId,phase:'folders',foldersChecked:250000}]]);
  const {exe,args,options,child}=h.calls[0];
  assert.equal(exe,path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'));
  assert.deepEqual([...args],['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
    path.join(path.dirname(mainPath),'windows','scan-applications.ps1'),'-Mode','deep','-ConfigPath',h.configPath]);
  assert.equal(options.windowsHide,true);
  assert.equal(options.shell,false);
  for(const bad of [{sender,senderFrame:{}},{sender:{...sender},senderFrame:sender.mainFrame}]) {
    assert.equal((await scan(bad,'deep',runId)).code,'invalid');
    assert.equal(await cancel(bad),false);
  }
  assert.equal(await cancel(event,{}),false);
  child.kill=()=>{ child.killed=true; return false; };
  assert.equal(await cancel(event),true);
  assert.equal(child.killed,true);
  assert.equal((await pending).code,'cancelled');
  const blocked=scan(event,'standard',runId);
  assert.equal(h.calls.length,1);
  assert.equal((await blocked).code,'busy');
  child.emit('close',1);
  const hidden=scan(event,'standard',runId);
  vm.runInContext("mainWindow.emit('close')",h.context);
  assert.equal(h.calls.at(-1).child.killed,true);
  assert.equal((await hidden).code,'cancelled');
  const paused=scan(event,'deep',runId);
  h.calls.at(-1).child.stderr.emit('data','paused\r\n');
  const apps=['chrome','edge','brave','firefox','opera','thunderbird','outlookClassic','outlookNew','outlookData']
    .map(id=>({id,installation:'unknown',groups:[]}));
  h.calls.at(-1).child.stdout.emit('data','PAUSED '+JSON.stringify({version:1,mode:'deep',partial:true,apps})+'\n');
  vm.runInContext("mainWindow.emit('close')",h.context);
  assert.equal((await paused).canContinue,true);
  assert.deepEqual(sent.at(-1),['application:progress',{runId,phase:'expired'}]);
  for(const reason of ['did-start-navigation','render-process-gone','destroyed']) {
    const run=scan(event,'standard',runId);
    sender.emit(reason);
    assert.equal((await run).code,'cancelled');
    assert.equal(h.calls.at(-1).child.killed,true);
  }
  assert.deepEqual(h.readConfig(),h.config);
  assert.equal(fs.readFileSync(path.join(h.root,'status.json'),'utf8'),'{}');
});

test('saving settings cancels pending application coverage',async t=>{
  const h=harness(t);
  const sender=vm.runInContext(`
    mainWindow={webContents:{isDestroyed:()=>false,mainFrame:{url:require('url').pathToFileURL(path.join(APP_ROOT,'index.html')).href}}};
    mainWindow.webContents`,h.context);
  const run=h.handlers.get('application:scan')({sender,senderFrame:sender.mainFrame},'standard',runId);
  vm.runInContext('writeJson(dataPaths().configPath,{jobs:[]})',h.context);
  assert.equal((await run).code,'cancelled');
  assert.equal(h.calls[0].child.killed,true);
  const probe=t.mock.method(fs,'lstatSync',()=>{throw Error('unexpected main process probe')});
  const again=h.handlers.get('application:scan')({sender,senderFrame:sender.mainFrame},'standard',runId);
  assert.equal(probe.mock.callCount(),0);
  const child=h.calls[1].child;
  child.emit('close',2); // Worker detected an external edit after discovery.
  assert.equal((await again).code,'cancelled');
  assert.equal(probe.mock.callCount(),0);
  probe.mock.restore();
});

test('recovery accepts only main app frame; shares backup queue and cleans up private requests without saving state',async t=>{
  const h=harness(t);
  const choose=h.handlers.get('recovery:choose');
  assert.equal(typeof choose,'function');
  const sender=vm.runInContext(`
    dialog.showOpenDialog=async()=>({filePaths:['X:\\\\']});
    mainWindow={webContents:{isDestroyed:()=>false,mainFrame:{url:require('url').pathToFileURL(path.join(APP_ROOT,'index.html')).href}}};
    mainWindow.webContents`,h.context);
  assert.equal((await choose({sender,senderFrame:{}})).ok,false);
  const event={sender,senderFrame:sender.mainFrame};
  assert.equal((await choose(event,{path:'X:'})).ok,false);
  const release=vm.runInContext('new Promise(resolve=>withMainBackupOperation(()=>new Promise(done=>resolve(done))))',h.context);
  const unlock=await release;
  const pending=choose(event);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.calls.length,0);
  unlock();
  assert.equal((await pending).ok,true);
  assert.equal(h.calls.length,1);
  const {request,file,args}=h.calls[0];
  assert.equal(request.action,'discover');
  assert.equal(path.basename(args[args.indexOf('-File')+1]),'guided-restore.ps1');
  assert.equal(fs.existsSync(file),false);
  assert.deepEqual(h.readConfig(),h.config);
  assert.equal(fs.readFileSync(path.join(h.root,'status.json'),'utf8'),'{}');
});
test('v2 tray does not treat raw worker or historical legacy status as confirmed success', async t => {
  const h = harness(t);
  const unverified = vm.runInContext("summarizeProtectionForTray(readJson(dataPaths().configPath), { lastBackupAt: new Date().toISOString(), lastBackupResult: 'success', lastBackupMessage: 'Unverified worker completion' })", h.context);
  assert.notEqual(unverified.level, 'good'); assert.match(unverified.message, /manual|catalog|incremental/i);
  const warning = vm.runInContext(`summarizeProtectionForTray(readJson(dataPaths().configPath), { appBackups: { '${id}': { lastAttempt: { outcome: 'committed-with-warning', message: 'Cleanup needs attention' }, lastCommitted: { transactionId: 'old', committedAt: null } } } })`, h.context);
  assert.equal(warning.level, 'warning'); assert.match(warning.message, /Cleanup/);
});
