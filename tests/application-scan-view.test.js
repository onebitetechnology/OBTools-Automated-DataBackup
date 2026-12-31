const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {mount} = require('../application-scan-view');
const read = name => fs.readFileSync(path.join(__dirname,'..',name),'utf8');

test('preview serves only the static view, not the scan service',async()=>{
  let handle;
  const root = path.resolve(__dirname,'..');
  require('node:vm').runInNewContext(read('server.js'),{__dirname:root,process:{env:{}},console,
    require:name=>name==='http' ? {createServer:fn=>{handle=fn;return {listen(){}};}}
      : require(name.startsWith('.') ? path.resolve(root,name) : name)});
  for (const file of ['application-scan-view.js','application-scan.js']) {
    let status, body;
    await handle({url:'/'+file,method:'GET'},{writeHead:n=>status=n,end:data=>body=data});
    if (file === 'application-scan.js') assert.equal(status,404);
    else {
      assert.equal(status,200);
      assert.equal(body.toString(),read(file));
    }
  }
});

function fixture(preview = false) {
  const nodes = {};
  function element() {
    return {
      children: [], textContent: '',
      set innerHTML(_) { assert.fail('no HTML interpolation'); },
      addEventListener(event, handler) { this[event] = handler; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      focus() { root.activeElement = this; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      get text() { return [this.textContent,...this.children.map(c=>c.text)].join(' '); }
    };
  }
  for (const [,id] of read('index.html').matchAll(/id="application-scan-([^"]+)"/g)) nodes[id] = element();
  const root = {getElementById:id=>nodes[id.slice('application-scan-'.length)],createElement:element};
  const calls = [], pending = [], ids = [], listeners = new Set(), activeTimers = new Set();
  let time = 0;
  const clock = {
    now:()=>time,
    setInterval(fn) { activeTimers.add(fn); return fn; },
    clearInterval(fn) { activeTimers.delete(fn); },
    advance(ms) { time+=ms; activeTimers.forEach(fn=>fn()); }
  };
  const api = {
    scanApplications(mode,id) { ids.push(id); calls.push(mode); return new Promise(resolve=>pending.push(resolve)); },
    onApplicationProgress(fn) { listeners.add(fn); return ()=>listeners.delete(fn); },
    cancelApplicationScan() { calls.push('cancel'); },
    saveConfig() { calls.push('save'); }
  };
  const view = mount({root,clock,api:preview ? undefined : api,onHelp(...args) {
    assert.equal(nodes.dialog.open,false);
    assert.deepEqual(args,[]);
    calls.push('help');
  }});
  return {...nodes,root,view,calls,pending,ids,listeners,clock,activeTimers};
}

test('elapsed time and real phases are scoped to the open run and timeout offers help', async()=>{
  const h = fixture(), {activeTimers,listeners,ids} = h;
  h.open.click();
  const first = h.deep.click();
  assert.match(ids[0] || '',/^[\da-f-]{36}$/);
  assert.equal(h.activity.hidden,false);
  assert.equal(h.elapsed.textContent,'0s');
  h.clock.advance(3000);
  assert.equal(h.elapsed.textContent,'3s');
  const [late] = listeners;
  late({runId:ids[0],phase:'folders'});
  assert.match(h.status.text,/folders/i);
  h.close.click();
  assert.equal(activeTimers.size,0);
  assert.equal(listeners.size,0);
  h.open.click();
  const second = h.standard.click();
  assert.notEqual(ids[0],ids[1]);
  const [live] = listeners;
  live({runId:ids[1],phase:'mail'});
  assert.match(h.status.text,/mail/i);
  late({runId:ids[0],phase:'folders'});
  live({runId:ids[0],phase:'folders'});
  live({runId:ids[1],phase:'browsers',path:'private'});
  assert.match(h.status.text,/mail/i);
  h.pending.shift()(sample());
  await first;
  assert.equal(activeTimers.size,1);
  h.pending.shift()({ok:false,code:'timeout'});
  await second;
  assert.match(h.status.text,/timed out.*try again.*help/i);
  assert.equal(activeTimers.size,0);
  assert.equal(listeners.size,0);
  assert.equal(h.activity.hidden,true);
});

function sample(partial = true) {
  const apps = ['chrome','edge','brave','opera','firefox','thunderbird','outlookClassic','outlookNew','outlookData']
    .map(id=>({id,installation:id==='edge'?'detected':'unknown',groups:[]}));
  if (partial) {
    apps[0].groups.push({kind:'bookmarks',status:'included',count:2,bytes:2**21},
      {kind:'profile',status:'excluded',count:2,bytes:2**30});
    apps[1].groups.push({kind:'bookmarks',status:'review',count:3,bytes:41});
    apps[5].groups.push({kind:'localMail',status:'unknown',count:0,bytes:null});
    apps[8].groups.push({kind:'ost',status:'review',count:1,bytes:500});
  }
  return {ok:true,report:{version:1,mode:'standard',partial,apps}};
}

test('preview hidden; manual check uses saved settings and labels separate evidence and data', async()=>{
  assert.equal(fixture(true).open.hidden,true);
  const h = fixture();
  h.open.click();
  assert.equal(h.root.activeElement,h.standard);
  assert.deepEqual(h.calls,[]);
  const scan = h.standard.click();
  h.pending.shift()(sample());
  await scan;
  assert.match(h.status.text,/incomplete/i);
  const section=name=>h.results.children.find(node=>node.children[0]?.textContent===name).text;
  assert.match(section('Google Chrome'),/Installation unknown.*Bookmarks.*2 MB.*Included.*Profile data.*1 GB.*Not included/);
  assert.match(section('Microsoft Edge'),/Installation detected.*Bookmarks.*Needs review/);
  assert.match(section('Thunderbird'),/Local mail.*Unable to check.*reconnect/);
  assert.match(section('Shared Outlook data'),/OST caches.*Needs review.*PST.*not portable/);
  assert.match(h.results.text,/sync.*passwords/);
  h.help.click();
  assert.deepEqual(h.calls,['standard','help']);
  assert.equal(h.results.text,'');
});

test('stop, retry, Escape and reopening discard late results and errors', async()=>{
  const h = fixture();
  h.open.click();
  const first = h.deep.click();
  assert.match(h.status.text,/deep scan/i);
  h.stop.click();
  assert.equal(h.activeTimers.size+h.listeners.size,0);
  assert.equal(h.root.activeElement,h.standard);
  const second = h.standard.click();
  h.dialog.cancel({preventDefault(){}});
  assert.equal(h.root.activeElement,h.open);
  h.open.click();
  const third = h.standard.click();
  h.pending.pop()({ok:false,code:'private'});
  await third;
  assert.match(h.status.text,/try again/i);
  assert.doesNotMatch(h.status.text,/private/);
  const retry = h.standard.click();
  h.pending.pop()(sample(false));
  await retry;
  h.pending.forEach(resolve=>resolve(sample()));
  await Promise.all([first,second]);
  assert.match(h.status.text,/no .*data/i);
  assert.doesNotMatch(h.results.text,/Included/);
  h.close.click();
  h.open.click();
  assert.equal(h.results.text,'');
  assert.deepEqual(h.calls,['deep','cancel','standard','cancel','standard','standard']);
});

test('configuration writes invalidate completed and pending reports', async()=>{
  assert.match(read('app.js'),/function postConfigChange\([^)]*\) \{[^}]*applicationScan\??\.invalidate\(/);
  assert.match(read('app.js'),/if \(saved\) \{\s*applicationScan\??\.invalidate\(/);
  const h = fixture();
  h.open.click();
  const first = h.standard.click();
  h.pending.shift()(sample());
  await first;
  h.view.invalidate();
  assert.equal(h.results.text,'');
  const second = h.standard.click();
  h.view.invalidate();
  assert.equal(h.activeTimers.size+h.listeners.size,0);
  h.pending.shift()(sample());
  await second;
  assert.equal(h.results.text,'');
  assert.deepEqual(h.calls,['standard','standard','cancel']);
});
