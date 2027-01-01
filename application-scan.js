'use strict';

const browser = ['profile','bookmarks'];
const kinds = new Map([
  ['chrome',browser], ['edge',browser], ['brave',browser], ['firefox',browser], ['opera',browser],
  ['thunderbird',['profile','localMail']], ['outlookClassic',[]], ['outlookNew',[]],
  ['outlookData',['pst','ost','signatures','templates']]
]);

function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
}

function amount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

const reasonCodes = new Set(['cloudUnavailable','access','limit','settings','unsafe']);
function validReport(report, mode) {
  const keys = ['version','mode','partial','apps'];
  if (report && Object.hasOwn(report,'reasons')) {
    keys.push('reasons');
    const {reasons} = report;
    if (!Array.isArray(reasons) || reasons.length > reasonCodes.size ||
        (reasons.length && !report.partial) || new Set(reasons).size !== reasons.length ||
        !reasons.every(reason => reasonCodes.has(reason))) return false;
  }
  if (!exact(report,keys) || report.version !== 1 ||
      report.mode !== mode || typeof report.partial !== 'boolean' ||
      !Array.isArray(report.apps) || report.apps.length !== kinds.size) return false;
  const remaining = new Set(kinds.keys());
  for (const app of report.apps) {
    if (!exact(app,['id','installation','groups']) || !remaining.delete(app.id) ||
        !['detected','unknown'].includes(app.installation) || !Array.isArray(app.groups)) return false;
    const allowed = new Set(kinds.get(app.id));
    for (const group of app.groups) {
      if (!exact(group,['kind','count','bytes','status']) || !allowed.delete(group.kind) ||
          !amount(group.count) || !(group.bytes === null || amount(group.bytes)) ||
          !['included','excluded','review','unknown'].includes(group.status)) return false;
      if (!report.partial && (group.bytes === null || group.status === 'unknown')) return false;
      if ((group.bytes === null || !group.count) && ['included','excluded'].includes(group.status)) return false;
    }
  }
  return true;
}

function createApplicationScanService({spawn,exe,worker,configPath}) {
  let active, stopping;
  function cancel() {
    if (!active) return false;
    active('cancelled');
    return true;
  }

  async function scan(mode, onPhase = () => {}) {
    if (mode !== 'standard' && mode !== 'deep') return {ok:false,code:'invalid'};
    if (active || stopping) return {ok:false,code:'busy'};
    return new Promise(resolve => {
      let child, timer, size = 0, ended = false;
      const chunks = [];
      function stopped() {
        ended = true;
        if (stopping === child) stopping = null;
      }
      function finish(code, report) {
        // A killed worker may still emit data or close after a retry starts.
        if (active !== finish) return;
        active = null;
        clearTimeout(timer);
        if (code) {
          if (child && !ended) {
            // Settle the request promptly, but retain the slot if termination fails.
            stopping = child;
            try { if (child.kill()) stopping = null; } catch { /* Wait for exit or close. */ }
          }
          resolve({ok:false,code});
        } else resolve({ok:true,report});
      }
      const unavailable = () => finish('unavailable');
      active = finish;
      try {
        child = spawn(exe,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
          worker,'-Mode',mode,'-ConfigPath',configPath],
          {windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});
        child.once('exit', stopped);
        child.once('close', stopped);
        timer = setTimeout(() => finish('timeout'), mode === 'deep' ? 105000 : 25000);
        for (const source of [child,child.stdout,child.stderr]) source.on('error', unavailable);
        // Windows PowerShell and pwsh both write ASCII signals to redirected stderr.
        const signals = ['mail','browsers','folders','selections'].flatMap(p=>[p+'\r\n',p+'\n']);
        let signal = '', signalBytes = 0, phaseBytes = 0, searching = false, lastCount = -1, updates = 0;
        child.stderr.on('data', chunk => {
          if (active !== finish) return;
          signalBytes += Buffer.byteLength(chunk);
          // 90 seconds of search plus a final update (16 bytes each), and fixed phases.
          if (signalBytes > (mode === 'deep' ? 1520 : 64)) return unavailable();
          for (const char of Buffer.from(chunk).toString('latin1')) {
            signal += char;
            const countLine = searching && /^folders:(?:0|[1-9][0-9]{0,5})?\r?\n?$/.test(signal);
            if (!countLine && !signals.some(line=>line.startsWith(signal))) return unavailable();
            if (char === '\n') {
              const line = signal.trimEnd();
              if (countLine) {
                const digits = line.slice(8);
                const count = Number(digits);
                if (!digits || count > 250000 || count <= lastCount || ++updates > 91) return unavailable();
                lastCount = count;
                onPhase('folders',count);
              } else {
                phaseBytes += signal.length;
                if (phaseBytes > 64 || (line === 'folders' && mode !== 'deep')) return unavailable();
                searching = line === 'folders';
                onPhase(line);
              }
              signal = '';
              if (active !== finish) return;
            }
          }
        });
        child.stdout.on('data', chunk => {
          if (active !== finish) return;
          size += Buffer.byteLength(chunk);
          if (size > 65536) return unavailable();
          chunks.push(Buffer.from(chunk));
        });
        child.once('close', exit => {
          if (active !== finish) return;
          if (signal) return unavailable();
          if (exit === 2 && !size) return finish('cancelled'); // Settings changed during discovery.
          if (exit !== 0) return unavailable();
          try {
            const line = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
            if (/[\r\n]/.test(line)) return unavailable();
            const report = JSON.parse(line);
            if (!validReport(report,mode)) return unavailable();
            finish(null,report);
          } catch { unavailable(); }
        });
      } catch { unavailable(); }
    });
  }
  return {scan,cancel};
}

module.exports = {createApplicationScanService};
