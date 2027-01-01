const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { createBackupService, sourceFingerprint } = require('../backup-service');
const { createBackupController } = require('../backup-controller');

const schedule = { frequency: 'daily', time: '10:00' };
function fixture() {
  const config = { destination: { id: randomUUID(), volumeUniqueId:'volume', backupFormatVersion:2,
    manualBetaConfirmedAt:'2026-01-01T00:00:00.000Z' }, reminders:{ enabled:true }, jobs:[{ enabled:true, path:'A' }] };
  const repo = { computerId:randomUUID(), folderName:'PC', ownedByCurrentComputer:true, state:'committed',
    capabilities:{ manualBackup:true }, currentTransactionId:'old', currentManifestId:'hash' };
  const catalog = { destinationId:config.destination.id, currentComputerId:repo.computerId, repositories:[repo],
    warnings:[], connection:'connected', volumeMatch:true, lastKnown:false, state:'committed' };
  const f = { config, catalog, repo, state:null, calls:[], alerts:[], verified:true, now:new Date(2026,1,1,9).getTime() };
  const lastClean = { computerId:repo.computerId, folderName:'PC', operationId:randomUUID(), destinationId:config.destination.id,
    transactionId:'old', currentManifestId:'hash', volumeUniqueId:'volume', sourceFingerprint:sourceFingerprint(config),
    verifiedAt:new Date(f.now).toISOString() };
  f.status = { appBackups:{ [config.destination.id]:{lastClean,lastAttempt:{outcome:'committed',operationId:lastClean.operationId}} } };
  const ports = {
    now:()=>new Date(f.now), newId:randomUUID, publish:()=>{}, readConfig:()=>structuredClone(config),
    readStatus:()=>structuredClone(f.status), writeStatus:s=>{ f.status=s; },
    getVolumeIdentity:()=>({connected:true,volumeUniqueId:'volume'}),
    catalogReader:{ refresh:()=>structuredClone(catalog), peek:()=>structuredClone(catalog) },
    store:{ read:()=>structuredClone(f.state), write:s=>{ f.state=structuredClone(s); } },
    tasks:{ install:()=>{}, inspect:()=>({verified:f.verified}), remove:()=>{} },
    notify:h=>f.alerts.push(h),
    runWorker:r=>{
      f.calls.push([r,structuredClone(f.state)]);
      if (f.lost) throw Error('lost');
      if (!f.code) repo.currentTransactionId=randomUUID();
      return { ok:!f.code, data:{schema:'datasafe.app-backup-result',formatVersion:1,backupFormatVersion:2,
        operationId:r.operationId,destinationId:config.destination.id, outcome:f.code?'failed':'committed',
        failureCode:f.code||null,transactionId:f.code?null:repo.currentTransactionId,committedAt:null,
        verifiedAt:new Date(f.now).toISOString(),freshScan:!f.code,scanCounts:{sourceErrors:0},warnings:[] } };
    }
  };
  f.ports=ports;
  f.restart=()=>{
    ports.service=createBackupService(ports);
    f.c=createBackupController(ports);
    ports.authorizeScheduled=f.c.authorizeScheduled;
  };
  f.restart();
  f.due=async()=>{
    await f.c.enable((await f.c.review()).reviewId,schedule);
    f.now+=3600000;
  };
  return f;
}

async function replacing() {
  const f=fixture();
  f.config.destination.driveLetter='X';
  f.original=structuredClone(f.config.destination);
  f.ports.taskControl=()=>({confirmedPaused:true,tasks:[],warnings:[]});
  f.ports.writeConfig=c=>Object.assign(f.config,structuredClone(c));
  f.ports.getVolumeIdentity=()=>({connected:true,volumeUniqueId:f.volume});
  f.ports.inspectReplacement=c=>({
    volumeUniqueId:f.volume, label:'USB', segment:'PC', fileSystem:'NTFS',
    capacityBytes:1e10,freeBytes:8e9,requiredBytes:6e9,sourceDigest:'a'.repeat(64),
    catalog:{...f.catalog,schema:'datasafe.app-catalog',formatVersion:1,state:'empty',repositories:[],
      destinationId:c.destination.id,checkedAtUtc:new Date(f.now).toISOString()}
  });
  f.ports.catalogReader.refresh=c=>({...structuredClone(f.catalog),destinationId:c.destination.id,
    checkedAtUtc:new Date(f.now).toISOString(),backupFormatVersion:2,volumeMatch:c.destination.volumeUniqueId===f.volume});
  f.volume='volume';
  await f.due();
  f.volume='new';
  f.preview=async()=> (await f.ports.service.previewReplacement('X')).reviewId;
  f.confirm=async()=>f.c.confirmReplacement(await f.preview());
  f.manual=async()=>{ f.now+=1000; await f.ports.service.runBackup(); };
  return f;
}

