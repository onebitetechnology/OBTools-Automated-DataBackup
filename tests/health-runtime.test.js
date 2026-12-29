const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { startHealthRuntime, automationStore, healthTasks, serializeReader } = require('../health-runtime');
const flush = () => new Promise(resolve => setImmediate(resolve));

function launch({ owner=true, background=true, run }={}) {
  const app = new EventEmitter(), powerMonitor = new EventEmitter();
  const events = [];
  let idle, timer;
  app.requestSingleInstanceLock = () => owner;
  app.quit = () => { app.emit('before-quit', {preventDefault(){}}); events.push('quit'); };
  app.exit = code => events.push('exit:' + code);
  app.whenReady = async () => {};
  const runtime = startHealthRuntime({
    app, powerMonitor, argv: background ? ['app','--health-check'] : ['app'],
    open: () => events.push('window'),
    tick: async reason => {events.push(reason); await run?.();},
    onError: () => events.push('failed'),
    setTimer: (fn, ms) => { timer = fn; assert.equal(ms,900000); },
    deferExit: fn => { idle = fn; }
  });
  return {app, powerMonitor, events, runtime, idle:()=>idle?.(), timer:()=>timer?.()};
}

test('an unresolved interruption cannot report a successful background check even without a due slot',async()=>{
  const app=Object.assign(new EventEmitter(),{requestSingleInstanceLock:()=>true,whenReady:async()=>{},
    exit:code=>events.push(code),quit:()=>events.push(0)});
  const events=[];
  startHealthRuntime({app,argv:['--health-check'],powerMonitor:new EventEmitter(),
    tick:async()=>({enabled:true,issues:['interrupted'],missed:false}),deferExit:fn=>fn(),onError:assert.fail});
  await flush();
  assert.deepEqual(events,[1]);
});

test('a missed background backup exits nonzero; an ordinary check quits normally',async()=>{
  for(const missed of [true,false]){
    const events=[];
    const app=Object.assign(new EventEmitter(),{requestSingleInstanceLock:()=>true,whenReady:async()=>{},
      exit:code=>events.push(code),quit:()=>events.push(0)});
    startHealthRuntime({app,argv:['--health-check'],powerMonitor:new EventEmitter(),
      tick:async()=>({missed}),deferExit:fn=>fn(),onError:assert.fail});
    await flush();
    assert.deepEqual(events,[missed?1:0]);
  }
});

test('late background launch checks once without UI then exits; crash never loops', async () => {
  for (const fail of [false,true]) {
    const h = launch({run(){ if (fail) throw Error(); }});
    await flush(); h.idle();
    assert.deepEqual(h.events, fail ? ['startup','failed','exit:1'] : ['startup','quit']);
  }
  const other = launch({owner:false});
  await flush();
  assert.deepEqual(other.events,['exit:536870913']);
  assert.deepEqual(launch({owner:false,background:false}).events,['quit']);
});
test('secondary health wakes stay silent; interactive reopen cancels idle exit; resume and timer recheck', async () => {
  const h = launch();
  await flush();
  h.app.emit('second-instance',{},['app','--health-check']);
  await flush();
  h.app.emit('second-instance',{},['app']);
  h.idle();
  h.powerMonitor.emit('resume');
  await flush(); h.timer(); await flush();
  assert.deepEqual(h.events,['startup','wake','window','resume','timer']);
  h.app.emit('before-quit',{preventDefault(){}});
  h.timer(); h.powerMonitor.emit('resume'); await flush();
  assert.equal(h.events.length,5);
});
test('interactive owner coalesces bursts and defers Quit until active work settles', async () => {
  let release;
  const h=launch({background:false, run:()=>new Promise(resolve=>{release=resolve;})});
  await flush();
  for(let i=0;i<8;i++) h.powerMonitor.emit('resume');
  release(); await flush();
  assert.deepEqual(h.events,['window','startup','resume']);
  let prevented=false;
  h.app.emit('before-quit',{preventDefault(){prevented=true;}});
  assert.ok(prevented);
  release(); await flush();
  assert.deepEqual(h.events,['window','startup','resume','quit']);
});
test('background toast holds idle exit across wakes and click promotes the owner',async()=>{
  const h=launch();
  const {createAlerts}=require('../health-runtime');
  let toast;
  class Notification extends EventEmitter {
    constructor(){super();toast=this;}
    static isSupported(){return true;}
    show(){this.emit('show');}
  }
  const alerts=createAlerts(Notification,()=>h.runtime.open());
  await flush();
  alerts.deferExit(h.idle);
  assert.equal(await alerts.notify({title:'Offline',message:'Connect.'}),true);
  h.powerMonitor.emit('resume'); await flush();
  alerts.deferExit(h.idle);
  await new Promise(resolve=>setTimeout(resolve,1100));
  assert.deepEqual(h.events,['startup','resume']);
  toast.emit('click');
  assert.equal(h.runtime.interactive,true);
  h.idle();
  assert.equal(h.events.at(-1),'window');
});

