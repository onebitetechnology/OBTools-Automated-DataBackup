(function () {
  'use strict';

  const apps = {
    chrome:'Google Chrome', edge:'Microsoft Edge', brave:'Brave', opera:'Opera', firefox:'Firefox',
    thunderbird:'Thunderbird', outlookClassic:'Classic Outlook', outlookNew:'New Outlook',
    outlookData:'Shared Outlook data'
  };
  const kinds = {
    bookmarks:'Bookmarks', profile:'Profile data', localMail:'Local mail',
    pst:'PST archives', ost:'OST caches', signatures:'Signatures', templates:'Templates'
  };
  const labels = {
    included:'Included', excluded:'Not included', review:'Needs review', unknown:'Unable to check'
  };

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
    const activity = get('activity'), elapsed = get('elapsed');
    let timer, unsubscribe;
    let generation = 0;
    let running = false;

    function line(parent, tag, text) {
      const node = root.createElement(tag);
      node.textContent = text;
      parent.append(node);
    }

    function render(report) {
      const anyData = report.apps.some(app => app.groups.some(group => group.count));
      status.textContent = report.partial
        ? 'Scan incomplete. Some locations or selections could not be checked. Counts and sizes may be incomplete.'
        : anyData ? 'Scan complete. Sizes are local estimates.' : 'No supported local data found in the locations checked.';
      line(results,'p','Check missing, mixed or uncertain selections in Protected items. Cloud mail may not be stored locally.');
      line(results,'p','Check browser sync separately. A profile copy does not guarantee access to passwords.');
      for (const app of report.apps) {
        const section = root.createElement('section');
        line(section,'h3',apps[app.id]);
        if (app.id !== 'outlookData') {
          line(section,'p',app.installation === 'detected' ? 'Installation detected' : 'Installation unknown');
        }
        if (app.id === 'outlookClassic' || app.id === 'outlookNew') {
          line(section,'p','See Shared Outlook data for local files.');
        } else if (!app.groups.length) {
          line(section,'p',report.partial ? 'No data confirmed in this incomplete scan.' : 'No local data found.');
        }
        for (const group of app.groups) {
          const count = group.count ? 'Count: ' + group.count : 'Count unavailable';
          line(section,'p',kinds[group.kind] + ' · ' + count + ' · ' + size(group.bytes) + ' — ' + labels[group.status]);
        }
        if (app.id === 'thunderbird') {
          line(section,'p','You may need to reconnect Thunderbird accounts after restoring local mail and settings.');
        }
        if (app.id === 'outlookData') {
          line(section,'p','Open PST archives with a compatible app. OST caches are not portable archives. Check mail sync before changing PCs.');
        }
        results.append(section);
      }
    }

    function busy(value) {
      running = value;
      standard.disabled = deep.disabled = value;
      stop.hidden = !value;
      activity.hidden = !value;
      if (!value) {
        clock.clearInterval(timer);
        unsubscribe?.();
        unsubscribe = undefined;
        elapsed.textContent = '';
      }
    }

    function invalidate(message = 'Settings may have changed. Scan again to check saved selections.') {
      generation++;
      if (running) {
        const returnFocus = root.activeElement === stop;
        Promise.resolve(api.cancelApplicationScan()).catch(() => {});
        busy(false);
        if (returnFocus) standard.focus();
      }
      results.replaceChildren();
      status.textContent = dialog.open ? message : '';
    }

    async function scan(mode) {
      if (running || !dialog.open) return;
      const current = ++generation;
      results.replaceChildren();
      busy(true);
      stop.focus();
      const title = mode === 'deep' ? 'Deep Scan' : 'Scan';
      status.textContent = title + ' in progress…';
      const started = clock.now();
      elapsed.textContent = '0s';
      let result;
      try {
        const runId = crypto.randomUUID();
        timer = clock.setInterval(() => {
          if (running && generation === current)
            elapsed.textContent = Math.floor((clock.now()-started)/1000) + 's';
        },1000);
        unsubscribe = api.onApplicationProgress(event => {
          if (!running || generation !== current || event?.runId !== runId ||
              Object.keys(event).length !== 2 || typeof event.phase !== 'string' ||
              !Object.hasOwn(phases,event.phase)) return;
          status.textContent = title + ': ' + phases[event.phase] + '…';
        });
        result = await api.scanApplications(mode,runId);
      } catch {
        // Desktop errors can contain private details. Only show local copy.
      }
      if (generation !== current) return;
      const returnFocus = root.activeElement === stop;
      busy(false);
      if (returnFocus) (mode === 'deep' ? deep : standard).focus();
      if (result?.ok) render(result.report);
      else if (result?.code === 'timeout')
        status.textContent = title + ' timed out. Try again or select Get help from One Bite.';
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