for(const issue of ['swap','pause','task recreated','pending','stale','lost store']) {
  test('replacementCutoff rejects '+issue+' before selection',async()=>{
    const f=await replacing();
    const id=await f.preview();
    if(issue==='swap') f.ports.taskControl=()=>{ f.volume='other'; return {confirmedPaused:true}; };
    if(issue==='pause') f.ports.taskControl=()=>({confirmedPaused:false});
    if(issue==='task recreated') f.ports.taskControl=action=>action==='Pause' ? {confirmedPaused:true} :
      {tasks:[{absent:false,running:true}],warnings:[]};
    if(issue==='stale') f.now+=610000;
    const write=f.ports.store.write;
    if(issue==='lost store') f.ports.store.write=()=>{};
    if(issue==='pending'){
      const {journal,enrollment}=f.state;
      Object.assign(journal,{attempts:1,slotId:'2026-02-01T10:00',pending:{operationId:'op',priorTransactionId:'old',
        priorManifestId:'hash',configHash:'x',startedAt:new Date(f.now).toISOString()}});
      f.state.checksum=createHash('sha256').update(JSON.stringify([enrollment,journal])).digest('hex');
    }
    await assert.rejects(f.c.confirmReplacement(id));
    f.ports.store.write=write;
    assert.deepEqual(f.config.destination,f.original);
    await f.c.tick();
    assert.equal(f.calls.length,0);
  });
}

test('a timely single-use confirmation can finish two slow scans after expiry',async()=>{
  const f=await replacing();
  const id=await f.preview();
  const inspect=f.ports.inspectReplacement;
  let scans=0;
  f.ports.inspectReplacement=c=>{ scans++; f.now+=601000; return inspect(c); };
  await f.c.confirmReplacement(id);
  assert.equal(scans,2);
  assert.equal(f.config.destination.volumeUniqueId,'new');
  await assert.rejects(f.c.confirmReplacement(id));
});

test('replacementCutoff survives a crash between stores and explicit retry',async()=>{
  const f=await replacing();
  const write=f.ports.writeConfig;
  f.ports.writeConfig=()=>{throw Error('disk');};
  await assert.rejects(f.confirm());
  f.restart();
  f.volume='volume';
  assert.equal((await f.c.tick()).replacement.ready,false);
  assert.equal(f.calls.length,0);
  f.ports.writeConfig=write;
  f.volume='new';
  await f.confirm();
  await f.manual();
  assert.deepEqual((await f.c.reviewReplacementSchedule()).schedule,{...schedule,reminders:true});
});

test('replacementCutoff persists across first failure, dismissal, switch-back and stale consent',async()=>{
  const f=await replacing();
  await f.confirm();
  assert.ok(f.config.destination.manualBetaConfirmedAt);
  assert.deepEqual(f.config.knownDestinations.find(d=>d.id===f.original.id),f.original);
  f.code='failed';
  await f.manual();
  f.restart();
  await assert.rejects(f.c.reviewReplacementSchedule());
  f.code=null;
  await f.manual();
  f.restart();
  f.now+=86400000;
  assert.equal((await f.c.tick()).replacement.canReuse,true);
  const review=await f.c.reviewReplacementSchedule();
  f.volume='volume';
  await f.ports.service.saveConfig({...f.config,destination:f.original});
  await assert.rejects(f.c.resolveReplacement(review.reviewId,'reuse'));
  assert.equal((await f.c.tick()).enabled,false);
  assert.equal(f.calls.filter(([r])=>r.scheduledAppRun).length,0);
  await f.manual();
  const weekly={frequency:'weekly',dayOfWeek:'Tuesday',time:'08:45',reminders:false};
  const result=await f.c.resolveReplacement((await f.c.reviewReplacementSchedule()).reviewId,'edit',weekly);
  assert.equal(result.reminders,false);
  assert.equal(result.schedule.dayOfWeek,'Tuesday');
  assert.equal(result.slotId,null);
});

test('replacement with no proposal allows normal setup only after a fresh manual backup',async()=>{
  const f=await replacing();
  f.state=null;
  await f.confirm();
  await assert.rejects(f.c.review());
  await f.manual();
  assert.equal((await f.c.tick()).replacement.canReuse,false);
  await assert.rejects(f.c.reviewReplacementSchedule());
  await f.c.enable((await f.c.review()).reviewId,schedule);
  assert.equal((await f.c.tick()).enabled,true);
});

for (const reason of ['no proposal','changed sources','third drive']) {
  test('pending setup allows explicit Off without reuse: '+reason,async()=>{
    const f=await replacing();
    const third={...f.original,id:randomUUID(),volumeUniqueId:'third'};
    f.config.knownDestinations=[f.original,third];
    if(reason==='no proposal') f.state=null;
    await f.confirm();
    if(reason==='changed sources') f.config.jobs[0].path='other';
    if(reason==='third drive') {
      f.volume='third';
      await f.ports.service.saveConfig({...f.config,destination:third});
    }
    await assert.rejects(f.c.review());
    await f.manual();
    f.restart();
    const health=await f.c.tick();
    assert.equal(health.enabled,false);
    assert.equal(health.replacement.canReuse,false);
    await assert.rejects(f.c.reviewReplacementSchedule());
    await f.c.review();
    assert.equal(f.state.version,2);
    const off=await f.c.disable();
    assert.equal(off.replacement,undefined);
    assert.equal(off.enabled,false);
    assert.equal(f.calls.length,1);
    await f.c.review();
  });
}

