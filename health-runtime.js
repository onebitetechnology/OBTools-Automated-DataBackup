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
  async function request(action) {
    const result = installedWindows && await run('manage-health-task.ps1',
      ['-Action', action, '-Executable', executable], { onProgress: () => {} });
    const verified = result?.ok && result.data?.verified === true;
    if (!verified && action !== 'Inspect') throw Error('Windows task could not be verified.');
    return { verified: Boolean(verified) };
  }
  return { inspect:()=>request('Inspect'), install:()=>request('Install'), remove:()=>request('Remove') };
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

function startHealthRuntime({ app, powerMonitor, argv = [], open, tick, onError,
  setTimer = setInterval, deferExit = fn => setTimeout(fn, 1000) }) {
  let ready = false, interactive = false, quitting = false, active = false, pending;
  let requested = !argv.includes('--health-check');
  const runtime = { open: show, get interactive() { return interactive; } };
  if (!app.requestSingleInstanceLock?.()) {
    app.quit();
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
      try { await tick(current); } catch (error) { onError(error); }
    }
    active = false;
    if (quitting) app.quit();
    else if (!interactive) deferExit(() => {
      if (!quitting && !interactive && !active) app.quit();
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
    return wake('startup');
  }).catch(error => { onError(error); app.quit(); });
  return runtime;
}

module.exports = { startHealthRuntime, healthTasks, automationStore, serializeReader };
