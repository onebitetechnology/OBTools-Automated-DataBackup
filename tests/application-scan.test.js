const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createApplicationScanService } = require('../application-scan');

function fixture() {
  const children = [];
  function spawn(exe, args, options) {
    const child = Object.assign(new EventEmitter(), {
      exe, args, options, stdout: new EventEmitter(), stderr: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), {writes:[], write(line) { this.writes.push(line); }}),
      kill() { this.killed = true; return true; },
      reply(line, code = 0) {
        this.stdout.emit('data', Buffer.from(line.slice(0, 10)));
        this.stdout.emit('data', Buffer.from(line.slice(10)));
        this.emit('close', code);
      }
    });
    children.push(child);
    return child;
  }
  return {children, ...createApplicationScanService({spawn, exe:'C:/system/powershell.exe',
    worker:'C:/app/windows/scan-applications.ps1', configPath:'C:/fixture/config.json'})};
}

function report() {
  const apps = ['chrome','edge','brave','firefox','opera','thunderbird','outlookClassic','outlookNew','outlookData']
    .map(id => ({id, installation:'unknown', groups:[]}));
  apps[0].groups.push({kind:'bookmarks', count:1, bytes:100, status:'included'});
  apps[3].groups.push({kind:'profile', count:0, bytes:null, status:'review'});
  apps[5].groups.push({kind:'localMail', count:1, bytes:42, status:'excluded'});
  apps[8].groups.push({kind:'pst', count:0, bytes:null, status:'unknown'});
  return {version:1, mode:'standard', partial:true, apps};
}

test('only a matching, bounded worker report reaches the caller', async () => {
  const h = fixture();
  const pending = h.scan('standard');
  h.children[0].reply(JSON.stringify(report()) + '\r\n');
  assert.deepEqual(await pending, {ok:true, report:report()});
  for (const mutate of [
    r => r.path='PRIVATE', r => r.version=2, r => r.mode='deep', r => r.partial=false,
    r => r.apps.pop(), r => r.apps[0].id='edge', r => r.apps[1].name='PRIVATE',
    r => r.apps[1].installation='yes', r => r.apps[6].groups.push(...r.apps[8].groups),
    r => r.apps[0].groups.push(...r.apps[0].groups),
    (_,g) => g.kind='pst', (_,g) => g.status='PRIVATE', (_,g) => g.path='PRIVATE',
    (_,g) => g.count=-1, (_,g) => g.count=1.5, (_,g) => g.bytes=2**53, (_,g) => g.bytes=null
  ]) {
    const r = report();
    mutate(r, r.apps[0].groups[0]);
    const result = h.scan('standard');
    h.children.at(-1).reply(JSON.stringify(r));
    assert.deepEqual(await result, {ok:false, code:'unavailable'}, String(mutate));
  }
});

test('partial reasons are optional, unique, bounded and never carry paths', async () => {
  const h = fixture();
  async function submit(fields) {
    const value = {...report(), ...fields};
    const pending = h.scan('standard');
    h.children.at(-1).reply(JSON.stringify(value));
    return pending;
  }
  for (const reasons of [[], ['cloudUnavailable','access','limit','settings','unsafe']]) {
    assert.deepEqual(await submit({reasons}), {ok:true, report:{...report(), reasons}});
  }
  for (const reasons of [null, {}, 'limit', ['limit','limit'], ['C:\\PRIVATE'], ['Access'], [1]]) {
    assert.deepEqual(await submit({reasons}), {ok:false, code:'unavailable'});
  }
  const apps = report().apps.map(a => ({...a,groups:[]}));
  assert.equal((await submit({apps,partial:false,reasons:[]})).ok,true);
  assert.equal((await submit({apps,partial:false,reasons:['access']})).ok,false);
  assert.equal((await submit({reasons:['limit'],path:'PRIVATE'})).ok,false);
});