test('replacement rejects stale committed catalog and preserves weekly reminders until explicit Off',async()=>{
  const f=await replacing();
  const weekly={frequency:'weekly',dayOfWeek:'Saturday',time:'09:14',reminders:false};
  f.volume='volume';
  await f.c.enable((await f.c.review()).reviewId,weekly);
  f.volume='new';
  await f.confirm();
  await f.manual();
  const refresh=f.ports.catalogReader.refresh;
  f.ports.catalogReader.refresh=c=>({...refresh(c),checkedAtUtc:new Date(f.now-5000).toISOString()});
  await assert.rejects(f.c.reviewReplacementSchedule());
  f.ports.catalogReader.refresh=refresh;
  const review=await f.c.reviewReplacementSchedule();
  assert.deepEqual(review.schedule,weekly);
  const result=await f.c.resolveReplacement(review.reviewId,'off');
  assert.equal(result.enabled,false);
  assert.equal(result.replacement,undefined);
  assert.equal(result.cleanupNeeded,false);
});

test('selection mutation during Windows task inspection cannot override pending state',async()=>{
  const f=await replacing();
  await f.confirm();
  await f.manual();
  const {reviewId}=await f.c.reviewReplacementSchedule();
  f.ports.tasks.inspect=()=>{f.config.jobs[0].path='B'; return {verified:true};};
  await assert.rejects(f.c.resolveReplacement(reviewId,'reuse'));
  assert.equal((await f.c.tick()).enabled,false);
});

test('replacement choices recheck durable evidence, task verification and cleanup',async()=>{
  const f=await replacing();
  await f.confirm();
  await f.manual();
  const review=()=>f.c.reviewReplacementSchedule();
  const id=(await review()).reviewId;
  const attempt=f.status.appBackups[f.config.destination.id].lastAttempt;
  attempt.scheduledBinding='scheduled';
  await assert.rejects(f.c.resolveReplacement(id,'reuse'));
  delete attempt.scheduledBinding;
  f.verified=false;
  await assert.rejects(f.c.resolveReplacement((await review()).reviewId,'reuse'));
  assert.equal((await f.c.tick()).enabled,false);
  f.ports.tasks.remove=()=>{throw Error('remove');};
  await assert.rejects(f.c.resolveReplacement((await review()).reviewId,'off'));
  f.restart();
  assert.equal((await f.c.tick()).cleanupNeeded,true);
});

async function unchanged() {
  const f=fixture();
  const saved=f.status.appBackups[f.config.destination.id];
  const committedAt=saved.lastClean.committedAt=f.repo.committedAt=new Date(f.now).toISOString();
  saved.lastCommitted={destinationId:f.config.destination.id,transactionId:'old',committedAt};
  f.ports.verifyUnchanged=true;
  f.catalog.backupFormatVersion=2;
  f.ports.catalogReader.refresh=()=>({...structuredClone(f.catalog),checkedAtUtc:new Date(f.now).toISOString()});
  f.ports.runWorker=r=>{
    f.calls.push(r);
    return {ok:true,data:{schema:'datasafe.app-backup-result',formatVersion:1,backupFormatVersion:2,
      operationId:r.operationId,destinationId:f.config.destination.id,outcome:'verified-unchanged',
      baseline:r.verifyBaseline,transactionId:'old',committedAt,verifiedAt:new Date(f.now).toISOString(),
      freshScan:true,fullTreeVerified:true,warnings:[],failureCode:null,recoveryAction:'none',copyBytes:0,
      scanCounts:{files:1,directories:1,unchanged:1,sourceErrors:0,added:0,moved:0,contentChanged:0,metadataChanged:0},
      bytesVerified:12,filesVerified:1,historyCounts:{previousVersions:0,deletedFiles:0}}};
  };
  f.restart();
  await f.due();
  return f;
}

for (const oldVolume of [true,false]) {
  test(`${oldVolume ? 'old volume at the same drive letter' : 'destination hash mismatch alone'} neither authorizes writes nor hides a manual check`,async()=>{
    const f=await unchanged();
    const {enrollment,journal}=f.state;
    if (oldVolume) enrollment.volumeUniqueId='old-volume';
    enrollment.destinationHash='old-destination';
    f.state.checksum=createHash('sha256').update(JSON.stringify([enrollment,journal])).digest('hex');
    await f.ports.service.runBackup();
    f.now+=86400000;
    const summary=await f.c.tick();
    assert.equal(f.calls.length,1);
    assert.equal(summary.scheduleMismatchOnly,true);
    assert.match(summary.action,/Settings/);
    f.verified=false;
    assert.ok(!(await f.c.getHealth()).scheduleMismatchOnly);
  });
}

for (const corrupt of ['missing proposal','null journal']) {
  test('restart fails closed on replacement with '+corrupt,async()=>{
    const f=await replacing();
    await f.confirm();
    if(corrupt==='missing proposal') delete f.state.replacement.proposal;
    else f.state.journal=null;
    f.restart();
    const result=await f.c.tick();
    assert.equal(result.checkFailed,true);
    assert.equal(result.enabled,false);
    assert.equal(f.calls.length,0);
  });
}