test('overdue toast explains concurrent blockers without promising automatic retry',async()=>{
  let options;
  class Notification extends EventEmitter {
    constructor(value){super(); options=value;}
    static isSupported(){return true;}
    show(){this.emit('show'); this.emit('close');}
  }
  const alerts=require('../health-runtime').createAlerts(Notification,()=>{});
  for (const [issue,action] of Object.entries({access:/permission/,setup:/Settings/})) {
    assert.equal(await alerts.notify({issues:['offline',issue,'late'],overdueIncident:{reason:'offline'}}),true);
    for (const message of [options.body,options.toastXml]) {
      assert.match(message,/Reconnect your backup drive/);
      assert.match(message,action);
      assert.doesNotMatch(message,/try again automatically/);
    }
  }
});

test('overdueSupport promotes background owner and cold activation routes only overdue clicks',async()=>{
  let activate, toast;
  class Notification extends EventEmitter {
    constructor(options){super(); toast=this; this.options=options;}
    static isSupported(){return true;}
    static handleActivation(fn){activate=fn;}
    show(){this.emit('show');}
  }
  const h=launch(), routes=[];
  const create=()=>require('../health-runtime').createAlerts(Notification,route=>{
    h.runtime.open(); routes.push(route);
  });
  await flush();
  const alerts=create();
  alerts.registerActivation();
  assert.equal(await alerts.notify({overdueIncident:{reason:'offline'}}),true);
  const xml=toast.options.toastXml;
  toast.emit('click');
  assert.match(xml,/Reconnect your backup drive/);
  const args={type:'click',arguments:xml.match(/launch="([^"]+)"/)[1]};
  activate(args);
  assert.deepEqual(routes,['support:show']);
  h.idle();
  assert.equal(h.events.at(-1),'window');
  await alerts.notify({title:'Access',message:'Check permissions.'});
  toast.emit('click');
  assert.deepEqual(routes,['support:show','health:guide']);
  // A different process has no original Notification object.
  create().registerActivation();
  activate({...args,type:'reply'});
  activate({...args,arguments:args.arguments+'-other'});
  activate(args);
  assert.deepEqual(routes,['support:show','health:guide','support:show']);
});

test('cold support activation queued before ready opens a new background owner before idle exit',async()=>{
  const events=[];
  const app=Object.assign(new EventEmitter(),{requestSingleInstanceLock:()=>true,whenReady:async()=>{},
    quit:()=>events.push('quit')});
  const Notification={handleActivation(fn){
    fn({type:'click',arguments:'datasafe-overdue:00000000-0000-4000-8000-000000000001'});
  }};
  const alerts=require('../health-runtime').createAlerts(Notification,route=>{
    runtime.open();
    events.push(route);
  });
  const runtime=startHealthRuntime({app,powerMonitor:new EventEmitter(),argv:['--health-check'],
    open:()=>events.push('window'),tick:async()=>events.push('tick'),registerActivation:alerts.registerActivation,
    setTimer(){},deferExit:fn=>fn(),onError:assert.fail});
  assert.deepEqual(events,[]);
  await flush();
  assert.deepEqual(events,['window','support:show','tick']);
});

test('unsupported or suppressed notifications never force open support',async()=>{
  for (const supported of [true,false]){
    class Notification extends EventEmitter {
      static isSupported(){return supported;}
      show(){assert.equal(supported,true);this.emit('close');}
    }
    const alerts=require('../health-runtime').createAlerts(Notification,assert.fail);
    assert.equal(await alerts.notify({overdueIncident:{reason:'offline'}}),false);
  }
});

