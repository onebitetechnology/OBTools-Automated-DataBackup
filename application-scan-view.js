(function () {
  'use strict';

  const apps = {
    chrome:'Google Chrome', edge:'Microsoft Edge', brave:'Brave', opera:'Opera', firefox:'Firefox',
    thunderbird:'Thunderbird', outlookClassic:'Classic Outlook', outlookNew:'New Outlook',
    outlookData:'Shared Outlook data'
  };
  const kinds = {
    bookmarks:'Bookmark collections', profile:'Profile data', localMail:'Local mail',
    pst:'Local mail archives (PST)', ost:'Offline mail caches (OST)', signatures:'Signatures', templates:'Templates'
  };
  const labels = {
    included:'Included', excluded:'Not included', review:'Needs review', unknown:'Unable to check'
  };
  const priority = {unknown:0, excluded:1, review:2, included:3};
  const deepHint = ' Select Deep Scan to allow more time. It may still stop early.';

  function partialWarning(reasons = []) {
    const parts = [];
    if (reasons.includes('limit')) parts.push('The scan reached its limit.');
    const access = reasons.includes('access'), unsafe = reasons.includes('unsafe');
    if (access || unsafe) {
      const why = [access && 'unavailable', unsafe && 'skipped for safety'].filter(Boolean);
      parts.push('Some folders were ' + why.join(' or ') + '.');
    }
    if (reasons.includes('settings')) parts.push('Some settings could not be checked.');
    if (reasons.includes('cloudUnavailable'))
      parts.push('For OneDrive, check what is available locally in File Explorer.');
    if (!parts.length) parts.push('Some locations or selections could not be checked.');
    parts.push('Review your saved selections in Protected items or get help from One Bite.');
    return parts.join(' ');
  }

  function rank(app) {
    return Math.min(4, ...app.groups.map(group => priority[group.status]));
  }

  function describe(group) {
    if (!group.count) return kinds[group.kind] + ' · Count unavailable';
    if (group.kind === 'bookmarks')
      return group.count === 1 ? '1 bookmark collection' : group.count + ' bookmark collections';
    return kinds[group.kind] + ' · Count: ' + group.count;
  }

  function size(bytes) {
    if (bytes === null) return 'Size unavailable';
    const units = ['B','KB','MB','GB','TB'];
    let i = 0;
    while (bytes >= 1024 && i < units.length - 1) {
      bytes /= 1024;
      i++;
    }
    return Number(bytes.toFixed(1)) + ' ' + units[i];
  }

  const phases = {
    browsers:'Checking browser profiles', mail:'Checking email data',
    folders:'Searching local folders', selections:'Checking saved selections'
  };
  const defaultClock = {
    now:()=>performance.now(),
    setInterval:(tick,ms)=>setInterval(tick,ms),
    clearInterval:id=>clearInterval(id)
  };

  function mount({root, api, onHelp, clock = defaultClock}) {
    const get = id => root.getElementById('application-scan-' + id);
    const open = get('open');
    const supported = typeof api?.scanApplications === 'function' && typeof api?.cancelApplicationScan === 'function';
    open.hidden = !supported;
    if (!supported) return {invalidate() {}};

    const dialog = get('dialog'), results = get('results'), status = get('status');
    const standard = get('standard'), deep = get('deep'), stop = get('stop');
    const resume = get('continue');
    const activity = get('activity'), elapsed = get('elapsed'), folders = get('folders');
    let timer, unsubscribe;
    let generation = 0;
    let running = false, paused = false, lastCount = 0;

    function line(parent, tag, text) {
      const node = root.createElement(tag);
      node.textContent = text;
      parent.append(node);
      return node;
    }

    function render(report) {
      results.replaceChildren();
      status.className = report.partial ? 'scan-incomplete' : '';
      const anyData = report.apps.some(app => app.groups.some(group => group.count));
      status.textContent = report.partial
        ? 'Scan incomplete. Results cover only what was checked. Counts and sizes may be low.'
        : anyData ? 'Scan complete. Sizes are local estimates.' : 'No supported local data found in the locations checked.';
      if (report.partial) {
        if (report.mode === 'standard' && report.reasons?.includes('limit'))
          status.textContent += deepHint;
        line(results,'p',partialWarning(report.reasons)).className = 'scan-warnings';
      }
      const findings = [], other = [];
      for (const app of report.apps) {
        if (app.installation === 'detected' || app.groups.length) findings.push(app);
        else other.push(app);
      }
      if (findings.some(app => app.groups.length)) {
        const review = report.partial ? '' : ' Review selections in Protected items.';
        line(results,'p','Included means selected in your saved backup settings. It does not confirm a backup or guarantee recovery.' + review);
      }
      const sharedOutlook = findings.some(app => app.id === 'outlookData' && app.groups.length);
      for (const app of findings.sort((a,b) => rank(a) - rank(b))) {
        const section = root.createElement('section');
        line(section,'h3',apps[app.id]);
        if (app.id !== 'outlookData') {
          line(section,'p',app.installation === 'detected' ? 'Installation detected' : 'Installation unknown');
        }
        if (sharedOutlook && (app.id === 'outlookClassic' || app.id === 'outlookNew')) {
          line(section,'p','See Shared Outlook data for local files.');
        } else if (!app.groups.length) {
          line(section,'p',report.partial ? 'No data confirmed in this incomplete scan.' : 'No local data found.');
        }
        for (const group of [...app.groups].sort((a,b) => priority[a.status] - priority[b.status])) {
          const row = line(section,'p',describe(group) + ' · ' + size(group.bytes) + ' ');
          line(row,'span',labels[group.status]).className = 'scan-badge scan-' + group.status;
        }
        if (app.id === 'thunderbird') {
          line(section,'p','You may need to reconnect Thunderbird accounts after restoring local mail and settings.');
        }
        if (app.id === 'outlookData') {
          line(section,'p','Open PST archives with a compatible mail app. OST files are offline copies, not portable archives. Check mail sync before changing PCs.');
        }
        results.append(section);
      }
      if (other.length) {
        const details = root.createElement('details');
        const summary = report.partial ? 'Other apps: unconfirmed' : 'Other checks: no evidence found';
        line(details,'summary',summary + ' (' + other.length + ')');
        line(details,'p',other.map(app => apps[app.id]).join(', '));
        results.append(details);
      }
      line(results,'p','This local check cannot verify cloud sync. Cloud mail may not be stored on this PC. A browser profile copy does not guarantee access to passwords.');
    }

    function setState(state) {
      running = state === 'running';
      paused = state === 'paused';
      standard.disabled = deep.disabled = running;
      stop.hidden = !running && !paused;
      resume.hidden = !paused;
      activity.hidden = !running;
      if (!paused) {
        unsubscribe?.();
        unsubscribe = undefined;
      }
      if (!running) {
        clock.clearInterval(timer);
        elapsed.textContent = '';
      }
      if (!running && !paused) {
        lastCount = 0;
        folders.textContent = '';
      }
    }

    function unavailable(code) {
      const returnFocus = root.activeElement === resume || root.activeElement === stop;
      setState('idle');
      status.className = 'scan-incomplete';
      if (code === 'cancelled') {
        results.replaceChildren();
        status.textContent = 'Settings may have changed. Start a new Deep Scan to check saved selections.';
      } else {
        status.textContent = 'Scan incomplete. This scan can no longer continue. Start a new Deep Scan to check again.';
      }
      if (returnFocus) deep.focus();
    }

    function invalidate(message = 'Settings may have changed. Scan again to check saved selections.') {
      generation++;
      if (running || paused) {
        const returnFocus = root.activeElement === stop || root.activeElement === resume;
        Promise.resolve(api.cancelApplicationScan()).catch(() => {});
        setState('idle');
        if (returnFocus) standard.focus();
      }
      results.replaceChildren();
      status.className = '';
      status.textContent = dialog.open ? message : '';
    }

    async function scan(mode) {
      const continuing = mode === 'continue';
      if (running || !dialog.open || (continuing && !paused)) return;
      if (!continuing) invalidate('');
      const current = ++generation;
      setState('running');
      stop.focus();
      const title = mode === 'standard' ? 'Scan' : 'Deep Scan';
      status.textContent = title + ' in progress…';
      const started = clock.now();
      elapsed.textContent = '0s';
      let result, expired = false;
      try {
        const runId = crypto.randomUUID();
        timer = clock.setInterval(() => {
          if (running && generation === current)
            elapsed.textContent = Math.floor((clock.now()-started)/1000) + 's';
        },1000);
        unsubscribe = api.onApplicationProgress(event => {
          if (generation !== current || event?.runId !== runId || Array.isArray(event) ||
              !Object.hasOwn(event,'runId') || !Object.hasOwn(event,'phase') || typeof event.phase !== 'string') return;
          if (event.phase === 'expired' && Object.keys(event).length === 2) {
            // Worker exit can reach the dialog before the pause response.
            expired = true;
            if (paused) unavailable();
            return;
          }
          if (!running || !Object.hasOwn(phases,event.phase)) return;
          const counted = Object.hasOwn(event,'foldersChecked'), count = event.foldersChecked;
          if (Object.keys(event).length !== (counted ? 3 : 2) ||
              (event.phase === 'folders' && mode === 'standard')) return;
          if (counted) {
            if (event.phase !== 'folders' || !Number.isSafeInteger(count) || count < lastCount ||
                (!continuing && count > 250000)) return;
            lastCount = count;
            folders.textContent = count.toLocaleString() + (count === 1 ? ' folder checked' : ' folders checked');
          }
          const message = title + ': ' + phases[event.phase] + '…';
          if (status.textContent !== message) status.textContent = message;
        });
        result = await api.scanApplications(mode,runId);
      } catch {
        // Desktop errors can contain private details. Only show local copy.
      }
      if (generation !== current) return;
      const returnFocus = root.activeElement === stop;
      if (result?.ok) render(result.report);
      if (result?.ok && result.canContinue === true && result.report.partial && mode !== 'standard') {
        if (expired) return unavailable();
        setState('paused');
        if (lastCount === 0) folders.textContent = '0 folders checked';
        status.textContent = "There are more folders to check. You can continue scanning or review what we've found so far.";
        if (returnFocus) resume.focus();
        return;
      }
      if (continuing && !result?.ok) return unavailable(result?.code);
      setState('idle');
      if (returnFocus) (mode === 'standard' ? standard : deep).focus();
      if (result?.ok) return;
      if (result?.code === 'timeout')
        status.textContent = mode === 'standard'
          ? 'Scan timed out.' + deepHint + ' You can also try again or select Get help from One Bite.'
          : 'Deep Scan timed out. Review your selections in Protected items or select Get help from One Bite.';
      else status.textContent = result?.code === 'busy'
        ? 'Another scan is still running. Please try again shortly.'
        : 'Unable to complete the scan. Please try again or contact One Bite.';
    }

    function close() {
      invalidate('');
      dialog.close();
      open.focus();
    }
    open.addEventListener('click', () => {
      dialog.showModal();
      standard.focus();
    });
    standard.addEventListener('click', () => scan('standard'));
    deep.addEventListener('click', () => scan('deep'));
    resume.addEventListener('click', () => scan('continue'));
    stop.addEventListener('click', () => invalidate('Scan stopped. You can scan again.'));
    get('close').addEventListener('click', close);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      close();
    });
    get('help').addEventListener('click', () => {
      close();
      onHelp();
    });
    return {invalidate};
  }

  if (typeof module !== 'undefined') module.exports = {mount};
  else window.ApplicationScanView = {mount};
})();