function staleHash(f) {
  const {enrollment,journal}=f.state;
  enrollment.destinationHash='previous';
  journal.receipts=['old'];
  f.state.checksum=createHash('sha256').update(JSON.stringify([enrollment,journal])).digest('hex');
}

test('untagged historical scheduled commit cannot qualify for pilot reuse after upgrade',async()=>{
  const f=await replacing();
  f.volume='volume';
  await f.c.tick();
  const attempt=f.status.appBackups[f.original.id].lastAttempt;
  assert.equal(attempt.outcome,'committed');
  delete attempt.scheduledBinding;
  delete attempt.manualRun;
  staleHash(f);
  f.restart();
  assert.ok(!(await f.c.getHealth()).replacement?.canReuse);
  await assert.rejects(f.c.reviewReplacementSchedule());
  await f.manual();
  assert.deepEqual((await f.c.reviewReplacementSchedule()).schedule,{...schedule,reminders:true});
});

test('pilot offers previous schedule after a changed-file manual commit',async()=>{
  const f=await replacing();
  f.volume='volume';
  staleHash(f);
  await f.manual();
  assert.equal(f.status.appBackups[f.original.id].lastAttempt.outcome,'committed');
  assert.equal((await f.c.getHealth()).replacement?.canReuse,true);
  assert.deepEqual((await f.c.reviewReplacementSchedule()).schedule,{...schedule,reminders:true});
});

test('pending switch-back with a verified no-change scan projects a confirmed check',async()=>{
  const f=await unchanged();
  Object.assign(f.catalog,{schema:'datasafe.app-catalog',formatVersion:1});
  f.ports.catalogReader.peek=f.ports.catalogReader.refresh;
  const replacement={previousId:f.config.destination.id,previousVolumeUniqueId:'volume',
    previousOperationId:f.status.appBackups[f.config.destination.id].lastClean.operationId,
    destinationId:randomUUID(),volumeUniqueId:'new',proposal:null,startedAt:new Date(f.now).toISOString()};
  f.state={version:2,replacement,checksum:createHash('sha256').update(JSON.stringify(replacement)).digest('hex')};
  f.now+=1000;
  const result=await f.ports.service.runBackup();
  const health=await f.c.getHealth();
  assert.equal(health.replacement.ready,true);
  const project=require('../backup-view').projectBackupView;
  // Public attempt fields exposed by the host instead of the private baseline.
  const {baseline,...attempt}=result.lastAttempt;
  const lastAttempt={...attempt,currentManifestId:baseline.currentManifestId,computerId:baseline.computerId};
  const payload={...result,lastAttempt,config:f.config,health,now:f.now};
  assert.equal(project(payload).unchanged,true);
  health.issues.push('partial');
  assert.equal(project(payload).unchanged,false);
});

test('pilot dismissal and subsequent overdue slot do not hide reuse',async()=>{
  const f=await unchanged();
  staleHash(f);
  await f.ports.service.runBackup();
  await f.c.reviewReplacementSchedule();
  f.now+=2*86400000+3600000;
  f.restart();
  const result=await f.c.tick();
  assert.ok(result.issues.includes('late'));
  assert.equal(result.replacement?.canReuse,true);
  assert.deepEqual((await f.c.reviewReplacementSchedule()).schedule,{...schedule,reminders:true});
  assert.equal(f.calls.length,1);
});

test('Settings resets old enrollment time and journal after destination hash alone changes',async()=>{
  const f=await unchanged();
  staleHash(f);
  await f.ports.service.runBackup();
  f.now+=2*86400000+3600000;
  await f.c.enable((await f.c.review()).reviewId,schedule);
  assert.equal(f.state.enrollment.enrolledAt,new Date(f.now).toISOString());
  assert.deepEqual(f.state.journal,{receipts:[]});
  await f.c.tick();
  assert.equal(f.calls.length,1);
});

test('pilot stale enrollment offers previous time only after manual check, without old catch-up',async()=>{
  const f=await unchanged();
  const {enrollment,journal}=f.state;
  enrollment.destinationHash='old';
  f.state.checksum=createHash('sha256').update(JSON.stringify([enrollment,journal])).digest('hex');
  await f.ports.service.runBackup();
  f.now+=86400000;
  const review=await f.c.reviewReplacementSchedule();
  assert.deepEqual(review.schedule,{...schedule,reminders:true});
  const result=await f.c.resolveReplacement(review.reviewId,'reuse');
  assert.equal(result.enabled,true);
  assert.equal(result.slotId,null);
  await f.c.tick();
  assert.equal(f.calls.length,1);
});

async function interruptedSettlement() {
  const f=await unchanged();
  const write=f.ports.store.write;
  f.ports.store.write=s=>{if (!s.journal.pending) throw Error('disk'); write(s);};
  await assert.rejects(f.c.tick(),/disk/);
  f.ports.store.write=write;
  assert.equal(f.status.appBackups[f.config.destination.id].lastAttempt.outcome,'verified-unchanged');
  return f;
}

test('durable scheduled verification settles once after restart and retains the original version',async()=>{
  const f=await interruptedSettlement();
  f.restart();
  const result=await f.c.tick();
  assert.equal(f.state.journal.pending,undefined);
  assert.equal(result.missed,false);
  assert.equal(result.lastSuccessAt,new Date(f.now).toISOString());
  assert.equal((await f.ports.service.getState()).lastCommitted.committedAt,new Date(f.now-3600000).toISOString());
  assert.equal((await f.c.review()).verifiedAt,result.lastSuccessAt);
  await f.c.tick();
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.alerts,[]);
});