test('failed Windows toast never claims delivery',async()=>{
  class Notification extends EventEmitter {
    static isSupported(){return true;}
    show(){this.emit('failed');}
  }
  const alerts=require('../health-runtime').createAlerts(Notification,()=>assert.fail());
  assert.equal(await alerts.notify({title:'Offline',message:'Connect.'}),false);
});

test('store preserves exact bytes across replacements, only missing returns null', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'health-store-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=automationStore(()=>dir);
  assert.equal(store.read(),null);
  store.write({a:1}); store.write({b:'é',a:2});
  const file=path.join(dir,'backup-automation.json');
  assert.equal(fs.readFileSync(file,'utf8'),'{"b":"é","a":2}');
  assert.deepEqual(store.read(),{b:'é',a:2});
  for(const invalid of ['null','{']) {
    fs.writeFileSync(file,invalid); assert.throws(()=>store.read());
  }
});
test('only packaged task calls use fixed executable and require verified response', async ()=>{
  const calls=[];
  const run=async (...args)=>{calls.push(args);return {ok:true,data:{verified:false}};};
  await assert.rejects(healthTasks(false,'dev',run).install());
  assert.equal(calls.length,0);
  const tasks=healthTasks(true,'app.exe',run);
  await assert.rejects(tasks.install('other'));
  assert.deepEqual(calls[0].slice(0,2),['manage-health-task.ps1',['-Action','Install','-Executable','app.exe']]);
  await assert.rejects(tasks.remove());
  assert.equal((await tasks.inspect()).verified,false);
});
test('dashboard forced refresh cannot cancel in-flight verification', async ()=>{
  const calls=[];
  let release;
  const reader=serializeReader({refresh:n=>{calls.push(n);if(n===1)return new Promise(r=>{release=r;});}});
  const first=reader.refresh(1), second=reader.refresh(2);
  await flush(); assert.deepEqual(calls,[1]);
  release(); await Promise.all([first,second]); assert.deepEqual(calls,[1,2]);
});

test('packaged background owner forwards exact intent and snapshot, never UI or manual consent', async t=>{
  const vm=require('node:vm');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'health-main-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const events=[];
  const app=Object.assign(new EventEmitter(),{
    isPackaged:true, isReady:()=>true, getPath:()=>root, whenReady:async()=>{},
    setAppUserModelId(){}, disableHardwareAcceleration(){},
    requestSingleInstanceLock:()=>true, quit:()=>events.push('quit')
  });
  const electron={app,powerMonitor:new EventEmitter(),ipcMain:{handle(){}},
    BrowserWindow:class {constructor(){events.push('window');}},
    dialog:{showErrorBox(){events.push('dialog');}}};
  const workerCalls=[];
  const spawn=(exe,args,options)=>{
    const file=args[args.indexOf('-ConfigPath')+1];
    workerCalls.push({args,options,file,bytes:fs.readFileSync(file,'utf8')});
    const child=Object.assign(new EventEmitter(),{stdout:new EventEmitter(),stderr:new EventEmitter()});
    queueMicrotask(()=>child.emit('close',0));
    return child;
  };
  const digest='1'.repeat(64);
  const modules={
    electron, child_process:{spawn},
    './backup-service':{createBackupService:ports=>ports},
    './backup-controller':{createBackupController:({service})=>({
      tick:()=>service.runWorker({scheduledAppRun:true,scheduledIntentHash:digest,operationId:'op',
        config:{job:'é'},manualBetaRun:true,allowNewDestination:true})
    })}
  };
  const main=require.resolve('../main.js');
  const local=require('node:module').createRequire(main);
  vm.runInNewContext(fs.readFileSync(main,'utf8'),{
    require:key=>modules[key] || local(key),__dirname:path.dirname(main),
    process:{platform:'win32',env:{},resourcesPath:root,execPath:'app.exe',argv:['app','--health-check'],on(){}},
    setTimeout(){}, Buffer
  });
  await flush();
  assert.deepEqual(events,[]);
  assert.equal(workerCalls.length,1);
  const {args,options,file,bytes}=workerCalls[0];
  assert.equal(options.windowsHide,true);
  assert.equal(bytes,'{"job":"é"}');
  assert.equal(fs.existsSync(file),false);
  assert.deepEqual(Array.from(args.slice(args.indexOf('-AppOperationId'))),
    ['-AppOperationId','op','-ScheduledAppRun','-ScheduledIntentHash',digest]);
});
