const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function automationStore(directory) {
  const file = () => path.join(directory(), 'backup-automation.json');
  return {
    read() {
      try {
        const state = JSON.parse(fs.readFileSync(file(), 'utf8'));
        if (state === null) throw Error('Invalid backup automation state.');
        return state;
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    write(state) {
      const target = file();
      const temp = target + '.' + randomUUID();
      const fd = fs.openSync(temp, 'wx');
      try {
        try {
          fs.writeFileSync(fd, JSON.stringify(state), 'utf8');
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        fs.renameSync(temp, target);
      } catch (error) {
        try { fs.unlinkSync(temp); } catch {}
        throw error;
      }
    }
  };
}

function healthTasks(installedWindows, executable, run) {
  async function request(action, timing) {
    const args = ['-Action', action, '-Executable', executable];
    if (timing) {
      const {after,schedule,verifiedMs,attemptMs} = timing;
      args.push('-AfterMs',String(after),'-LocalTime',schedule.time,'-Weekday',
        schedule.frequency === 'weekly' ? schedule.dayOfWeek : 'daily',
        '-VerifiedMs',String(verifiedMs),'-AttemptMs',String(attemptMs));
    }
    const result = installedWindows && await run('manage-health-task.ps1',
      args, { onProgress: () => {} });
    const verified = result?.ok && result.data?.verified === true;
    if (!verified && action !== 'Inspect') throw Error('Windows task could not be verified.');
    return { verified: Boolean(verified), calendar: result?.data?.calendar ?? null };
  }
  return { inspect:timing=>request('Inspect',timing), install:()=>request('Install'), remove:()=>request('Remove') };
}

// Forced reads supersede one another in the catalog reader. Queue only
// these reads, so UI refresh is still possible during a long worker run.
function serializeReader(reader) {
  let queue = Promise.resolve();
  return { ...reader, refresh(...args) {
    const next = queue.then(() => reader.refresh(...args));
    queue = next.catch(() => {});
    return next;
  }};
}

function startHealthRuntime({ app, powerMonitor, argv = [], open, tick, onError, registerActivation,
  setTimer = setInterval, deferExit = fn => setTimeout(fn, 1000) }) {
  let ready = false, interactive = false, quitting = false, active = false, pending;
  let requested = !argv.includes('--health-check');
  let failed = false;
  const runtime = { open: show, get interactive() { return interactive; } };
  if (!app.requestSingleInstanceLock?.()) {
    // 0x20000001: another instance owns this check. Only its log can
    // confirm the result; do not report a successful check to Scheduler.
    if (!requested) app.exit(0x20000001);
    else app.quit();
    return runtime;
  }
  function show() {
    if (quitting) return;
    requested = true;
    if (!ready) return;
    if (!interactive) {
      interactive = true;
      setTimer(() => wake('timer'), 15 * 60 * 1000);
    }
    open();
  }
  async function wake(reason) {
    if (!ready || quitting) return;
    pending = reason;
    if (active) return;
    active = true;
    while (pending && !quitting) {
      const current = pending;
      pending = null;
      try {
        const result = await tick(current);
        failed = Boolean(result?.missed || result?.checkFailed ||
          (result?.enabled && result.issues?.includes('interrupted')));
      } catch (error) { failed = true; onError(error); }
    }
    active = false;
    if (quitting) app.quit();
    else if (!interactive) deferExit(() => {
      if (!quitting && !interactive && !active) {
        if (failed) app.exit(1);
        else app.quit();
      }
    });
  }
  app.on('before-quit', event => {
    quitting = true;
    if (active) event.preventDefault();
  });
  app.on('second-instance', (_event, args) => {
    if (args.includes('--health-check')) wake('wake');
    else show();
  });
  app.whenReady().then(() => {
    ready = true;
    powerMonitor.on('resume', () => wake('resume'));
    app.on('activate', () => { if (interactive) show(); });
    if (requested) show();
    registerActivation?.();
    return wake('startup');
  }).catch(error => { onError(error); app.quit(); });
  return runtime;
}

// Windows can keep a notification in Action Center after its banner disappears.
// Hold the background owner briefly, not the controller's backup queue.
function createAlerts(Notification, open) {
  const pending = new Set();
  // Electron can report the same click via both the object and the Windows
  // activation handler. A random launch token carries no customer information.
  let lastActivation;
  function activate(token) {
    if (token === lastActivation) return;
    lastActivation = token;
    open('support:show');
  }
  function registerActivation() {
    try {
      Notification?.handleActivation?.(details => {
        if (details?.type === 'click' &&
            /^datasafe-overdue:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(details.arguments)) {
          activate(details.arguments);
        }
      });
    } catch { /* Instance clicks and the dashboard remain available. */ }
  }
  let idle, timer;
  function scheduleExit() {
    clearTimeout(timer);
    if (idle && !pending.size) timer = setTimeout(() => {
      if (!pending.size) idle();
    }, 1000);
  }
  async function notify(alert) {
    try {
      if (!Notification.isSupported()) return false;
      const warning = alert.overdueIncident && require('./backup-view').overdueSupport(alert);
      const token = warning && 'datasafe-overdue:' + randomUUID();
      const options = {title:alert.title, body:alert.message};
      if (warning) {
        options.title = 'DataSafe · Backup overdue';
        options.body = warning.message;
        const body = warning.message.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        options.toastXml = `<toast launch="${token}"><visual><binding template="ToastGeneric"><text>${options.title}</text><text>${body}</text></binding></visual></toast>`;
      }
      const toast = new Notification(options);
      return await new Promise(resolve => {
        pending.add(toast);
        let timeout;
        function release() {
          if (!pending.delete(toast)) return;
          clearTimeout(timeout);
          resolve(false);
          scheduleExit();
        }
        timeout = setTimeout(release, 5000);
        toast.once('show', () => {
          if (!pending.has(toast)) return;
          clearTimeout(timeout);
          timeout = setTimeout(release, 120000);
          resolve(true);
        });
        toast.once('failed', release);
        toast.once('close', release);
        toast.once('click', () => {
          release();
          if (token) activate(token);
          else open('health:guide');
        });
        try { toast.show(); } catch { release(); }
      });
    } catch { return false; }
  }
  return {notify, registerActivation, deferExit(fn) { idle = fn; scheduleExit(); }};
}

module.exports = { startHealthRuntime, healthTasks, automationStore, serializeReader, createAlerts };