for(const change of ['stale','future','format','creation time','missing time']) {
  test('restart retains pending verification on contradictory catalog: '+change,async()=>{
    const f=await interruptedSettlement();
    const refresh=f.ports.catalogReader.refresh;
    f.ports.catalogReader.refresh=()=>{
      const view=refresh();
      if(change==='stale') view.checkedAtUtc=new Date(f.now-1).toISOString();
      if(change==='future') view.checkedAtUtc=new Date(f.now+1).toISOString();
      if(change==='format') view.backupFormatVersion=1;
      if(change==='creation time') view.repositories[0].committedAt=new Date(f.now).toISOString();
      if(change==='missing time') delete view.checkedAtUtc;
      return view;
    };
    f.restart();
    assert.equal((await f.c.tick()).missed,true);
    assert.ok(f.state.journal.pending);
    f.ports.catalogReader.refresh=()=>({...refresh(),checkedAtUtc:new Date(f.now).toISOString().replace('Z','1234Z')});
    assert.equal((await f.c.tick()).missed,false);
    assert.equal(f.state.journal.pending,undefined);
    assert.equal(f.calls.length,1);
  });
}

test('missing, stale, manual or differently approved evidence leaves scheduled work missed',async()=>{
  for(const change of ['missing','operation','manifest','approval','config','manual','scan','attemptedAt','task']){
    const f=await interruptedSettlement();
    const saved=f.status.appBackups[f.config.destination.id];
    const {journal,enrollment}=f.state;
    if(change==='missing') delete saved.lastAttempt;
    if(change==='operation') saved.lastAttempt.operationId=saved.lastClean.operationId=randomUUID();
    if(change==='manifest') journal.pending.priorManifestId='other';
    if(change==='approval') enrollment.reminders=false;
    if(change==='config') f.config.reminders.enabled=false;
    if(change==='scan') saved.lastAttempt.fullTreeVerified=false;
    if(change==='attemptedAt') saved.lastAttempt.attemptedAt=new Date(f.now-1000).toISOString();
    if(change==='task') f.verified=false;
    if(change==='manual') {
      await f.ports.service.runBackup();
      journal.pending.operationId=f.status.appBackups[f.config.destination.id].lastAttempt.operationId;
    }
    f.state.checksum=createHash('sha256').update(JSON.stringify([enrollment,journal])).digest('hex');
    f.restart();
    const summary=await f.c.tick();
    assert.ok(f.state.journal.pending,change);
    assert.equal(summary.missed,true,change);
    assert.ok(summary.issues.includes('interrupted'),change);
  }
});

test('cached verification cannot authorize review after durable evidence disappears',async()=>{
  const f=await unchanged();
  assert.equal((await f.c.tick()).missed,false);
  delete f.status.appBackups[f.config.destination.id].lastAttempt;
  await assert.rejects(f.c.review(),/verified manual/);
  assert.equal((await f.c.getHealth()).lastSuccessAt,null);
});

test('failed verification persistence never settles the scheduled intent',async()=>{
  const f=await unchanged();
  f.ports.writeStatus=()=>{throw Error('disk');};
  await assert.rejects(f.c.tick(),/disk/);
  f.restart();
  assert.equal((await f.c.tick()).missed,true);
  assert.ok(f.state.journal.pending);
});

test('Windows 09:20 is due at 15:20Z even when Electron disagrees; a missed run catches up once', async()=>{
  const f=fixture();
  f.now=Date.parse('2026-12-18T15:11:37Z');
  const clock={dueAt:Date.parse('2026-12-18T15:20:00Z'),slotId:null,dueOffset:-360};
  f.ports.tasks.inspect=({after}={})=>({verified:true,calendar:after>=clock.dueAt ?
    {dueAt:clock.dueAt+86400000,slotId:null,dueOffset:-360}:clock});
  await f.c.enable((await f.c.review()).reviewId,{frequency:'daily',time:'09:20',reminders:false});
  f.now=clock.dueAt-1000;
  assert.equal((await f.c.tick()).dueAt,'2026-12-18T15:20:00.000Z');
  assert.equal(f.calls.length,0);
  clock.slotId='2026-12-18T09:20';
  f.now+=151000;
  f.catalog.connection='disconnected';
  const missed=await f.c.tick();
  assert.equal(missed.missed,true);
  assert.equal(f.calls.length,0);
  assert.equal(f.alerts.length,0);
  f.catalog.connection='connected';
  f.restart();
  assert.equal((await f.c.tick()).missed,false);
  await f.c.tick();
  assert.equal(f.calls.length,1);
  assert.equal(f.state.journal.slotId,'2026-12-18T09:20');
});

