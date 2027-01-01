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
    active.finish('cancelled');
    return true;
  }

  async function scan(mode, onPhase = () => {}) {
    if (!['standard','deep','continue'].includes(mode)) return {ok:false,code:'invalid'};
    if (active && !active.paused) return {ok:false,code:'busy'};
    if (mode === 'continue') return active ? active.resume(onPhase) : {ok:false,code:'unavailable'};
    if (active) cancel();
    if (stopping) return {ok:false,code:'busy'};
    return new Promise(resolve => {
      let child, timer, output = '', ended = false;
      let signal = '', signalBytes = 0, phaseBytes = 0, searching = false, lastCount = -1, updates = 0;
      let countLimit = 250000;
      let progressEnded = false, interim;
      const session = {finish,paused:false,resume};
      function arm() {
        timer = setTimeout(() => finish('timeout'), mode === 'deep' ? 105000 : 25000);
      }
      function pauseIfReady() {
        // Either pipe can arrive first. Drain the last count before offering Continue.
        if (!progressEnded || !interim) return;
        if (ended) return unavailable();
        clearTimeout(timer);
        session.paused = true;
        resolve({ok:true,report:interim,canContinue:true});
      }
      function resume(nextPhase) {
        return new Promise(nextResolve => {
          session.paused = false;
          progressEnded = false;
          interim = null;
          resolve = nextResolve;
          onPhase = nextPhase;
          signalBytes = phaseBytes = updates = 0;
          countLimit = Math.max(0,lastCount) + 250000;
          arm();
          try { child.stdin.write('continue\n'); } catch { unavailable(); }
        });
      }
      function stopped() {
        ended = true;
        if (stopping === child) stopping = null;
        if (session.paused) unavailable();
      }
      function finish(code, report) {
        // A killed worker may still emit data or close after a retry starts.
        if (active !== session) return;
        active = null;
        clearTimeout(timer);
        if (code) {
          if (child && !ended) {
            // Settle the request promptly, but retain the slot if termination fails.
            stopping = child;
            try { if (child.kill()) stopping = null; } catch { /* Wait for exit or close. */ }
          }
          if (session.paused) onPhase('expired');
          else resolve({ok:false,code});
        } else resolve({ok:true,report});
      }
      const unavailable = () => finish('unavailable');
      active = session;
      try {
        child = spawn(exe,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
          worker,'-Mode',mode,'-ConfigPath',configPath],
          {windowsHide:true,shell:false,stdio:[mode === 'deep' ? 'pipe' : 'ignore','pipe','pipe']});
        child.once('exit', stopped);
        child.once('close', stopped);
        arm();
        if (mode === 'deep') child.stdin.on('error', unavailable);
        for (const source of [child,child.stdout,child.stderr]) source.on('error', unavailable);
        // Windows PowerShell and pwsh both write ASCII signals to redirected stderr.
        const signals = ['mail','browsers','folders','selections','paused'].flatMap(p=>[p+'\r\n',p+'\n']);
        child.stderr.on('data', chunk => {
          // Stderr can trail a PAUSED line on stdout, even mid-signal.
          if (active !== session) return;
          signalBytes += Buffer.byteLength(chunk);
          // 91 "folders:<count>\r\n" updates plus fixed phases. Only digits grow across slices.
          const budget = mode === 'deep' ? 64 + 91 * (10 + String(countLimit).length) : 64;
          if (signalBytes > budget) return unavailable();
          for (const char of Buffer.from(chunk).toString('latin1')) {
            if (progressEnded) return unavailable();
            signal += char;
            const countLine = searching && /^folders:(?:0|[1-9][0-9]{0,15})?\r?\n?$/.test(signal);
            if (!countLine && !signals.some(line=>line.startsWith(signal))) return unavailable();
            if (char === '\n') {
              const line = signal.trimEnd();
              if (countLine) {
                const digits = line.slice(8);
                const count = Number(digits);
                if (!digits || !amount(count) || count > countLimit || count <= lastCount || ++updates > 91) return unavailable();
                lastCount = count;
                onPhase('folders',count);
              } else {
                phaseBytes += signal.length;
                if (phaseBytes > 64 || (mode !== 'deep' && ['folders','paused'].includes(line))) return unavailable();
                if (line === 'paused') progressEnded = true;
                else {
                  searching = line === 'folders';
                  onPhase(line);
                }
              }
              signal = '';
              if (active !== session) return;
            }
          }
          pauseIfReady();
        });
        child.stdout.on('data', chunk => {
          if (active !== session) return;
          if (interim || output.length + Buffer.byteLength(chunk) > 65536) return unavailable();
          // The report schema contains only ASCII keys, enums and integers.
          const data = Buffer.from(chunk).toString('latin1');
          output += data;
          if (!data.includes('\n')) return;
          const line = output.replace(/\r?\n$/, '');
          if (/[\r\n]/.test(line)) return unavailable();
          if (line.trimStart().startsWith('{')) return; // Final report requires a clean exit.
          if (!line.startsWith('PAUSED ') || mode !== 'deep' || ended) return unavailable();
          try {
            const report = JSON.parse(line.slice(7));
            if (!validReport(report,mode) || !report.partial) return unavailable();
            interim = report;
            output = '';
            pauseIfReady();
          } catch { unavailable(); }
        });
        child.once('close', exit => {
          if (active !== session) return;
          if (signal || progressEnded || interim) return unavailable();
          if (exit === 2 && !output) return finish('cancelled'); // Settings changed during discovery.
          if (exit !== 0) return unavailable();
          try {
            const line = output.replace(/\r?\n$/, '');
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
