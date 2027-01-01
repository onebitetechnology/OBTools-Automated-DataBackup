'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const settle = () => new Promise(setImmediate);
const row = {entryId:'a',source:'Docs',relativePath:'<img>.txt',kind:'file',version:'deleted',
  size:42,available:true,localLabel:'2026-10-03 11:15',navigable:false,selectable:true};
const review = {ok:true, reviewId:'review',outputFolder:'C:\\Recovered files',fileCount:1,
  bytes:42,freeBytes:4294967296,skipped:1,partial:true,canRun:true,issues:['bad.txt missing']};

class Node {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.listeners = {};
    this.textContent = '';
    this.value = '';
    this.dataset = {};
    this.classList = {add(){}, remove(){}, toggle(){}};
  }
  set innerHTML(_) { assert.fail('untrusted markup'); }
  addEventListener(k, fn) { this.listeners[k] = fn; }
  setAttribute(k,v) { this[k] = v; }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.append(node); return node; }
  replaceChildren(...nodes) { this.children = nodes; }
  showModal() { this.open = true; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return new Node(); }
  close() { this.open = false; }
  focus() { this.focused = true; if (this.owner) this.owner.activeElement = this; }
  fire(k, props={}) { this.listeners[k]?.({preventDefault(){},target:this,...props}); }
  click() { if (!this.disabled) this.fire('click'); }
  get nodes() { return [this,...this.children.flatMap(n=>n.nodes)]; }
}

function fixture(overrides={}, app=false) {
  const nodes = new Map([...read('index.html').matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Node(m[1])]));
  const document = {getElementById:id=>nodes.get(id),createElement:tag=>new Node(tag),
    body:new Node(),querySelectorAll:()=>[],addEventListener(){}};
  for (const node of nodes.values()) node.owner = document;
  const calls = [];
  const desktop = {
    getState:()=>new Promise(()=>{}),
    chooseRecoveryDrive:async()=>({ok:true,sessionId:'session',pcs:['1','2'].map(pcId=>({
      pcId,name:'Office',state:'ready',localLabel:'Yesterday',issues:[]}))}),
    cancelRecovery:async p=>calls.push(p),
    listRecovery:async p=>{calls.push(p);return {ok:true,rows:[row],cursor:null};},
    reviewRecovery:async p=>{calls.push(p);return review;},
    onRecoveryProgress:fn=>{desktop.progress=fn;return ()=>{};},
    openRecoveredFolder:async p=>{calls.push(p);return {ok:true};},
    ...overrides
  };
  if (app) {
    const context = vm.createContext({window:{onebiteDesktop:desktop},document,console,setTimeout(){},setInterval(){}});
    for (const m of read('index.html').matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(m[1]),context);
  } else require('../recovery-view').createRecoveryView({document,desktop,getHelp:()=>calls.push('help')}).open();
  const dialog = nodes.get('recovery-dialog');
  const all = () => dialog.nodes;
  const find = label => all().find(n=>n.textContent===label);
  const click = async label => { assert.ok(find(label),label); find(label).click(); await settle(); };
  const check = (i=0) => {
    const box=all().filter(n=>n.type==='checkbox')[i];
    box.checked=true; box.fire('change');
  };
  const text = () => all().map(n=>n.textContent).join(' ');
  const escape = () => dialog.fire('cancel');
  return {calls,desktop,dialog,all,find,click,check,text,nodes,escape};
}

async function destinationChoice(h) {
  await h.click('Restore files or folders');
  await h.click('Office · PC 1 · Yesterday');
  h.check();
  await h.click('Choose destination');
}

test('original previews Keep both before confirmation and shows actual saved names afterwards',async()=>{
  const h=fixture({
    reviewRecovery:async p=>{
      h.calls.push(p);
      return {...review,destinationMode:'original',outputFolder:'C:\\Docs',partial:false,skipped:0,issues:[],
        destinations:[{requested:'a.txt',actual:'a (recovered).txt'}]};
    },
    runRecovery:async p=>{
      h.calls.push(p);
      return {ok:true,status:'complete',verified:1,failed:0,skipped:0,issues:[]};
    }
  });
  await destinationChoice(h);
  assert.ok(h.find('Another location'));
  await h.click('Original location');
  assert.equal(h.calls.at(-1).destinationMode,'original');
  assert.match(h.text(),/Keep both.*C:\\Docs.*a \(recovered\).txt/);
  assert.ok(!h.calls.some(p=>p.reviewId));
  await h.click('Restore');
  assert.deepEqual(h.calls.at(-1),{reviewId:'review',allowPartial:false});
  assert.match(h.text(),/Restore complete.*C:\\Docs.*a \(recovered\).txt/);
});