test('queued dispatch rechecks Windows time if the zone changed',async()=>{
  const f=fixture();
  await f.due();
  const later=f.now+3600000;
  let reads=0;
  f.ports.tasks.inspect=({after})=>({verified:true,calendar:++reads===1 ?
    {dueAt:f.now,slotId:'2026-02-01T10:00',dueOffset:0} :
    {dueAt:after>=later?later+86400000:later,slotId:f.now>=later?'2026-02-01T10:00':null,dueOffset:-60}});
  await f.c.tick();
  assert.equal(f.calls.length,0);
  f.now=later;
  f.restart();
  await f.c.tick();
  assert.equal(f.calls.length,1);
});

test('inspection rejection replaces cached health, blocks writes and deduplicates until recovery',async()=>{
  const f=fixture();
  await f.due();
  const refresh=f.ports.catalogReader.refresh;
  f.ports.catalogReader.refresh=async()=>{throw Error('SECRET');};
  const issue=await f.c.tick();
  assert.ok(issue.issues.includes('integrity'));
  assert.equal((await f.ports.service.getState()).catalog.state,'invalid');
  f.restart();
  await f.c.tick();
  assert.equal(f.calls.length,0);
  assert.equal(f.alerts.length,1);
  assert.doesNotMatch(JSON.stringify(f.alerts),/SECRET/);
  f.ports.catalogReader.refresh=refresh;
  assert.equal((await f.c.tick()).level,'info');
  assert.equal(f.calls.length,1);
});

async function blockedRepeat(reminders=false) {
  const f=fixture();
  await f.c.enable((await f.c.review()).reviewId,{...schedule,time:'18:37',reminders});
  f.now=new Date(2026,1,1,18,37).getTime();
  f.catalog.connection='disconnected';
  return f;
}

for(const reminders of [false,true]) {
  test('blockedRepeat: 18:37, 18:52, 19:07 and later slots; reminders='+reminders,async()=>{
    const f=await blockedRepeat(reminders);
    const dueAt=new Date(f.now).toISOString();
    const lastVerifiedAt=f.status.appBackups[f.config.destination.id].lastClean.verifiedAt;
    for(const offset of [0,15,30,1440,4320]){
      f.now=Date.parse(dueAt)+offset*60000;
      f.restart();
      const expected=offset<30?null:{reason:'offline',dueAt,lastVerifiedAt};
      assert.deepEqual((await f.c.tick()).overdueIncident,expected);
      assert.deepEqual((await f.c.getHealth()).overdueIncident,expected);
      assert.equal(f.alerts.length,Number(reminders||offset>=30));
      assert.equal(f.calls.length,0);
      assert.deepEqual(Object.keys(f.state.journal),['receipts']);
    }
    assert.equal(f.alerts[0].overdueIncident?.dueAt,reminders?undefined:dueAt);
    f.catalog.connection='connected';
    assert.ok((await f.c.getHealth()).overdueIncident);
    f.code='access';
    assert.equal((await f.c.tick()).overdueIncident.reason,'access');
    assert.equal(f.alerts.length,2);
    assert.equal(f.alerts[1].overdueIncident,null);
    assert.equal(f.calls.length,1);
    assert.equal((await f.c.disable()).overdueIncident,null);
  });
}

test('blockedRepeat: access failure on the 19:07 reconnect keeps its urgent action',async()=>{
  const f=await blockedRepeat();
  const dueAt=new Date(f.now).toISOString();
  await f.c.tick();
  f.now+=900000;
  await f.c.tick();
  assert.equal(f.alerts.length,0);
  f.now+=900000;
  f.catalog.connection='connected';
  f.code='access';
  const result=await f.c.tick();
  assert.equal(result.overdueIncident.reason,'access');
  assert.equal(result.overdueIncident.dueAt,dueAt);
  assert.equal(f.alerts.length,1);
  assert.equal(f.alerts[0].overdueIncident,null);
  assert.equal(f.alerts[0].title,'Access denied');
  assert.match(f.alerts[0].action,/permission/);
  f.restart();
  f.now+=900000;
  assert.deepEqual((await f.c.tick()).overdueIncident,result.overdueIncident);
  assert.equal(f.alerts.length,1);
  assert.equal(f.calls.length,1);
});

test('blockedRepeat: accepted alert remains consumed if Windows revises the due instant',async()=>{
  const f=await blockedRepeat(true);
  const due=f.now;
  await f.c.tick();
  f.now+=3600000;
  f.ports.tasks.inspect=()=>({verified:true,calendar:{dueAt:due+1800000,dueOffset:0,slotId:'2026-02-01T18:37'}});
  f.restart();
  assert.equal((await f.c.tick()).overdueIncident.dueAt,new Date(due).toISOString());
  assert.equal(f.alerts.length,1);
});

test('blockedRepeat: delayed wake, rejected reminder and rejected escalation persist across restart',async()=>{
  const f=await blockedRepeat(true);
  f.now+=3600000;
  f.ports.notify=h=>{f.alerts.push(h);return false;};
  assert.equal((await f.c.tick()).overdueIncident,null);
  f.restart();
  assert.equal((await f.c.getHealth()).overdueIncident,null);
  f.now+=900000;
  await f.c.tick();
  f.restart();
  f.now+=86400000;
  assert.ok((await f.c.tick()).overdueIncident);
  assert.deepEqual(f.alerts.map(h=>Boolean(h.overdueIncident)),[false,true]);
});