test('split and combined worker signals are live, bounded and scoped to one worker', async () => {
  const h = fixture(), phases = [];
  const first = h.scan('standard',phase=>phases.push(phase));
  const stream = h.children[0].stderr;
  stream.emit('data',Buffer.from('brow'));
  assert.deepEqual(phases,[]);
  stream.emit('data',Buffer.from('sers\r\nmail\n'));
  assert.deepEqual(phases,['browsers','mail']);
  h.cancel();
  assert.equal((await first).code,'cancelled');
  const next = h.scan('standard',phase=>phases.push(phase));
  stream.emit('data','selections\n');
  h.children[1].reply(JSON.stringify(report()));
  assert.equal((await next).ok,true);
  assert.deepEqual(phases,['browsers','mail']);
});

test('deep folder counts are live across chunks and stop with their worker',async()=>{
  const h=fixture(), seen=[];
  const pending=h.scan('deep',(...args)=>seen.push(args));
  const stream=h.children[0].stderr;
  stream.emit('data','folders\nfolders:0\r\nfolders:25');
  stream.emit('data','0000\n');
  h.cancel();
  stream.emit('data','folders:1\n');
  assert.equal((await pending).code,'cancelled');
  assert.deepEqual(seen,[['folders'],['folders',0],['folders',250000]]);
});

test('folder progress rejects noncanonical, misplaced and excessive counts',async()=>{
  const flood=Array.from({length:92},(_,i)=>i).join('\nfolders:');
  for (const bad of ['-1','01','250001','1.0','1 PRIVATE','１２','', '1\nfolders:0','1\nselections\nfolders:2',flood,null]) {
    const h=fixture(), mode=bad===null?'standard':'deep';
    const pending=h.scan(mode);
    h.children[0].stderr.emit('data','folders\nfolders:'+(bad??1)+'\n');
    h.children[0].reply(JSON.stringify({...report(),mode}));
    assert.deepEqual(await pending,{ok:false,code:'unavailable'});
  }
});

test('malformed, incomplete and oversized phase signals fail closed', async () => {
  for (const data of ['mail PRIVATE\n','mail','MAIL\n','\n','mail\n'.repeat(1000)]) {
    const h = fixture(), phases = [];
    const pending = h.scan('standard',phase=>phases.push(phase));
    h.children[0].stderr.emit('data',data);
    h.children[0].reply(JSON.stringify(report()));
    assert.deepEqual(await pending,{ok:false,code:'unavailable'});
    assert.deepEqual(phases,[]);
  }
});

test('malformed, multiline, oversized and failed worker output stays private', async () => {
  const line = JSON.stringify(report());
  for (const fail of [
    c => c.reply('PRIVATE'), c => c.reply(line+'\n\n'), c => c.reply(line,1),
    c => c.stdout.emit('data', Buffer.alloc(65537)), c => c.stderr.emit('data', 'PRIVATE'),
    c => c.emit('error', new Error('PRIVATE')), c => c.stdout.emit('error', new Error('PRIVATE'))
  ]) {
    const h = fixture();
    const pending = h.scan('standard');
    fail(h.children[0]);
    assert.deepEqual(await pending, {ok:false, code:'unavailable'});
  }
});

test('single flight, stop and late replies cannot affect a retry', async () => {
  const h = fixture();
  assert.equal((await h.scan(['deep'])).code,'invalid');
  const first = h.scan('deep');
  assert.equal((await h.scan('standard')).code,'busy');
  assert.equal(h.children.length,1);
  assert.equal(h.cancel(),true);
  assert.equal(h.cancel(),false);
  assert.equal(h.children[0].killed,true);
  assert.deepEqual(await first,{ok:false,code:'cancelled'});
  const retry = h.scan('standard');
  h.children[0].reply('PRIVATE');
  h.children[1].reply(JSON.stringify(report()));
  assert.equal((await retry).ok,true);
});

test('failed termination blocks retries until exit or close confirms the worker stopped', async t => {
  for (const event of ['exit','close']) {
    const h = fixture();
    t.after(h.cancel);
    const pending = h.scan('standard');
    const child = h.children[0];
    child.kill = () => {
      if (event === 'close') throw Error('PRIVATE');
      return false;
    };
    assert.equal(h.cancel(),true);
    assert.deepEqual(await pending,{ok:false,code:'cancelled'});
    const blocked = h.scan('deep');
    assert.equal(h.children.length,1);
    assert.deepEqual(await blocked,{ok:false,code:'busy'});
    child.emit(event,1);
    const retry = h.scan('standard');
    if (event === 'exit') child.emit('close',1);
    h.children[1].reply(JSON.stringify(report()));
    assert.equal((await retry).ok,true);
  }
});