test('reverse selection preserves each Windows-local date beside its assigned name through completion',async()=>{
  const older={createdUtc:'2026-07-20T05:10:00Z',localLabel:'2026-07-20 00-10-00 UTC-0500'};
  const newer={createdUtc:'2026-12-20T17:10:00Z',localLabel:'2026-12-20 11-10-00 UTC-0600'};
  const requested='a.txt';
  const h=fixture({
    listRecovery:async()=>({ok:true,rows:[newer,older].map((date,i)=>({...row,...date,relativePath:requested,entryId:String(i)}))}),
    reviewRecovery:async p=>{
      h.calls.push(p);
      return {...review,destinationMode:'original',fileCount:2,partial:false,skipped:0,issues:[],
        destinations:[{requested,...newer,actual:'a (recovered).txt'},{requested,...older,actual:'a (recovered 2).txt'}]};
    },
    runRecovery:async()=>({ok:true,status:'complete',verified:2,failed:0,skipped:0,issues:[]})
  });
  await h.click('Recover an earlier version');
  await h.click('Office · PC 1 · Yesterday');
  h.check(1);
  h.check(0);
  await h.click('Choose destination');
  await h.click('Original location');
  assert.deepEqual(h.calls.at(-1).entryIds,['1','0']);
  function checkNames() {
    const names=h.all().filter(n=>n.tag==='li').map(n=>n.textContent);
    assert.match(names[0],/December 20, 2026 at 11:10 AM.*a \(recovered\).txt/);
    assert.match(names[1],/July 20, 2026 at 12:10 AM.*a \(recovered 2\).txt/);
  }
  checkNames();
  await h.click('Restore');
  assert.ok(h.find('Restore complete'));
  checkNames();
});

test('unverified original offers separate recovery without losing selection',async()=>{
  const h=fixture({reviewRecovery:async p=>{
    h.calls.push(p);
    return p.destinationMode==='original' ? {ok:false,code:'unavailable'} : review;
  }});
  await destinationChoice(h);
  await h.click('Original location');
  assert.match(h.text(),/verify/i);
  assert.ok(!h.find('Restore'));
  await h.click('Another location');
  assert.deepEqual(h.calls.at(-1).entryIds,['a']);
  assert.match(h.text(),/Recovered files/);
});

test('dashboard and Settings open before any saved setup loads; Escape closes and restores focus',()=>{
  const h=fixture({},true);
  for(const id of ['open-restore','settings-recovery']){
    h.nodes.get(id).focus();
    h.nodes.get(id).click();
    h.nodes.get(id).focused=false;
    assert.equal(h.dialog?.open,true);
    assert.ok(h.all().some(n=>n.focused));
    h.escape();
    assert.equal(h.dialog.open,false);
    assert.equal(h.nodes.get(id).focused,true);
  }
});