test('blockedRepeat: no stale incident for a changed source, destination or schedule',async()=>{
  const f=await blockedRepeat();
  await f.c.tick();
  f.now+=1800000;
  assert.ok((await f.c.tick()).overdueIncident);
  f.config.jobs[0].path='B';
  assert.equal((await f.c.tick()).overdueIncident,null);
  f.config.jobs[0].path='A';
  f.config.destination.volumeUniqueId='new';
  assert.equal((await f.c.tick()).overdueIncident,null);
  f.config.destination.volumeUniqueId='volume';
  f.catalog.connection='connected';
  assert.equal((await f.c.enable((await f.c.review()).reviewId,schedule)).overdueIncident,null);
  assert.equal(f.calls.length,0);
});

test('blockedRepeat: early recovery, recurrence and verified unchanged catch-up',async()=>{
  const f=await unchanged();
  for(const minutes of [15,30]){
    f.catalog.connection='disconnected';
    assert.equal((await f.c.tick()).overdueIncident,null);
    f.now+=minutes*60000;
    assert.equal(Boolean((await f.c.tick()).overdueIncident),minutes===30);
    f.catalog.connection='connected';
    assert.equal((await f.c.tick()).overdueIncident,null);
    f.now=Date.parse((await f.c.getHealth()).dueAt);
  }
  assert.equal(f.calls.length,2);
  assert.equal(f.alerts.length,2);
});

test('incremental reminder consent survives restart independently of paused legacy tasks',async()=>{
  for(const reminders of [true,false]){
    const f=fixture();
    f.config.reminders.enabled=false;
    await f.c.enable((await f.c.review()).reviewId,{...schedule, reminders});
    f.restart(); f.catalog.connection='disconnected'; f.now+=7200000;
    const result=await f.c.tick();
    assert.equal(f.alerts.length,Number(reminders));
    assert.equal(result.reminders,reminders);
    assert.equal(f.config.reminders.enabled,false);
  }
});

test('reviewing reminder choices cannot move an already missed due date',async()=>{
  const f=fixture(); await f.due();
  f.now+=86400000;
  const before=await f.c.getHealth();
  const after=await f.c.enable((await f.c.review()).reviewId,{...schedule,reminders:false});
  assert.equal(after.dueAt,before.dueAt);
  assert.equal(after.reminders,false);
});

test('dashboard progress uses the last verified checker without launching more inspections',async()=>{
  const f=fixture(); await f.due();
  const projection=await f.ports.service.getState();
  let inspections=0;
  f.ports.tasks.inspect=()=>{ inspections++; return {verified:true}; };
  projection.activeOperation={operationId:'running'};
  for(let i=0;i<3;i++) {
    const health=await f.c.getHealth(projection);
    assert.ok(!health.issues.includes('setup'));
  }
  assert.equal(inspections,0);
  await f.c.getHealth();
  assert.equal(inspections,1);
});

test('manual mode does not inspect tasks, dispatch, save receipts or notify',async()=>{
  const f=fixture();
  f.ports.tasks.inspect=()=>assert.fail();
  f.now+=30*86400000;
  assert.deepEqual((await f.c.tick()).issues,['manual']);
  assert.equal(f.calls.length,0); assert.equal(f.alerts.length,0); assert.equal(f.state,null);
});

test('undelivered alert is retried after restart, then deduplicated',async()=>{
  for(const failure of [()=>false,()=>{throw Error('toast');}]){
    const f=fixture(); await f.due(); f.catalog.connection='disconnected';
    const notify=f.ports.notify; f.ports.notify=failure;
    await f.c.tick().catch(()=>{});
    f.ports.notify=notify; f.restart(); await f.c.tick(); await f.c.tick();
    assert.equal(f.alerts.length,1); assert.equal(f.calls.length,0);
  }
});

test('missing pending record after lost worker is corrupt and cannot replay',async()=>{
  const f=fixture(); await f.due(); f.lost=true; await f.c.tick();
  delete f.state.journal.pending;
  const record=f.status.appBackups[f.config.destination.id];
  record.lastAttempt={operationId:record.lastClean.operationId,outcome:'committed'}; // process lost before status save
  f.restart(); f.now+=86400000;
  assert.ok((await f.c.tick()).issues.includes('setup'));
  assert.equal(f.calls.length,1);
});

test('consent is single use, expires and requires verified task and unchanged selection',async()=>{
  for (const change of [f=>f.config.jobs[0].path='B', f=>f.now+=3600000, f=>f.verified=false,
    f=>f.config.destination.label='other', f=>f.catalog.volumeMatch=false, f=>f.repo.folderName='unknown']) {
    const f=fixture(), {reviewId}=await f.c.review();
    change(f);
    await assert.rejects(f.c.enable(reviewId,schedule));
    await assert.rejects(f.c.enable(reviewId,schedule));
    assert.equal(f.state,null);
  }
});

test('superseded refresh must not authorize dispatch from a cached catalog',async()=>{
  const f=fixture(); await f.due();
  f.ports.catalogReader.refresh=()=>null;
  await f.c.tick();
  assert.equal(f.calls.length,0);
});

