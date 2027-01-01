const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createApplicationScanService } = require('../application-scan');

function fixture() {
  const children = [];
  function spawn(exe, args, options) {
    const child = Object.assign(new EventEmitter(), {
      exe, args, options, stdout: new EventEmitter(), stderr: new EventEmitter(),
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
