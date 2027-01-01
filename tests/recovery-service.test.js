const test = require('node:test');
const assert = require('node:assert/strict');
const {createRecoveryService} = require('../recovery-service');

async function fixture() {
  const outputFolder = 'C:\\Local\\Recovered files';
  const calls = [], opens = [];
  const ports = {
    now: () => 0, queue: fn => fn(), pick: drive => drive ? 'X:\\' : 'C:\\Local',
    identify: () => 'identity', open: p => opens.push(p),
    worker(req) {
      calls.push(req);
      switch (req.action) {
        case 'discover': return {volumeId:'private',pcs:[{computerId:'private',authorityDigest:'private',state:'ready',name:'PC',issues:[]}]};
        case 'list': return {rows:[{key:'private',source:'Photos',relativePath:'',kind:'directory',available:true}],nextCursor:100};
        case 'plan': return {plan:{review:'private'},summary:{outputFolder,canRun:true,partialHistory:false,skipped:1,fileCount:1,bytes:5,freeBytes:10,issues:['missing']}};
        case 'run': return {outputFolder,outputIdentity:'identity',status:'incomplete',verified:1,failed:0,skipped:1,issues:['missing']};
      }
    }
  };
  const service = createRecoveryService(ports);
  const invoke = (method,p,sender=1) => service.invoke(sender, method,p);
  const d = await invoke('choose');
  const scope = {sessionId:d.sessionId,pcId:d.pcs[0].pcId,mode:'latest'};
  const page = await invoke('list',scope);
  const selection = {...scope,entryIds:[page.rows[0].entryId],allLatest:false};
  return {d,page,scope,selection,invoke,ports,calls,opens,service};
}
async function originalFixture() {
  const h=await fixture();
  h.selection.destinationMode='original';
  h.ports.originalContext=()=>({configPath:'C:\\private\\config.json',identityPath:'C:\\private\\incremental-computer-id.json'});
  const worker=h.ports.worker;
  const outputFolder='C:\\Photos';
  h.ports.worker=req=>{
    const out=worker(req);
    if(req.action==='plan' && req.originalContext){
      out.plan={...out.plan,driveRoot:req.driveRoot,targetParent:outputFolder,destinationMode:'original',
        originalContext:req.originalContext,selection:{computerId:req.computerId,group:req.group,all:false,keys:req.keys}};
      Object.assign(out.summary,{outputFolder,destinationMode:'original',destinationsTruncated:false,
        destinations:[{requested:'May\\Pic.jpg',actual:'May\\Pic (recovered).jpg'}]});
    }
    if(req.action==='run') out.outputFolder=outputFolder;
    return out;
  };
  return h;
}
test('original plans use only local context and confirmed private plans without a picker',async()=>{
  const {ports,invoke,calls,selection}=await originalFixture();
  ports.pick=()=>assert.fail('no picker');
  for(const bad of [{targetParent:'D:\\'},{originalContext:{}},{destinationMode:'replace'}])
    assert.equal((await invoke('review',{...selection,...bad})).ok,false);
  const review=await invoke('review',selection);
  assert.ok(review.reviewId);
  assert.equal(review.destinations[0].actual,'May\\Pic (recovered).jpg');
  assert.doesNotMatch(JSON.stringify(review),/private/);
  assert.deepEqual(calls.at(-1).originalContext,ports.originalContext());
  assert.ok(!Object.hasOwn(calls.at(-1),'targetParent'));
  const run={reviewId:review.reviewId,allowPartial:true};
  assert.equal((await invoke('run',{...run,plan:{}})).ok,false);
  assert.equal(calls.at(-1).action,'plan');
  assert.equal((await invoke('run',run)).outputFolder,'C:\\Photos');
  assert.equal(calls.at(-1).plan.review,'private');
});
test('original mapping passes bounded worker timestamps without private fields',async()=>{
  const {invoke,selection,ports}=await originalFixture();
  const worker=ports.worker;
  const date={createdUtc:'2026-07-20T05:10:00Z',localLabel:'2026-07-20 00-10-00 UTC-0500'};
  ports.worker=req=>{
    const out=worker(req);
    Object.assign(out.summary.destinations[0],date,{secret:'private'});
    return out;
  };
  const review=await invoke('review',selection);
  assert.deepEqual(review.destinations[0],{requested:'May\\Pic.jpg',actual:'May\\Pic (recovered).jpg',...date});
  date.localLabel='x'.repeat(1000);
  assert.ok(!(await invoke('review',selection)).reviewId);
});
test('original results retain the full reviewed skip name even when worker diagnostics are abbreviated',async()=>{
  const {invoke,selection,ports}=await originalFixture();
  const name='nested\\'.repeat(150)+'lost.jpg - Missing.';
  const worker=ports.worker;
  ports.worker=req=>{
    const out=worker(req);
    (out.summary || out).issues=[name];
    return out;
  };
  const {reviewId}=await invoke('review',selection);
  const result=await invoke('run',{reviewId,allowPartial:true});
  assert.deepEqual(result.issues,[name]);
});
test('original confirmation cannot outlive review, context, cancellation or a newer plan',async()=>{
  for(const change of ['expire','context','cancel','supersede']){
    const {ports,invoke,calls,selection}=await originalFixture();
    const {reviewId}=await invoke('review',selection);
    assert.ok(reviewId);
    if(change==='expire') ports.now=()=>300000;
    if(change==='context') ports.originalContext=()=>({configPath:'D:\\config.json'});
    if(change==='cancel') await invoke('cancel',{sessionId:selection.sessionId});
    if(change==='supersede') await invoke('review',{...selection,destinationMode:'separate'});
    assert.equal((await invoke('run',{reviewId,allowPartial:true})).ok,false);
    assert.ok(!calls.some(r=>r.action==='run'));
  }
});
test('replacement PC and all-latest cannot request original, even with valid IDs',async()=>{
  const {invoke,selection,calls}=await originalFixture();
  const request={...selection,mode:'newPC'};
  request.entryIds=[(await invoke('list',{sessionId:selection.sessionId,pcId:selection.pcId,mode:'newPC'})).rows[0].entryId];
  assert.equal((await invoke('review',request)).ok,false);
  assert.equal((await invoke('review',{...selection,allLatest:true,entryIds:[]})).ok,false);
  assert.equal(calls.at(-1).action,'list');
  assert.ok((await invoke('review',{...request,destinationMode:'separate'})).reviewId);
});
test('malformed, incomplete or unbounded previews cannot authorize original writes',async()=>{
  const {invoke,selection,ports}=await originalFixture();
  const worker=ports.worker;
  for(const bad of [{destinationsTruncated:true},{destinations:[]},{fileCount:2},{destinationMode:'separate'},
    {outputFolder:'C:\\Elsewhere'},{destinations:Array(101).fill({requested:'a',actual:'a'})},
    ...['..\\a','D:\\x','a\\..\\x','a:b','nested\\'.repeat(2400)+'x'].map(actual=>({destinations:[{requested:actual,actual}]}))]){
    ports.worker=req=>{
      const out=worker(req);
      Object.assign(out.summary,bad);
      return out;
    };
    assert.ok(!(await invoke('review',selection)).reviewId);
  }
  ports.worker=worker;
  assert.ok((await invoke('review',selection)).reviewId);
});
test('review preserves every long omission and withholds confirmation for incomplete or excessive lists',async()=>{
  const {invoke,ports,selection}=await fixture();
  const worker=ports.worker;
  const issues=Array.from({length:101},(_,i)=>'nested/'.repeat(170)+i+' - missing');
  ports.worker=req=>{
    const out=worker(req);
    Object.assign(out.summary,{skipped:101,issues});
    return out;
  };
  const review=await invoke('review',selection);
  assert.ok(review.reviewId);
  assert.deepEqual(review.issues,issues);
  issues.pop();
  assert.equal((await invoke('review',selection)).reviewId,null);
  issues.push('x'.repeat(524289));
  assert.equal((await invoke('review',selection)).reviewId,null);
});
test('switching to all latest on a new PC retires earlier selection IDs',async()=>{
  const {invoke,selection,calls}=await fixture();
  const all=await invoke('review',{...selection,mode:'newPC',entryIds:[],allLatest:true});
  assert.equal(all.ok,true);
  assert.equal(calls.at(-1).group,'latest');
  assert.deepEqual(calls.at(-1).keys,[]);
  assert.equal((await invoke('review',selection)).ok,false);
});
test('history roots navigate but cannot restore; progress is scoped to the consumed review',async()=>{
  const {invoke,scope,ports,service}=await fixture();
  const history={...scope,mode:'history'};
  const root=(await invoke('list',history)).rows[0];
  assert.equal(root.navigable,true);
  assert.equal(root.selectable,false);
  const selection={...history,entryIds:[root.entryId],allLatest:false};
  assert.equal((await invoke('review',selection)).ok,false);
  const worker=ports.worker;
  const events=[];
  ports.progress=(sender,e)=>events.push([sender,e]);
  ports.worker=(req,emit)=>{
    const out=worker(req);
    if(req.action==='list') Object.assign(out.rows[0],{key:'dated',relativePath:'images',version:'history'});
    if(req.action==='run'){
      assert.equal(service.isCopying(),true);
      emit({processed:1,total:1,verified:1,failed:0,path:'private'});
    }
    return out;
  };
  const child=(await invoke('list',{...history,parentId:root.entryId})).rows[0];
  assert.equal(child.selectable,true);
  const {reviewId}=await invoke('review',{...selection,entryIds:[child.entryId]});
  assert.equal((await invoke('run',{reviewId,allowPartial:true})).ok,true);
  assert.deepEqual(events,[[1,{reviewId,processed:1,total:1,verified:1,failed:0}]]);
  assert.equal(service.isCopying(),false);
});
test('authority remains private, scoped and invalidated on drive change',async()=>{
  const {d,page,scope,selection,invoke,calls} = await fixture();
  assert.doesNotMatch(JSON.stringify([d,page]),/private/);
  for(const bad of [{path:'C:\\'},{mode:'history'},{entryIds:['../file']},{allLatest:true}])
    assert.equal((await invoke('review',{...selection,...bad})).ok,false);
  assert.equal((await invoke('list',scope,2)).ok,false);
  assert.equal((await invoke('list',{...scope,query:'new',cursor:page.cursor})).ok,false);
  assert.equal(calls.length,2);
  await invoke('list',{...scope,parentId:selection.entryIds[0]});
  assert.equal(calls.at(-1).source,'Photos');
  await invoke('choose');
  assert.equal((await invoke('review',selection)).ok,false);
});
test('replacement before first identification cannot become the trusted output',async()=>{
  const {invoke,selection,ports,opens}=await fixture();
  const {reviewId}=await invoke('review',selection);
  ports.identify=()=> 'replacement';
  const result=await invoke('run',{reviewId,allowPartial:true});
  assert.equal(result.verified,1);
  assert.equal(result.resultId,null);
  assert.equal(Object.hasOwn(result,'outputIdentity'),false);
  assert.equal((await invoke('open',{resultId:null})).ok,false);
  assert.deepEqual(opens,[]);
});
test('only one confirmed copy; only unchanged result directory can open',async()=>{
  const {selection,invoke,calls,opens,ports} = await fixture();
  const review = await invoke('review',selection);
  assert.equal(review.partial,true);
  assert.equal(calls.at(-1).keys[0],'private');
  const run = {reviewId:review.reviewId,allowPartial:true};
  assert.equal((await invoke('run',{...run,allowPartial:false})).ok,false);
  assert.equal((await invoke('run',run,2)).ok,false);
  const [a,b] = await Promise.all([invoke('run',run),invoke('run',run)]);
  assert.equal(a.status,'incomplete');
  assert.equal(b.ok,false);
  assert.equal(calls.filter(c=>c.action==='run').length,1);
  await invoke('open',{resultId:a.resultId});
  ports.identify=()=> 'replaced';
  assert.equal((await invoke('open',{resultId:a.resultId})).ok,false);
  assert.deepEqual(opens,['C:\\Local\\Recovered files']);
});
test('queued confirmation rechecks expiry and navigation; active work is not idle',async()=>{
  for(const action of ['expire','cancel','navigate']){
    const {invoke,selection,scope,ports,calls,service}=await fixture();
    const {reviewId}=await invoke('review',selection);
    let resume;
    ports.queue=fn=>new Promise(resolve=>{resume=()=>resolve(fn())});
    const pending=invoke('run',{reviewId,allowPartial:true});
    if(action==='expire') ports.now=()=>301000;
    if(action==='cancel') await invoke('cancel',{sessionId:scope.sessionId});
    if(action==='navigate') service.invalidate(1);
    resume();
    assert.equal((await pending).ok,false);
    assert.equal(calls.at(-1).action,'plan');
  }
  const {invoke,scope,ports}=await fixture();
  const worker=ports.worker;
  ports.worker=req=>{ports.now=()=>1000000;return worker(req)};
  assert.equal((await invoke('list',scope)).ok,true);
  ports.now=()=>2000000;
  assert.equal((await invoke('list',scope)).ok,false);
});
test('picker cancellation and worker errors invalidate previous confirmation and redact paths',async()=>{
  const {invoke,selection,ports}=await fixture();
  const {reviewId}=await invoke('review',selection);
  ports.pick=()=>null;
  assert.equal((await invoke('review',selection)).canceled,true);
  assert.equal((await invoke('run',{reviewId,allowPartial:true})).ok,false);
  ports.pick=()=> 'X:\\';
  ports.worker=()=>{throw Error('secret')};
  const error=await invoke('choose');
  assert.equal(error.ok,false);
  assert.doesNotMatch(JSON.stringify(error),/secret/);
});