test('no dispatch without fresh valid enrollment, task and repository',async()=>{
  for (const change of [f=>f.state=null,f=>f.state.journal=null,f=>f.config.jobs[0].path='B',
    f=>f.verified=false,f=>f.repo.capabilities.manualBackup=false,f=>f.catalog.repositories=[],
    f=>f.repo.currentTransactionId='unknown', f=>f.catalog.volumeMatch=false]) {
    const f=fixture(); await f.due(); change(f);
    await f.c.tick();
    assert.equal(f.calls.length,0);
  }
});

test('coalesced wakes commit intent before scheduled-only launch and revoke before removal',async()=>{
  const f=fixture(); await f.due(); f.now+=86400000*5;
  const worker=f.ports.runWorker;
  f.ports.runWorker=r=>{
    const response=worker(r);
    response.data.manualRun=true;
    return response;
  };
  await Promise.all([f.c.tick(),f.c.tick()]);
  assert.equal(f.status.appBackups[f.config.destination.id].lastAttempt.manualRun,false);
  f.restart(); await f.c.tick();
  assert.equal(f.calls.length,1);
  const [[r,state]]=f.calls;
  assert.equal(r.scheduledAppRun,true); assert.ok(!r.manualBetaRun && !r.allowNewDestination);
  assert.equal(state.journal.pending.operationId,r.operationId);
  assert.equal(r.scheduledIntentHash,require('node:crypto').createHash('sha256').update(JSON.stringify(state)).digest('hex'));
  assert.equal(state.journal.pending.priorTransactionId,'old');
  assert.equal(state.journal.slotId,'2026-02-06T10:00');
  assert.equal((await f.c.getHealth()).lastSuccessAt,new Date(f.now).toISOString());
  assert.equal(f.alerts.length,0);
  f.ports.tasks.remove=()=>{throw Error('cannot remove');};
  await assert.rejects(f.c.disable());
  f.now+=86400000; await f.c.tick(); assert.equal(f.calls.length,1);
});

test('failed removal survives a restart without consent and can be explicitly retried',async()=>{
  const f=fixture(); await f.due();
  let removes=0;
  f.ports.tasks.remove=()=>{
    assert.equal(f.state.enrollment,null);
    if(++removes===1) throw Error('cannot remove');
  };
  await assert.rejects(f.c.disable());
  f.restart();
  const health=await f.c.tick();
  assert.equal(health.enabled,false);
  assert.equal(health.cleanupNeeded,true);
  assert.match(health.action,/retry/i);
  assert.equal(f.calls.length,0);
  assert.equal(removes,1);
  await f.c.disable();
  f.restart();
  assert.equal((await f.c.getHealth()).cleanupNeeded,false);
  assert.equal(removes,2);
});

test('interrupted intent write and changed queued configuration cannot launch',async()=>{
  for(const fail of [true,false]){
    const f=fixture(); await f.due();
    const write=f.ports.store.write;
    f.ports.store.write=s=>{
      if(fail) throw Error('disk');
      write(s); f.config.jobs[0].path='different';
    };
    if(fail) await assert.rejects(f.c.tick()); else await f.c.tick();
    assert.equal(f.calls.length,0);
  }
});

test('ambiguous lost worker remains interrupted through restart and later slots',async()=>{
  const f=fixture(); await f.due(); f.lost=true;
  await f.c.tick(); f.restart(); f.now+=86400000; await f.c.tick();
  assert.ok((await f.c.getHealth()).issues.includes('interrupted'));
  assert.equal(f.calls.length,1);
});

test('an unrelated older clean record cannot resolve pending intent',async()=>{
  const f=fixture(); await f.due(); f.lost=true; await f.c.tick();
  const record=f.status.appBackups[f.config.destination.id];
  record.lastClean.transactionId=f.repo.currentTransactionId='different';
  record.lastAttempt={operationId:record.lastClean.operationId,outcome:'committed'};
  f.restart();
  assert.ok((await f.c.tick()).issues.includes('interrupted'));
  assert.ok(f.state.journal.pending);
});

test('only a new matching verified catalog commit reconciles a lost journal completion',async()=>{
  const f=fixture(); await f.due();
  const write=f.ports.store.write;
  f.ports.store.write=s=>{ if(!s.journal.pending) throw Error('disk'); write(s); };
  await assert.rejects(f.c.tick()); f.ports.store.write=write; f.restart();
  f.catalog.state='recovery-required'; await f.c.tick(); assert.ok(f.state.journal.pending);
  f.catalog.state='committed'; await f.c.tick(); assert.ok(!f.state.journal.pending);
  assert.equal(f.calls.length,1);
});

test('access and low-space stay blocked, notified once; transient retries at +15 and +60 only',async()=>{
  for(const code of ['access','low-space','transient']){
    const f=fixture(); await f.due(); f.code=code;
    const start=f.now;
    for(const minutes of [0,14,15,59,60,120]){
      f.now=start+minutes*60000; f.restart(); await f.c.tick();
      assert.equal(f.calls.length,code==='transient'?1+Number(minutes>=15)+Number(minutes>=60):1);
    }
    assert.equal(f.alerts.length,1);
    if(code!=='transient') assert.ok((await f.c.getHealth()).issues.includes(code));
  }
});