const snapshot = {...report(),mode:'deep',reasons:['limit']};
const pause = 'PAUSED '+JSON.stringify(snapshot)+'\r\n';

test('a pause waits for delayed stderr before opening another full slice',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture(), seen=[];
  const first=h.scan('deep',(...args)=>seen.push(args)), child=h.children[0];
  child.stderr.emit('data','folders\nfolders:249999\nfolders:25');
  child.stdout.emit('data',pause);
  const premature=h.scan('continue');
  assert.deepEqual(child.stdin.writes,[]);
  assert.equal((await premature).code,'busy');
  child.stderr.emit('data','0000\npaus');
  child.stderr.emit('data','ed\r\n');
  assert.equal((await first).canContinue,true);
  assert.deepEqual(seen,[['folders'],['folders',249999],['folders',250000]]);
  const second=h.scan('continue');
  child.stderr.emit('data',Array.from({length:91},(_,i)=>'folders:'+(499910+i)+'\r\n').join(''));
  child.reply(JSON.stringify(snapshot));
  assert.deepEqual(await second,{ok:true,report:snapshot});
});

test('missing, duplicated or unpaired stderr pause boundaries cannot authorize continuation',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for (const marker of ['', 'paused\npaused\n','paused\nfolders\n','paused\n']) {
    const h=fixture(), first=h.scan('deep'), child=h.children[0];
    child.stderr.emit('data',marker);
    if (marker==='paused\n') child.reply(JSON.stringify(snapshot));
    else child.stdout.emit('data',pause);
    t.mock.timers.tick(105000);
    assert.deepEqual(await first,{ok:false,code:marker?'unavailable':'timeout'});
  }
});

test('only a paused deep worker accepts continue and each slice gets a fresh deadline', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture(), seen=[];
  assert.deepEqual(await h.scan('continue'),{ok:false,code:'unavailable'});
  const first=h.scan('deep');
  const child=h.children[0];
  assert.equal(child.options.stdio[0],'pipe');
  assert.equal((await h.scan('continue')).code,'busy');
  child.stderr.emit('data','paused\n');
  child.stdout.emit('data',pause.slice(0,-1));
  child.stdout.emit('data','\n');
  t.mock.timers.tick(200000);
  assert.deepEqual(await first,{ok:true,report:snapshot,canContinue:true});
  assert.equal(child.killed,undefined);
  assert.equal((await h.scan('continue\nPRIVATE')).code,'invalid');
  const second=h.scan('continue',(...args)=>seen.push(args));
  assert.equal((await h.scan('deep')).code,'busy');
  child.stderr.emit('data','folders\nfolders:249');
  child.stdout.emit('data',pause);
  child.stderr.emit('data','999\npaused\n');
  assert.equal((await second).canContinue,true);
  const last=h.scan('continue',(...args)=>seen.push(['last',...args]));
  child.stderr.emit('data','folders:250001\nselections\n');
  assert.deepEqual(seen,[['folders'],['folders',249999],['last','folders',250001],['last','selections']]);
  assert.equal(h.children.length,1);
  assert.deepEqual(child.stdin.writes,['continue\n','continue\n']);
  child.reply(JSON.stringify(snapshot)+'\n');
  assert.deepEqual(await last,{ok:true,report:snapshot});
  assert.equal((await h.scan('continue')).code,'unavailable');

  const next=h.scan('deep');
  h.children[1].stderr.emit('data','paused\n');
  h.children[1].stdout.emit('data',pause);
  assert.equal((await next).canContinue,true);
  const stalled=h.scan('continue');
  t.mock.timers.tick(104999);
  assert.equal(h.children[1].killed,undefined);
  t.mock.timers.tick(1);
  assert.deepEqual(await stalled,{ok:false,code:'timeout'});
});