test('Windows offsets override the renderer per backup in computer, history, search and review labels',async t=>{
  const previous = process.env.TZ;
  process.env.TZ = 'America/Phoenix'; // Renderer UTC-0700 year-round.
  t.after(()=>{ if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  const winter = {createdUtc:'2026-12-20T17:10:00Z',localLabel:'2026-12-20 11-10-00 UTC-0600'};
  const summer = {createdUtc:'2026-07-20T05:10:00Z',localLabel:'2026-07-20 00-10-00 UTC-0500'};
  const h=fixture({
    chooseRecoveryDrive:async()=>({ok:true,sessionId:'session',pcs:[{pcId:'1',name:'Office',state:'ready',issues:[],...winter}]}),
    listRecovery:async()=>({ok:true,rows:[{...row,...summer}]})
  });
  await h.click('Recover an earlier version');
  assert.match(h.text(),/11:10 AM/);
  await h.click('Office · December 20, 2026 at 11:10 AM');
  assert.match(h.text(),/July 20, 2026 at 12:10 AM/);
  h.all().find(n=>n.type==='search').value='txt';
  await h.click('Search');
  assert.match(h.text(),/July 20, 2026 at 12:10 AM/);
  h.check();
  await h.click('Choose destination');
  await h.click('Another location');
  assert.match(h.text(),/July 20, 2026 at 12:10 AM/);
});

test('missing and invalid Windows offsets fall back to labeled UTC',async()=>{
  const createdUtc='2026-12-18T09:52:45Z';
  const labels=[undefined,'2026-12-18 09-52-45 UTC+1401','2026-12-18 09-52-45 UTC-0560'];
  const h=fixture({listRecovery:async()=>({ok:true,rows:labels.map((localLabel,i)=>({
    ...row,entryId:String(i),createdUtc,localLabel
  }))})});
  await h.click('Recover an earlier version');
  await h.click('Office · PC 1 · Yesterday');
  assert.equal(h.text().match(/December 18, 2026 at 9:52 AM UTC/g)?.length,labels.length);
});

test('Back during date conversion stops remaining batches and releases the drive',async()=>{
  const batches=[];
  const pcs=Array.from({length:129},(_,i)=>({createdUtc:new Date(1700000000000+i).toISOString()}));
  const h=fixture({
    displayOffsets:()=>new Promise(resolve=>batches.push(resolve)),
    chooseRecoveryDrive:async()=>({ok:true,sessionId:'old',pcs})
  });
  await h.click('Recover an earlier version');
  assert.equal(batches.length,1);
  await h.click('Back');
  batches[0]({}); await settle();
  assert.equal(batches.length,1);
  assert.deepEqual(h.calls,[{sessionId:'old'}]);
  assert.ok(h.find('Recover an earlier version'));
});

test('computer and saved version use local calendar dates instead of storage names',async()=>{
  const stamp={createdUtc:'2026-12-18T15:52:45Z',localLabel:'raw timestamp'};
  const h=fixture({
    displayOffsets:async times=>({[times[0]]:-360}),
    chooseRecoveryDrive:async()=>({ok:true,sessionId:'session',pcs:[{pcId:'1',name:'Office',state:'ready',issues:[],...stamp}]}),
    listRecovery:async()=>({ok:true,rows:[{...row,...stamp}]})
  });
  await h.click('Recover an earlier version');
  await h.click('Office · December 18, 2026 at 9:52 AM');
  assert.match(h.text(),/42 bytes · December 18, 2026 at 9:52 AM · Deleted/);
});

test('capacity explains manual recovery without suggesting damage or opening anything',async()=>{
  const h=fixture({chooseRecoveryDrive:async()=>({ok:true,sessionId:'session',pcs:[
    {name:'Office',state:'capacity',issues:['Backup records exceed 256 MiB.']}
  ]})});
  await h.click('Recover an earlier version');
  assert.ok(h.find('Office').disabled);
  assert.match(h.text(),/256 MiB/);
  assert.match(h.text(),/File Explorer.*DataSafe Backups.*Latest Backup.*Earlier Versions/);
  assert.match(h.text(),/Explorer cannot reconstruct former names/i);
  assert.doesNotMatch(h.text(),/reconnect|incomplete|damaged|unreadable/i);
  assert.deepEqual(h.calls,[]);
});

test('history keeps selections across search pages and uses the chosen same-name PC',async()=>{
  const h=fixture({listRecovery:async p=>{
    h.calls.push(p);
    return p.cursor ? {ok:true,rows:[{...row,entryId:'b',kind:'directory',version:'history',relativePath:'Past'}]}
      : {ok:true,rows:[p.query ? {...row,version:'moved',relativePath:'work.txt'} : row,{...row,version:'replaced',entryId:'c',available:false,selectable:false}],cursor:'next'};
  }});
  await h.click('Recover an earlier version');
  await h.click('Refresh or change drive');
  await h.click('Office · PC 2 · Yesterday');
  assert.match(h.text(),/Deleted/);
  assert.match(h.text(),/Replaced/);
  assert.match(h.text(),/unavailable/i);
  assert.match(h.text(),/Docs.*<img>.txt.*42.*2026-10-03/);
  assert.ok(!h.find('All latest files'));
  h.all().find(n=>n.type==='search').value='work';
  await h.click('Search');
  assert.match(h.text(),/work.txt.*Moved or renamed/);
  h.check();
  await h.click('Next page');
  assert.equal(h.calls.at(-1).query,'work');
  assert.equal(h.calls.at(-1).cursor,'next');
  assert.match(h.text(),/saved contents only/i);
  h.check();
  await h.click('Choose destination');
  await h.click('Another location');
  assert.deepEqual(h.calls.at(-1),{sessionId:'session',pcId:'2',mode:'history',entryIds:['a','b'],allLatest:false});
  assert.match(h.text(),/work.txt.*Moved or renamed/);
  h.escape(); await settle();
  assert.ok(h.find('Choose destination'));
  assert.ok(!h.find('Restore'));
  await h.click('Cancel');
  assert.deepEqual(h.calls.at(-1),{sessionId:'session'});
});

test('late review cannot revive confirmation after Back',async()=>{
  let resolve;
  const h=fixture({reviewRecovery:()=>new Promise(r=>{resolve=r;})});
  await h.click('Restore files or folders');
  await h.click('Office · PC 1 · Yesterday');
  h.check();
  await h.click('Choose destination');
  await h.click('Another location');
  await h.click('Back');
  resolve(review); await settle();
  assert.ok(!h.find('Restore'));
  assert.ok(h.find('Choose destination'));
  assert.equal(h.calls.length,2);
});

test('a folder selected on a different page can be cleared before a new review',async()=>{
  const h=fixture({listRecovery:async p=>{
    h.calls.push(p);
    return {ok:true,rows:[p.parentId ? row : {...row,entryId:'source',kind:'directory',relativePath:'',navigable:true}]};
  }});
  await h.click('Restore files or folders');
  await h.click('Office · PC 2 · Yesterday');
  h.check();
  await h.click('Browse');
  assert.equal(h.calls.at(-1).parentId,'source');
  await h.click('Clear selection');
  assert.ok(h.find('Choose destination').disabled);
  h.check();
  await h.click('Choose destination');
  await h.click('Another location');
  assert.deepEqual(h.calls.at(-1).entryIds,['a']);
});

test('all latest excludes history, requires partial consent and runs once; late progress cannot hide incomplete results',async()=>{
  let finish;
  const h=fixture({runRecovery:p=>{h.calls.push(p);return new Promise(r=>{finish=r;});}});
  await h.click('Recover onto a new computer');
  await h.click('Office · PC 1 · Yesterday');
  await h.click('All latest files');
  await h.click('Choose destination');
  assert.deepEqual(h.calls.at(-1),{sessionId:'session',pcId:'1',mode:'newPC',entryIds:[],allLatest:true});
  assert.match(h.text(),/C:\\Recovered files.*42.*4 GB.*bad.txt missing/);
  const run=h.find('Restore');
  assert.ok(run.disabled);
  h.check();
  run.click(); run.click(); h.escape();
  assert.deepEqual(h.calls.filter(p=>p.reviewId),[{reviewId:'review',allowPartial:true}]);
  assert.equal(h.dialog.open,true);
  h.desktop.progress({reviewId:'review',processed:1,total:1,verified:1,failed:0});
  assert.match(h.text(),/1 of 1/);
  finish({ok:true,status:'incomplete',verified:1,failed:0,skipped:1,outputFolder:review.outputFolder,resultId:'folder',issues:review.issues});
  await settle();
  h.desktop.progress({reviewId:'review',processed:0,total:1,verified:0,failed:0});
  assert.match(h.text(),/incomplete.*Verified: 1.*Skipped: 1.*Failed: 0/i);
  await h.click('Get help');
  assert.equal(h.calls.at(-1),'help');
  await h.click('Open recovered folder');
  assert.deepEqual(h.calls.at(-1),{resultId:'folder'});
  await h.click('Review again');
  assert.equal(h.calls.at(-1).allLatest,true);
  assert.ok(h.find('Restore').disabled);
});

test('partial consent waits for the last skipped page and is withheld for missing details',async()=>{
  const issues=Array.from({length:101},(_,i)=>'lost'+(i+1)+'.txt - missing');
  const h=fixture({reviewRecovery:async()=>({...review,skipped:101,issues})});
  await h.click('Restore files or folders');
  await h.click('Office · PC 1 · Yesterday');
  h.check();
  await h.click('Choose destination');
  await h.click('Another location');
  assert.ok(!h.find('Restore available files only'));
  assert.ok(h.find('Restore').disabled);
  await h.click('Next skipped items');
  assert.match(h.text(),/lost101.txt - missing/);
  h.check();
  assert.ok(!h.find('Restore').disabled);
  await h.click('Previous skipped items');
  assert.match(h.text(),/lost1.txt - missing/);
  await h.click('Back');
  issues.pop();
  await h.click('Choose destination');
  await h.click('Another location');
  assert.ok(!h.find('Restore'));
  assert.match(h.text(),/smaller selection/i);
});

test('preview server serves the recovery script without enabling desktop access',async()=>{
  let handle, status, body;
  const root=path.resolve(__dirname,'..');
  vm.runInNewContext(read('server.js'),{__dirname:root,process:{env:{}},console,
    require:name=>name==='http' ? {createServer:fn=>{handle=fn;return {listen(){}};}}
      : require(name.startsWith('.') ? path.resolve(root,name) : name)});
  await handle({url:'/recovery-view.js',method:'GET'},{writeHead:n=>status=n,end:data=>body=data});
  assert.equal(status,200);
  assert.equal(body.toString(),read('recovery-view.js'));
});
