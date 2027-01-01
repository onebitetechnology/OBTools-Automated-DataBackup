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
  function element(tag) {
    return {
      tag, children: [], textContent: '',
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

test('only current deep folder counts update outside live status and clear on stop and completion',async()=>{
  const h=fixture();
  h.open.click();
  for (const stop of [true,false]) {
    const pending=h.deep.click(), [send]=h.listeners;
    const event={runId:h.ids.at(-1),phase:'folders',foldersChecked:42};
    send(event);
    assert.match(h.folders?.text || '',/42 folders checked/i);
    assert.doesNotMatch(h.status.text,/42/);
    for (const bad of [{foldersChecked:250001},{foldersChecked:'3'},{phase:'mail'},{path:'PRIVATE'},{runId:'old'}])
      send({...event,...bad});
    assert.match(h.folders.text,/42/);
    if(stop) h.stop.click();
    h.pending.shift()(sample());
    await pending;
    send(event);
    assert.equal(h.folders.textContent,'');
  }
});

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
  assert.match(h.status.text,/select Deep Scan.*more time/i);
  assert.equal(h.results.text,'');
  assert.doesNotMatch(h.status.text,/found|checked|counts/i);
  assert.deepEqual(h.calls,['deep','cancel','standard']);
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

function interim() {
  const result = sample();
  Object.assign(result.report,{mode:'deep',reasons:['limit','access']});
  return {...result,canContinue:true};
}

async function paused() {
  const h = fixture();
  h.open.click();
  const scan = h.deep.click();
  const [send] = h.listeners;
  send({runId:h.ids[0],phase:'folders',foldersChecked:230000});
  h.pending.shift()(interim());
  await scan;
  return h;
}

test('Deep Scan paused before the first count shows zero folders checked',async()=>{
  const h = fixture();
  h.open.click();
  const scan = h.deep.click();
  h.pending.shift()(interim());
  await scan;
  assert.equal(h.folders.text,'0 folders checked');
});

test('paused Deep Scan retains findings and cumulative counts across slices until completion',async()=>{
  const h = await paused();
  assert.equal(h.status.text,"There are more folders to check. You can continue scanning or review what we've found so far.");
  assert.match(h.results.text,/unavailable/);
  assert.equal(h.status.className,'scan-incomplete');
  assert.equal(h.continue.hidden,false);
  assert.equal(h.stop.hidden,false);
  assert.equal(h.activeTimers.size,0);
  assert.equal(h.folders.text,(230000).toLocaleString()+' folders checked');
  const previous = h.results.text, [old] = h.listeners;
  const scan = h.continue.click();
  assert.equal(h.continue.hidden,true);
  assert.deepEqual(h.calls,['deep','continue']);
  assert.notEqual(h.ids[1],h.ids[0]);
  assert.equal(h.results.text,previous);
  old({runId:h.ids[0],phase:'expired'});
  const [send] = h.listeners;
  for (const foldersChecked of [270000,Number.MAX_SAFE_INTEGER+1,1])
    send({runId:h.ids[1],phase:'folders',foldersChecked});
  send({runId:h.ids[1],phase:'selections'});
  h.pending.shift()(interim());
  await scan;
  assert.equal(h.folders.text,(270000).toLocaleString()+' folders checked');
  assert.equal(h.results.text,previous);
  assert.equal(h.continue.hidden,false);
  const finish = h.continue.click(), complete = sample(false);
  complete.report.mode = 'deep';
  h.pending.shift()(complete);
  await finish;
  assert.equal(h.continue.hidden,true);
  assert.equal(h.listeners.size,0);
  assert.equal(h.status.className,'');
  assert.doesNotMatch(h.results.text,/bookmark collections/);
});

for (const action of ['stop','close','help','settings','standard','deep']) {
  test(action+' discards a paused scan and ignores stale expiry',async()=>{
    const h = await paused(), [late] = h.listeners;
    if (action === 'settings') h.view.invalidate();
    else h[action].click();
    const next = ['standard','deep','help'].includes(action) ? [action] : [];
    assert.deepEqual(h.calls,['deep','cancel',...next]);
    assert.equal(h.continue.hidden,true);
    assert.equal(h.results.text,'');
    const message = h.status.text;
    late({runId:h.ids[0],phase:'expired'});
    assert.equal(h.status.text,message);
  });
}

test('cancelled continuation clears stale selections and explains possible settings changes',async()=>{
  const h = await paused();
  assert.match(h.results.text,/bookmark collections.*Included/);
  const scan = h.continue.click();
  h.pending.shift()({ok:false,code:'cancelled'});
  await scan;
  assert.equal(h.results.text,'');
  assert.match(h.status.text,/settings may have changed.*new Deep Scan/i);
  assert.equal(h.continue.hidden,true);
  assert.equal(h.listeners.size,0);
});

for (const timing of ['early','paused','failed continuation']) {
  test(timing+' expiry keeps incomplete findings and offers a fresh Deep Scan',async()=>{
    const h = fixture();
    h.open.click();
    const scan = h.deep.click(), [send] = h.listeners;
    const expire = () => send({runId:h.ids[0],phase:'expired'});
    h.pending.shift()(interim());
    if (timing === 'early') expire();
    await scan;
    if (timing === 'paused') expire();
    if (timing === 'failed continuation') {
      assert.equal(h.continue?.hidden,false);
      const retry = h.continue.click();
      h.pending.shift()({ok:false,code:'unavailable'});
      await retry;
    }
    assert.match(h.status.text,/incomplete.*new Deep Scan/i);
    assert.equal(h.status.className,'scan-incomplete');
    assert.match(h.results.text,/bookmark collections/);
    assert.equal(h.continue.hidden,true);
    assert.equal(h.listeners.size,0);
  });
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
  const text = h.results.text;
  assert.match(text,/bookmark collections/i);
  assert.doesNotMatch(text,/\d+ bookmarks\b|Bookmarks.*Count:/i);
  assert.match(section('Google Chrome'),/Installation unknown.*Profile data.*1 GB.*Not included.*2 bookmark collections.*2 MB.*Included/);
  assert.match(section('Microsoft Edge'),/Installation detected.*3 bookmark collections.*Needs review/);
  assert.match(section('Thunderbird'),/Local mail.*Unable to check.*reconnect/);
  assert.match(section('Shared Outlook data'),/offline mail cache.*OST.*Needs review.*PST.*not portable/i);
  assert.match(text,/saved.*not.*backup.*recover/i);
  assert.match(text,/local.*cannot verify cloud sync/i);
  assert.match(text,/could not be checked.*help/i);
  assert.match(h.results.text,/sync.*passwords/);
  h.help.click();
  assert.deepEqual(h.calls,['standard','help']);
  assert.equal(h.results.text,'');
});

for (const shared of [false,true]) test('Outlook points only to present shared data: '+shared, async()=>{
  const h=fixture(), result=sample(shared);
  for (const app of result.report.apps) {
    if (['outlookClassic','outlookNew'].includes(app.id)) app.installation='detected';
  }
  h.open.click();
  const scan=h.standard.click();
  h.pending.shift()(result);
  await scan;
  assert.equal((h.results.text.match(/See Shared Outlook data/g)||[]).length,shared?2:0);
});

test('only apps without evidence collapse; data needing attention comes first', async()=>{
  const h = fixture(), result = sample();
  result.report.apps[0].groups.pop();
  result.report.apps[2].installation = 'detected';
  result.report.apps[8].groups.push({kind:'pst',status:'excluded',count:1,bytes:450});
  h.open.click();
  const scan = h.standard.click();
  h.pending.shift()(result);
  await scan;
  const visible = h.results.children.filter(n=>n.tag==='section').map(n=>n.text);
  assert.match(visible.join(' '),/Thunderbird.*Unable to check.*local mail archive.*PST.*Google Chrome.*Brave/i);
  const details = h.results.children.find(n=>n.tag==='details');
  assert.ok(details && !details.open);
  assert.equal(details.children[0].tag,'summary');
  assert.match(details.text,/Firefox/);
  assert.doesNotMatch(details.text,/Brave|Thunderbird|Google Chrome/);
  const retry = h.standard.click();
  assert.equal(h.results.text,'');
  const empty = sample(false);
  empty.report.apps[1].installation = 'unknown';
  h.pending.shift()(empty);
  await retry;
  assert.match(h.status.text,/no .*data/i);
  assert.equal(h.results.children.filter(n=>n.tag==='section').length,0);
  assert.doesNotMatch(h.results.text,/Unable to check|bookmark collections/i);
});

test('partial reasons offer visible next steps even without any findings', async()=>{
  const h = fixture(), result = sample(false);
  result.report.partial = true;
  result.report.reasons = ['cloudUnavailable','access','limit','settings','unsafe'];
  h.open.click();
  const scan = h.standard.click();
  h.pending.shift()(result);
  await scan;
  const visible = h.results.children.filter(n=>n.tag!=='details').map(n=>n.text).join(' ');
  assert.match(h.status.text,/select Deep Scan/i);
  assert.match(visible,/OneDrive.*available locally/i);
  assert.doesNotMatch(visible,/permission/i);
  assert.match(visible,/limit.*review/i);
  assert.match(visible,/settings.*Protected items/i);
  assert.match(visible,/skipped.*safety.*help/i);
});

for (const [reasons, explanation] of [
  [['access','unsafe','limit'], /limit.*unavailable.*safety/i],
  [['access'], /unavailable/i],
  [['unsafe'], /skipped.*safety/i],
  [['settings'], /settings.*saved selections.*Protected items/i],
  [['cloudUnavailable'], /OneDrive.*available locally.*File Explorer/i],
  [['settings','cloudUnavailable'], /settings.*OneDrive.*available locally.*Protected items/i]
]) test('deep scan explains partial results once and clears the warning on completion: '+reasons, async()=>{
  const h = fixture(), result = sample();
  Object.assign(result.report,{mode:'deep',reasons});
  h.open.click();
  const scan = h.deep.click();
  h.pending.shift()(result);
  await scan;
  const warnings = () => h.results.children.filter(n=>n.className==='scan-warnings');
  assert.equal(h.status.className,'scan-incomplete');
  assert.equal(h.continue.hidden,true);
  assert.equal(warnings().length,1);
  const [warning] = warnings();
  assert.equal(warning.tag,'p');
  assert.match(warning.text,explanation);
  assert.equal((h.results.text.match(/Protected items/g)||[]).length,1);
  assert.match(warning.text,/review|check .*File Explorer|get help/i);
  assert.doesNotMatch(h.status.text+h.results.text,/permission|try again|Deep Scan/i);
  assert.match(h.results.text,/2 bookmark collections/);
  const retry = h.deep.click(), complete = sample(false);
  complete.report.mode = 'deep';
  h.pending.shift()(complete);
  await retry;
  assert.equal(warnings().length,0);
  assert.doesNotMatch(h.status.text,/incomplete/i);
});

test('a standard limit keeps findings and offers a manual longer check only once', async()=>{
  const h = fixture(), result = sample();
  result.report.reasons = ['limit'];
  h.open.click();
  const scan = h.standard.click();
  h.pending.shift()(result);
  await scan;
  assert.match(h.status.text,/incomplete.*checked.*select Deep Scan.*more time/i);
  assert.match(h.results.text,/2 bookmark collections/);
  assert.doesNotMatch(h.results.text,/no evidence found|no local data found/i);
  assert.deepEqual(h.calls,['standard']);
  assert.equal(h.deep.disabled,false);
  const deep = h.deep.click();
  result.report.mode = 'deep';
  h.pending.shift()(result);
  await deep;
  assert.match(h.status.text,/incomplete/i);
  assert.doesNotMatch(h.status.text+h.results.text,/Deep Scan/i);
  assert.match(h.results.text,/limit.*Protected items/i);
  assert.deepEqual(h.calls,['standard','deep']);
});

test('a deep timeout directs users to help without suggesting another scan', async()=>{
  const h = fixture();
  h.open.click();
  const scan = h.deep.click();
  h.pending.shift()({ok:false,code:'timeout'});
  await scan;
  assert.match(h.status.text,/timed out.*help/i);
  assert.doesNotMatch(h.status.text,/try again|select Deep Scan|found|checked/i);
  assert.equal(h.results.text,'');
  h.help.click();
  assert.deepEqual(h.calls,['deep','help']);
});

test('non-limit warnings do not recommend a longer scan', async()=>{
  const h = fixture(), result = sample();
  result.report.reasons = ['access','cloudUnavailable','settings','unsafe'];
  h.open.click();
  const scan = h.standard.click();
  h.pending.shift()(result);
  await scan;
  assert.doesNotMatch(h.status.text+h.results.text,/Deep Scan/i);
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