test('paused workers expire on cancel, death, unsolicited output or replacement',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for (const event of ['cancel','exit','close','extra','replace']) {
    const h=fixture(), seen=[];
    const first=h.scan('deep',phase=>seen.push(phase)), child=h.children[0];
    child.stderr.emit('data','paused\n');
    child.stdout.emit('data',pause);
    t.mock.timers.tick(105000);
    assert.equal((await first).canContinue,true);
    if (event==='cancel') assert.equal(h.cancel(),true);
    if (event==='extra') child.stdout.emit('data',pause);
    if (event==='exit' || event==='close') child.emit(event,1);
    const retry=h.scan('standard');
    assert.deepEqual(seen,['expired']);
    if (!['exit','close'].includes(event)) assert.equal(child.killed,true);
    child.reply(pause);
    child.stderr.emit('data','PRIVATE');
    h.children[1].reply(JSON.stringify(report()));
    assert.equal((await retry).ok,true);
    assert.equal((await h.scan('continue')).code,'unavailable');
    assert.deepEqual(child.stdin.writes,[]);
  }
});

test('pause frames must be single bounded deep partial reports',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const complete={...snapshot,partial:false,reasons:[],apps:snapshot.apps.map(a=>({...a,groups:[]}))};
  for (const [mode,line] of [['standard',pause],['deep',pause+pause],['deep','PAUSED PRIVATE\n'],
    ['deep',pause.replace('PAUSED ','PAUSE ')],['deep','PAUSED '+JSON.stringify(complete)+'\n'],
    ['deep',pause.replace('"deep"','"standard"')],
    ['deep',pause.replace('{','{"path":"PRIVATE",')],['deep','PAUSED '+' '.repeat(65536)+pause.slice(7)]]) {
    const h=fixture(), pending=h.scan(mode);
    h.children[0].stdout.emit('data',line);
    t.mock.timers.tick(105000);
    assert.deepEqual(await pending,{ok:false,code:'unavailable'});
    assert.equal(h.children[0].killed,true);
  }
});

test('continuation resets update budget but rejects regression, overshoot, floods and broken input',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const updates=start=>Array.from({length:91},(_,i)=>'folders:'+(start+i)+'\n').join('');
  for (const data of [updates(91),'folders:90\n','folders:250091\n',updates(91)+'folders:182\n',null]) {
    const h=fixture(), first=h.scan('deep'), child=h.children[0];
    child.stderr.emit('data','folders\n'+updates(0));
    child.stderr.emit('data','paused\n');
    child.stdout.emit('data',pause);
    t.mock.timers.tick(105000);
    assert.equal((await first).canContinue,true);
    const second=h.scan('continue');
    if (data===null) child.stdin.emit('error',Error('PRIVATE'));
    else child.stderr.emit('data',data);
    child.reply(JSON.stringify(snapshot));
    assert.deepEqual(await second,data===updates(91)?{ok:true,report:snapshot}:{ok:false,code:'unavailable'});
  }
});

test('91 CRLF updates still fit after the cumulative count reaches seven digits',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture();
  let pending=h.scan('deep');
  const child=h.children[0];
  child.stderr.emit('data','folders\r\n');
  for (const count of [250000,500000,750000,1000000]) {
    child.stderr.emit('data','folders:'+count+'\r\n');
    child.stderr.emit('data','paused\r\n');
    child.stdout.emit('data',pause);
    assert.equal((await pending).canContinue,true);
    pending=h.scan('continue');
  }
  child.stderr.emit('data',Array.from({length:91},(_,i)=>'folders:'+(1000001+i)+'\r\n').join(''));
  child.reply(JSON.stringify(snapshot));
  assert.equal((await pending).ok,true);
});

test('both modes kill stalled workers at their deadline', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const [mode, limit] of [['standard',25000],['deep',105000]]) {
    const h = fixture();
    const pending = h.scan(mode);
    t.mock.timers.tick(limit-1);
    assert.equal(h.children[0].killed,undefined);
    t.mock.timers.tick(1);
    assert.equal(h.children[0].killed,true);
    assert.deepEqual(await pending,{ok:false,code:'timeout'});
  }
});
