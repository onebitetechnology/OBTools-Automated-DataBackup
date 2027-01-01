const { getBackupFormat, normalizeBackupDestination } = require('./backup-format');
const winPath = require('node:path').win32;
const { createHash } = require('node:crypto');

function sourceFingerprint(config) {
  return createHash('sha256').update(JSON.stringify(config.jobs.filter(job => job.enabled))).digest('hex');
}

const activities = ['scanning', 'copying', 'verifying', 'applying'];
const count = value => Number.isSafeInteger(value) && value >= 0;

function matchesVerification(data, baseline, committedAt) {
  const counts = data.scanCounts;
  if (!data.baseline || Object.keys(data.baseline).length !== Object.keys(baseline).length ||
    !Object.entries(baseline).every(([k, v]) => data.baseline[k] === v) ||
    data.transactionId !== baseline.transactionId || data.committedAt !== committedAt ||
    data.freshScan !== true || data.fullTreeVerified !== true || data.failureCode !== null ||
    data.recoveryAction !== 'none' || !Array.isArray(data.warnings) || data.warnings.length ||
    data.copyBytes !== 0 || data.historyCounts?.previousVersions !== 0 || data.historyCounts?.deletedFiles !== 0 ||
    Object.keys(data.historyCounts).length !== 2 ||
    !count(data.bytesVerified) || !count(data.filesVerified) || !count(counts?.directories) ||
    Object.keys(counts).length !== 8 || counts.files !== data.filesVerified || counts.unchanged !== counts.files ||
    !['sourceErrors', 'added', 'contentChanged', 'metadataChanged', 'moved'].every(k => counts[k] === 0)) return false;
  return true;
}

const maxDuration = 7 * 86400000;
const metrics = ['filesChecked', 'bytesScanned', 'copyFiles', 'copyBytes', 'verifyFiles', 'verifyBytes'];

function validRun(run) {
  return run && typeof run.key === 'string' && /^[a-f0-9]{64}$/.test(run.key) &&
    Object.keys(run).length === 1 + activities.length + metrics.length &&
    activities.every(k => count(run[k]) && run[k] <= maxDuration) &&
    metrics.every(k => count(run[k]));
}

function median(values) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length ? (values[mid] + values[(values.length - 1) - mid]) / 2 : 0;
}

function verificationRuns(saved) {
  if (!Array.isArray(saved)) return [];
  return saved.slice(-5).filter(h => h && Object.keys(h).length === 4 &&
    typeof h.key === 'string' && /^[a-f0-9]{64}$/.test(h.key) && count(h.bytes) &&
    count(h.files) && h.files && count(h.ms) && h.ms > 0 && h.ms <= maxDuration);
}

function consistentSpeed(samples) {
  if (samples.length < 5) return 0;
  const end = samples.at(-1), span = end.now - samples[0].now;
  if (span < 8000) return 0;
  const speed = (end.done - samples[0].done) / span;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    const intervalRate = (b.done - a.done) / (b.now - a.now);
    if (Math.abs(intervalRate - speed) > speed * 0.25) return 0;
  }
  return speed;
}

function measureChecking(key, history) {
  let first, last, previous, interrupted = false;
  const samples = [];
  function observe(work, now) {
    const { activity, filesChecked, bytesScanned, verifiedBytes, verifiedFiles,
      verificationTotalBytes: bytes, verificationTotalFiles: files } = work;
    if (![verifiedBytes, verifiedFiles, bytes, files].every(count) ||
        bytes !== bytesScanned || files !== filesChecked || verifiedBytes > bytes || verifiedFiles > files ||
        (verifiedFiles === files && verifiedBytes !== bytes) ||
        (previous && (bytes !== previous.bytesScanned || files !== previous.filesChecked ||
          verifiedBytes < previous.verifiedBytes || verifiedFiles < previous.verifiedFiles ||
          (verifiedBytes === previous.verifiedBytes && verifiedFiles === previous.verifiedFiles)))) return;
    if (!previous) {
      first = now;
      interrupted = Boolean(verifiedBytes || verifiedFiles);
    }
    if (now < last) { interrupted = true; return; }
    // File counts can advance for empty files while unread bytes remain.
    // Keep event ordering separate from the last advance in the rate's unit.
    const total = bytes || files, done = bytes ? verifiedBytes : verifiedFiles;
    const advance = samples.at(-1);
    const stalled = advance && now - advance.now >= 30000;
    if (stalled) interrupted = true;
    if (advance?.done !== done) {
      if (stalled || now === advance?.now) samples.length = 0;
      samples.push({now, done});
      while (samples.length > 5 && now - samples[1].now >= 8000) samples.shift();
    }
    last = now;
    previous = work;
    const comparable = history.filter(h => h.key === key &&
      h.files >= files / 2 && h.files <= files * 2 && h.bytes >= bytes / 2 && h.bytes <= bytes * 2);
    const learned = interrupted ? 0 : median(comparable.map(h => (h.bytes || h.files) / h.ms));
    const speed = stalled ? 0 : consistentSpeed(samples) || learned;
    const remaining = speed && (total - done) / speed;
    return { activity, filesChecked, verifiedBytes, verifiedFiles, verificationTotalBytes: bytes,
      verificationTotalFiles: files, sampledAt: new Date(now).toISOString(),
      ...(remaining > 0 && remaining <= maxDuration ?
        {etaSeconds: Math.ceil(remaining / 1000), etaScope:'checking',
          etaSampledAt: new Date(samples.at(-1).now).toISOString()} : {etaSeconds:null}) };
  }
  function finish(now, data) {
    if (!previous || interrupted || now < last || now - last >= 30000) return;
    const { verifiedBytes:bytes, verifiedFiles:files, filesChecked, bytesScanned } = previous;
    if (files !== filesChecked || bytes !== bytesScanned || files !== data.filesVerified || bytes !== data.bytesVerified) return;
    return verificationRuns([{ key, bytes, files, ms:last-first }])[0];
  }
  return { observe, finish };
}

// Durations and rates use milliseconds throughout. Only an independently
// confirmed clean result can promote this operation's observations to history.
function measureBackup(config, saved, started, hasPreviousTree, verificationHistory) {
  const key = createHash('sha256').update(JSON.stringify([config.destination.id,
    config.destination.volumeUniqueId, getBackupFormat(config), sourceFingerprint(config)])).digest('hex');
  const history = saved.filter(run => run.key === key);
  const checking = measureChecking(key, verificationHistory);
  const run = { key };
  const samples = [];
  let previous, phaseStart, last = started, rate = 0, reliable = true;
  function comparableHistory() {
    const fields = ['bytesScanned', 'filesChecked', 'copyFiles', 'copyBytes'];
    if (run.verifyFiles !== undefined) fields.push('verifyFiles', 'verifyBytes');
    return history.filter(h => fields.every(field =>
      h[field] >= run[field] / 4 && h[field] <= run[field] * 4));
  }

  function applyDuration(comparable) {
    return median(comparable.map(h => h.applying * Math.max(
      h.bytesScanned ? run.bytesScanned / h.bytesScanned : 0,
      h.filesChecked ? run.filesChecked / h.filesChecked : 0
    )));
  }

  function estimate(work, elapsed, unit) {
    const { activity } = work;
    // Until the scan ends we don't know how much of this tree changed.
    if (activity === 'scanning') return null;
    const comparable = comparableHistory();
    const overhead = applyDuration(comparable);
    if (activity === 'applying') return { ms: overhead - elapsed, scope: 'total' };

    const total = work[unit + 'Total'], left = total - work[unit + 'Done'];
    const copy = activity === 'copying';
    if (!overhead) {
      if (!copy || !left || unit !== 'bytes') return null;
      if (rate) return { ms: left / rate, scope: 'copy' };
      // Four advances across eight seconds; a short burst must not set the pace.
      const speed = consistentSpeed(samples);
      return speed ? { ms: left / speed, scope: 'copy' } : null;
    }
    // Verification may include files not copied. Until its plan arrives,
    // scale the entire learned read time by the known copy workload.
    const field = (copy ? 'copy' : 'verify') + (unit === 'bytes' ? 'Bytes' : 'Files');
    function historicalDuration(stage) {
      return median(comparable.map(h => total ? h[stage] * total / h[field] : h[stage]));
    }
    const verification = historicalDuration('verifying');
    const duration = copy ? historicalDuration('copying') : verification;
    const speed = rate || (duration && total / duration);
    if (left && !speed) return null;
    const remaining = left ? left / speed : 0;
    return { ms: remaining + (copy ? verification : 0) + overhead, scope: 'total' };
  }

  function observe(phase, work, now) {
    const { activity, filesChecked, bytesScanned } = work;
    if (phase === 'checking' && activity === phase && count(filesChecked) && count(bytesScanned) &&
        (!previous || ['scanning','checking'].includes(previous.activity)) && Number.isFinite(now) && now >= last &&
        !(filesChecked < previous?.filesChecked || bytesScanned < previous?.bytesScanned)) {
      const legacy = !['verifiedBytes','verifiedFiles','verificationTotalBytes','verificationTotalFiles'].some(k => k in work);
      if (legacy && previous?.activity === 'checking') return;
      const timing = legacy ? { activity, filesChecked, sampledAt: new Date(now).toISOString(), etaSeconds: null }
        : checking.observe(work, now);
      if (!timing) return;
      reliable = false;
      previous = work;
      return timing;
    }
    if (previous?.activity === 'checking') return;
    const index = activities.indexOf(activity);
    const staging = index === 1 || index === 2;
    const changed = previous?.activity !== activity;
    if (index < 0 || phase !== (staging ? 'staging' : activity) ||
        index < activities.indexOf(previous?.activity) || !count(filesChecked) ||
        filesChecked < previous?.filesChecked || (bytesScanned !== undefined &&
          (!count(bytesScanned) || bytesScanned < previous?.bytesScanned))) return;
    if (staging && ['files', 'bytes'].some(unit => {
      const done = unit + 'Done', total = unit + 'Total';
      return !count(work[done]) || !count(work[total]) || work[done] > work[total] ||
        (!changed && (work[done] < previous[done] || work[total] !== previous[total]));
    })) return;

    if (!Number.isFinite(now)) {
      samples.length = 0;
      rate = 0;
      reliable = false;
      return { activity, filesChecked, sampledAt: new Date(last).toISOString(), etaSeconds: null };
    }
    const gap = now - last;
    const unit = work.bytesTotal ? 'bytes' : 'files';
    const applying = activity === 'applying';
    if (applying && ((work.saveSteps !== undefined && !count(work.saveSteps)) ||
        (!changed && (!count(work.saveSteps) || work.saveSteps <= (previous.saveSteps ?? 0) ||
          filesChecked !== previous.filesChecked || bytesScanned !== previous.bytesScanned)))) return;
    const counter = staging ? unit + 'Done' : applying ? 'saveSteps' : 'filesChecked';
    const stale = previous && gap >= 30000;
    if (gap < 0 || stale) reliable = false;
    if (changed) {
      if (previous) run[previous.activity] = now - phaseStart;
      if (staging) {
        const prefix = activity === 'copying' ? 'copy' : 'verify';
        run[prefix + 'Files'] = work.filesTotal;
        run[prefix + 'Bytes'] = work.bytesTotal;
      }
      phaseStart = now;
    }
    const interrupted = !changed && (gap <= 0 || stale || work[counter] === previous[counter]);
    rate = 0;
    if (changed || interrupted) samples.length = 0;
    if (staging) {
      // Weight by elapsed time across roughly 30s, retaining the point
      // straddling the boundary so sparse updates don't shrink the window.
      samples.push({ now, done: work[counter] });
      while (samples.length > 4 && now - samples[1].now >= 30000) samples.shift();
      const span = now - samples[0].now;
      if (samples.length >= 4 && span >= 20000) {
        rate = (work[counter] - samples[0].done) / span;
      }
    }
    run.filesChecked = filesChecked;
    run.bytesScanned = bytesScanned;
    previous = work;
    last = now;
    const eta = gap < 0 || stale || interrupted ? null : estimate(work, now - phaseStart, unit);
    return { activity, filesChecked, sampledAt: new Date(now).toISOString(),
      ...(activity === 'copying' ? { bytesDone: work.bytesDone, bytesTotal: work.bytesTotal } : {}),
      ...(activity === 'copying' && work.filesTotal === 0 ? { noFilesToCopy: true } : {}),
      ...(eta?.ms > 0 && eta.ms <= maxDuration ?
        { etaSeconds: Math.ceil(eta.ms / 1000), etaScope: eta.scope } : { etaSeconds: null }) };
  }

  function finish(now) {
    if (!reliable || previous?.activity !== 'applying' || now < last) return;
    run.applying = now - phaseStart;
    // New workers report journal progress. Don't learn from a long silent tail.
    if (count(previous.saveSteps) && now - last >= 30000) return;
    // Legacy workers may be silent throughout final tree checks.
    const scanAllowance = run.scanning * (hasPreviousTree ? 3 : 2);
    if (run.applying > Math.max(300000, 10 * scanAllowance, 10 * applyDuration(comparableHistory()))) return;
    if (validRun(run)) return [...history, run].slice(-5);
  }
  return { observe, finish, finishChecking: checking.finish };
}

function verifiedScan(result, before, fresh, own, config, operation, now) {
  const verified = Date.parse(result.verifiedAt);
  const started = Date.parse(operation.startedAt);
  // Current repositories have no commit clock. Never substitute manifest
  // creation time; only the worker can attest when verification finished.
  if (!Number.isFinite(verified) || new Date(verified).toISOString() !== result.verifiedAt ||
      verified < started || verified > now.getTime() ||
      (own.committedAt ?? null) !== result.committedAt) return null;
  if (result.committedAt !== null) {
    const committed = Date.parse(result.committedAt);
    if (!Number.isFinite(committed) || committed < started || committed > verified) return null;
  }
  if (result.outcome !== 'committed' || !result.freshScan || result.failureCode !== null ||
      result.scanCounts?.sourceErrors !== 0 || !Array.isArray(result.warnings) || result.warnings.length ||
      !Array.isArray(fresh.warnings) || fresh.warnings.length || fresh.state !== 'committed') return null;
  if (before.catalog.destinationId !== operation.destinationId || fresh.destinationId !== operation.destinationId ||
      !own.computerId || !own.folderName || (before.catalog.currentComputerId && before.catalog.currentComputerId !== own.computerId) ||
      before.catalog.repositories.some(repo => repo.currentTransactionId === result.transactionId ||
        (repo.ownedByCurrentComputer && repo.folderName !== own.folderName)) ||
      before.lastCommitted?.transactionId === result.transactionId || before.lastClean?.transactionId === result.transactionId) return null;
  return { destinationId: operation.destinationId, operationId: operation.operationId,
    computerId: own.computerId, folderName: own.folderName, volumeUniqueId: config.destination.volumeUniqueId,
    currentManifestId: own.currentManifestId, transactionId: result.transactionId,
    sourceFingerprint: sourceFingerprint(config), committedAt: result.committedAt, verifiedAt: result.verifiedAt };
}

const clone = value => value == null ? value : structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameVolume = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const automationKeys = ['schedule', 'reminders', 'cloudCheck'];
const protectedDestinationKeys = ['backupFormatVersion', 'volumeUniqueId', 'manualBetaConfirmedAt'];

// The worker uses the drive letter; dashboard inspection also uses the
// selected path's root. Both must still refer to the remembered location.
function legacyLocation(record) {
  const drive = String(record.driveLetter || '').trim().replace(/:$/, '').toUpperCase();
  const root = record.selectedPath ? winPath.parse(record.selectedPath.trim()).root : drive + ':\\';
  const folder = String(record.baseFolder || '').trim() || 'DataSafe Backup';
  return JSON.stringify([drive, root.toUpperCase(), winPath.normalize(folder).replace(/\\+$/, '').toUpperCase()]);
}

function createBackupService(ports) {
  let queue = Promise.resolve();
  let catalog = null;
  let selectedKey = null;
  let activeOperation = null;
  const records = new Map();
  const serialize = action => {
    const pending = queue.then(action);
    queue = pending.catch(() => {});
    return pending;
  };
  const key = config => JSON.stringify({ destination: config.destination, format: getBackupFormat(config) });
  const selected = async config => key(await ports.readConfig()) === key(config);
  function ownedRepository(value) {
    const owned = (value?.repositories || []).filter(r => r.ownedByCurrentComputer && r.computerId === value.currentComputerId);
    return owned.length === 1 ? owned[0] : null;
  }
  function connected(value) { return value && value.connection === 'connected' && value.volumeMatch === true && !value.lastKnown && value.state !== 'invalid'; }
  function verificationBaseline(view, before, config, operation, earliest) {
    const prior = before.lastClean, committed = before.lastCommitted;
    const checked = Date.parse(view?.checkedAtUtc);
    if (!connected(view) || view.lastKnown !== false || view.state !== 'committed' ||
        view.destinationId !== operation.destinationId || view.backupFormatVersion !== 2 ||
        !Number.isFinite(checked) || checked < earliest || checked > ports.now().getTime() ||
        !Array.isArray(view.warnings) || view.warnings.length ||
        view.repositories.filter(r => r.ownedByCurrentComputer).length !== 1) return null;
    const own = ownedRepository(view);
    if (own?.state !== 'committed' || own.ownedByCurrentComputer !== true || !own.capabilities?.manualBackup ||
        prior?.destinationId !== operation.destinationId || committed?.destinationId !== operation.destinationId ||
        !prior.operationId || prior.operationId === operation.operationId || before.lastAttempt?.operationId === operation.operationId ||
        !(Date.parse(prior.verifiedAt) <= Date.parse(operation.startedAt)) ||
        committed.transactionId !== own.currentTransactionId || prior.committedAt !== committed.committedAt ||
        (own.committedAt ?? null) !== committed.committedAt) return null;
    const baseline = { transactionId: own.currentTransactionId, currentManifestId: own.currentManifestId,
      computerId: own.computerId, folderName: own.folderName, volumeUniqueId: config.destination.volumeUniqueId,
      sourceFingerprint: sourceFingerprint(config) };
    return Object.entries(baseline).every(([k, v]) => typeof v === 'string' && v && prior[k] === v) ? baseline : null;
  }

  function validateUnchangedEvidence(data, baseline, before, fresh, config, operation) {
    const verified = Date.parse(data.verifiedAt);
    if (!baseline || !Number.isFinite(verified) || new Date(verified).toISOString() !== data.verifiedAt ||
        verified < Date.parse(operation.startedAt) || verified < Date.parse(before.catalog.checkedAtUtc) ||
        verified > ports.now().getTime() ||
        !verificationBaseline(fresh, before, config, operation, verified) ||
        !matchesVerification(data, baseline, before.lastClean.committedAt)) return null;
    return { ...baseline, destinationId: operation.destinationId, operationId: operation.operationId,
      committedAt: before.lastClean.committedAt, verifiedAt: data.verifiedAt, outcome:'verified-unchanged' };
  }
  function canRun(value) {
    if (!connected(value)) return false;
    const own = ownedRepository(value);
    if (own) return Boolean(own.capabilities?.manualBackup && ['empty', 'committed', 'recovery-required'].includes(own.state));
    // Explicit enrollment can create a new local identity/repository, never
    // adopt an existing PC. Pending/ambiguous repositories still fail closed.
    return ['empty', 'identity-missing', 'committed'].includes(value.state) &&
      (value.repositories || []).every(r => r.state === 'committed' && !r.ownedByCurrentComputer);
  }
  async function recordFor(config) {
    const id = config.destination.id;
    if (!records.has(id)) {
      const saved = (await ports.readStatus()).appBackups?.[id];
      const history = saved?.timingHistory;
      records.set(id, { lastAttempt: clone(saved?.lastAttempt || null), lastCommitted: clone(saved?.lastCommitted || null),
        verificationHistory: verificationRuns(saved?.verificationHistory),
        lastClean: clone(saved?.lastClean || null), timingHistory: Array.isArray(history) ? history.slice(-5).filter(validRun) : [] });
    }
    return records.get(id);
  }
  async function refreshCatalog(config, force) {
    let value;
    try { value = await ports.catalogReader.refresh(config, { force }); }
    catch (error) {
      if (getBackupFormat(config) !== 2) throw error;
      // A failed inspection is not cancellation. Replace the last green
      // projection, including on cached reads, until a fresh read succeeds.
      value = { schema:'datasafe.app-catalog', formatVersion:1, backupFormatVersion:2,
        destinationId:config.destination.id, connection:'unknown', volumeMatch:null,
        state:'invalid', repositories:[], warnings:[], inspectionFailed:true };
    }
    if (value && await selected(config)) {
      catalog = value; selectedKey = key(config);
    }
    return value;
  }
  let initialInspection;
  async function getState({ refresh = false, strictFresh = false } = {}) {
    const config = await ports.readConfig();
    const changed = selectedKey !== key(config);
    if (changed) { catalog = null; selectedKey = key(config); }
    let fresh;
    if (refresh || strictFresh) fresh = await refreshCatalog(config, true);
    else if (changed || !catalog) {
      // Share only outstanding passive reads. Forced reads (including
      // authorization and confirmation) always launch their own inspection.
      if (changed || !initialInspection || !same(initialInspection.config, config)) {
        initialInspection = { config, pending: refreshCatalog(config, true) };
      }
      const read = initialInspection;
      try { await read.pending; }
      finally { if (initialInspection === read) initialInspection = null; }
    }
    else if (!catalog?.inspectionFailed) catalog = ports.catalogReader.peek(config.destination.id) || catalog;
    // A slower request must not assemble the old selection's records with a
    // new selection's catalog. Null refresh is cancellation, not empty history.
    if (!await selected(config)) return getState({ strictFresh });
    const record = await recordFor(config);
    const own = ownedRepository(catalog);
    if (!record.lastCommitted && connected(catalog) && own?.currentTransactionId && own.currentManifestId) {
      record.lastCommitted = { destinationId: config.destination.id, transactionId: own.currentTransactionId, committedAt: own.committedAt ?? null };
    }
    const { lastAttempt, lastCommitted, lastClean } = record;
    return clone({ catalog: strictFresh ? fresh : catalog, lastAttempt, lastCommitted, lastClean,
      activeOperation: activeOperation?.destinationId === config.destination.id && getBackupFormat(config) === 2 ? activeOperation : null });
  }
  function compatibleSources(config) {
    const jobs = (config.jobs || []).filter(job => job.enabled);
    if (!jobs.length) throw new Error('Select at least one enabled backup source.');
    if (jobs.some(job => (job.includePublicFolder && String(job.includePublicFolder).trim()) || job.includePublicDesktop)) {
      throw new Error('Merged Public-folder sources are unsupported in the incremental beta. Source choices have not been changed.');
    }
  }
  async function assertVolume(config) {
    const volume = await ports.getVolumeIdentity(config);
    if (!volume?.connected || !sameVolume(volume.volumeUniqueId, config.destination.volumeUniqueId)) throw new Error('Destination volume changed or is disconnected.');
    return volume;
  }
  function pauseAutomation(config) {
    for (const name of automationKeys) config[name] = { ...config[name], enabled: false };
  }
  function knownRecords(config) {
    const byId = new Map((config.knownDestinations || []).map(d => [d.id, clone(d)]));
    byId.set(config.destination.id, clone(config.destination));
    return byId;
  }
  let replacementReview = null;
  async function inspectReplacement(config, driveLetter, id) {
    const selectedPath = driveLetter + ':\\';
    const candidate = { id, mode:'driveLetter', driveLetter, selectedPath, baseFolder:'DataSafe Backups', backupFormatVersion:1 };
    const sources = config.jobs.filter(j => j.enabled).map(j => j.name || j.id);
    const blocked = { reviewId:null, drive:driveLetter + ':', folder:null, capacityBytes:null, freeBytes:null,
      requiredBytes:null, sources, disposition:'blocked', knownId:null };
    const start = ports.now().getTime();
    let result;
    try { result = await ports.inspectReplacement({ ...clone(config), destination:candidate }); }
    catch { return { view:blocked }; }
    const { volumeUniqueId, label, segment, capacityBytes, freeBytes, requiredBytes, sourceDigest, fileSystem, catalog:c } = result || {};
    if (!connected(c) || c.lastKnown !== false || c.destinationId !== id || c.schema !== 'datasafe.app-catalog' ||
        c.formatVersion !== 1 || !Array.isArray(c.repositories) || !Array.isArray(c.warnings) || c.warnings.length ||
        !(Date.parse(c.checkedAtUtc) >= start && Date.parse(c.checkedAtUtc) <= ports.now().getTime()) ||
        typeof volumeUniqueId !== 'string' || !volumeUniqueId.trim() || typeof label !== 'string' ||
        !['NTFS','EXFAT','FAT32'].includes(fileSystem) || !/^[a-f0-9]{64}$/.test(sourceDigest) ||
        ![capacityBytes, freeBytes, requiredBytes].every(count) ||
        !capacityBytes || !requiredBytes || freeBytes > capacityBytes || !same(config, await ports.readConfig())) return { view:blocked };

    const known = [...knownRecords(config).values()].filter(d =>
      d.backupFormatVersion === 2 && sameVolume(d.volumeUniqueId, volumeUniqueId));
    const unmatched = c.repositories.length && !ownedRepository(c);
    const folderName = unmatched ? c.repositories[0]?.folderName : segment;
    const view = { ...blocked, capacityBytes, freeBytes, requiredBytes, drive:(driveLetter + ': ' + label).trim() };
    if (!unmatched || c.repositories.length === 1) {
      if (typeof folderName !== 'string' || !folderName || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(folderName)) return { view:blocked };
      view.folder = winPath.join(selectedPath, candidate.baseFolder, folderName, 'Latest Backup');
    }
    if (known.length > 1) return { view };
    if (c.repositories.length) {
      if (known.length && ownedRepository(c) && canRun(c)) {
        view.disposition = 'known';
        view.knownId = known[0].id;
      } else view.disposition = 'recover';
    } else if (['empty','identity-missing'].includes(c.state) && freeBytes >= requiredBytes) {
      view.disposition = known.length ? 'known' : 'new';
      view.knownId = known[0]?.id || null;
    }
    const { checkedAtUtc, ...catalogBinding } = c;
    const destination = { ...candidate, label, backupFormatVersion:2, volumeUniqueId };
    return { view, destination, binding:{ destination, catalogBinding, sourceDigest, segment, capacityBytes, requiredBytes, fileSystem } };
  }

  function previewReplacement(letter) {
    return serialize(async () => {
      replacementReview = null;
      if (typeof letter !== 'string' || !/^[a-z]:?$/i.test(letter)) throw new Error('Choose a drive letter only.');
      const config = clone(await ports.readConfig());
      compatibleSources(config);
      const reviewed = await inspectReplacement(config, letter[0].toUpperCase(), ports.newId());
      if (reviewed.view.disposition === 'new') {
        reviewed.view.reviewId = ports.newId();
        replacementReview = { ...reviewed, config, expires:ports.now().getTime() + 600000 };
      }
      return clone(reviewed.view);
    });
  }

  // Host only. The callback runs inside this service's serialization boundary.
  // Revalidate again after pausing tasks, before committing any selection.
  function withReplacementReview(reviewId, action) {
    return serialize(async () => {
      const review = replacementReview;
      replacementReview = null;
      if (!review || review.view.reviewId !== reviewId) throw new Error('Review the replacement drive again.');
      const { config, destination, binding, expires } = review;
      // The deadline limits submission, not the duration of serialized source scans.
      if (ports.now().getTime() >= expires) throw new Error('Review expired. Review the drive again.');
      async function revalidate() {
        if (!same(config, await ports.readConfig())) throw new Error('Settings changed. Review the drive again.');
        const fresh = await inspectReplacement(config, destination.driveLetter, destination.id);
        if (fresh.view.disposition !== 'new' || !same(binding, fresh.binding) || !same(config, await ports.readConfig())) {
          throw new Error('Replacement changed. Review the drive again.');
        }
      }
      await revalidate();
      return action({ config:clone(config), destination:clone(destination), revalidate });
    });
  }

  async function persistSelection(config, proposed) {
    await assertVolume(proposed);
    if (!same(config, await ports.readConfig())) throw Error('Backup selection changed.');
    await ports.writeConfig(proposed);
    if (!same(proposed, await ports.readConfig())) throw Error('Backup selection was not saved.');
    return getState({refresh:true});
  }

  function selectKnownReplacement(knownId, letter) {
    return serialize(async () => {
      const config = await ports.readConfig();
      const known = knownRecords(config);
      const record = known.get(knownId);
      if (getBackupFormat(config) !== 2 || record?.backupFormatVersion !== 2 ||
          typeof letter !== 'string' || !/^[a-z]:?$/i.test(letter)) throw Error('Review the remembered drive again.');
      compatibleSources(config);
      const driveLetter = letter[0].toUpperCase();
      const {view} = await inspectReplacement(config, driveLetter, ports.newId());
      if (view.disposition !== 'known' || view.knownId !== knownId) throw Error('Remembered drive changed.');
      const moved = {...record,mode:'driveLetter',driveLetter,selectedPath:driveLetter+':\\'};
      const destination = ports.normalizeReplacement?.(moved,config) ?? moved;
      known.set(knownId,destination);
      const proposed = {...config,destination,knownDestinations:[...known.values()]};
      const fresh = await ports.catalogReader.refresh(proposed,{force:true});
      if (!canRun(fresh) || fresh.destinationId !== knownId || fresh.warnings?.length ||
          (fresh.repositories.length && !ownedRepository(fresh))) throw Error('Cannot confirm remembered backup.');
      pauseAutomation(proposed);
      return persistSelection(config,proposed);
    });
  }

  function commitReplacement(reviewId, block) {
    return withReplacementReview(reviewId, async ({config,destination,revalidate}) => {
      if (getBackupFormat(config) !== 2) throw Error('Select an incremental destination first.');
      const pause = await ports.taskControl('Pause', config, true);
      if (pause?.confirmedPaused !== true) throw Error('Automation pause is incomplete.');
      await revalidate();
      // Revalidation can scan every source. A legacy task could have been
      // recreated while that work was in progress.
      const check = await ports.taskControl('Inspect',config,false);
      if (!Array.isArray(check?.tasks) || check.tasks.some(t=>t?.absent!==true || t.queryError || t.running) ||
          !Array.isArray(check.warnings) || check.warnings.length) throw Error('Automation changed during setup.');
      destination.manualBetaConfirmedAt = ports.now().toISOString();
      const known = knownRecords(config);
      const selected = ports.normalizeReplacement?.(destination,config) ?? normalizeBackupDestination(destination);
      known.set(destination.id,selected);
      const proposed = {...config,destination:selected,knownDestinations:[...known.values()]};
      pauseAutomation(proposed);
      await assertVolume(proposed);
      await block(config,destination);
      return persistSelection(config,proposed);
    });
  }

  async function enrollIncrementalTest(request = {}) {
    return serialize(async () => {
      const config = await ports.readConfig();
      if (request.destinationId !== config.destination.id) throw new Error('Selected destination changed.');
      if (request.confirmedManualTesting !== true || request.confirmedLimitations !== true) {
        const inspection = await ports.taskControl('Inspect', config, false);
        throw new Error(`Confirm manual testing and beta limitations before pausing automation. ${(inspection.warnings || []).join(' ')}`);
      }
      if (getBackupFormat(config) !== 1) throw new Error('Select a legacy destination before enrollment.');
      compatibleSources(config);
      const volume = await ports.getVolumeIdentity(config);
      if (!volume?.connected || !volume.volumeUniqueId) throw new Error('A connected Windows volume identity is required.');
      const known = knownRecords(config);
      if ([...known.values()].some(d => d.backupFormatVersion === 2 && sameVolume(d.volumeUniqueId, volume.volumeUniqueId))) {
        throw new Error('This volume already has an incremental beta destination. Select that record.');
      }
      const proposed = clone(config);
      proposed.destination = { ...config.destination, id: ports.newId(), backupFormatVersion: 2, volumeUniqueId: volume.volumeUniqueId, manualBetaConfirmedAt: ports.now().toISOString(), lastSnapshotAt: null, lastSnapshotName: null };
      normalizeBackupDestination(proposed.destination);
      const candidateCatalog = await ports.catalogReader.refresh(proposed, { force: true });
      if (!candidateCatalog || !canRun(candidateCatalog)) throw new Error('The proposed destination catalog cannot safely authorize incremental testing.');
      const pause = await ports.taskControl('Pause', config, true);
      if (pause?.confirmedPaused !== true) throw new Error(`Automation pause is incomplete; legacy remains selected. ${(pause?.warnings || []).join(' ')}`);
      try {
        if (!same(await ports.readConfig(), config)) throw new Error('Configuration changed while automation was paused; enrollment was not saved.');
        await assertVolume(proposed);
        // Recheck after pausing, not just before the potentially long task query.
        const finalCatalog = await ports.catalogReader.refresh(proposed, { force: true });
        if (!finalCatalog || !canRun(finalCatalog)) throw new Error('Destination catalog changed after pausing; enrollment was not saved.');
        if (!same(await ports.readConfig(), config)) throw new Error('Configuration changed; enrollment was not saved.');
        await assertVolume(proposed);
        proposed.betaTest = { previousDestinationId: config.destination.id, previousAutomation: { schedule: clone(config.schedule), reminders: clone(config.reminders), cloudChecks: clone(config.cloudCheck) }, pausedAtUtc: ports.now().toISOString() };
        pauseAutomation(proposed);
        known.set(proposed.destination.id, proposed.destination); proposed.knownDestinations = [...known.values()];
        await ports.writeConfig(proposed);
        return await getState({ refresh: true });
      } catch (error) {
        throw new Error(`${error.message} Enrollment could not be confirmed; automation remains paused.`);
      }
    });
  }
  async function saveConfig(candidate) {
    return serialize(async () => {
      const current = await ports.readConfig();
      if (!candidate || typeof candidate !== 'object' || !candidate.destination) throw new Error('A destination is required.');
      const known = knownRecords(current);
      const sanitize = input => {
        const previous = known.get(input.id);
        // Bound v2 records are main-owned; an ordinary settings save cannot
        // relocate/rebind/reformat them or fabricate a confirmation.
        if (previous?.backupFormatVersion === 2) return { ...previous, label: input.label ?? previous.label };
        const result = { ...input };
        for (const name of protectedDestinationKeys) delete result[name];
        if (previous) for (const name of protectedDestinationKeys) if (Object.hasOwn(previous, name)) result[name] = previous[name];
        // A new/unformatted UI destination never inherits the internal flag.
        if (!Object.hasOwn(result, 'backupFormatVersion')) result.backupFormatVersion = 1;
        return normalizeBackupDestination(result);
      };
      const destination = sanitize(candidate.destination);
      const previous = known.get(destination.id);
      if (previous && destination.backupFormatVersion === 1 && legacyLocation(previous) !== legacyLocation(destination)) {
        // Browse edits the active record in place. Keep its old ID and
        // history attached to the old location, including on switch-back.
        const matches = [...known.values()].filter(record =>
          record.backupFormatVersion !== 2 && legacyLocation(record) === legacyLocation(destination));
        const remembered = matches.length === 1 ? matches[0] : null;
        destination.id = remembered?.id || ports.newId();
        for (const key of ['lastSeenAt', 'lastSnapshotAt', 'lastSnapshotName']) {
          destination[key] = remembered?.[key] ?? null;
        }
      }
      for (const input of candidate.knownDestinations || []) {
        if (!input?.id) continue;
        const saved = known.get(input.id);
        if (saved && saved.backupFormatVersion !== 2 && legacyLocation(saved) !== legacyLocation(input)) continue;
        known.set(input.id, sanitize(input));
      }
      if (!destination.id) destination.id = ports.newId();
      known.set(destination.id, destination);
      const next = { ...clone(candidate), destination, knownDestinations: [...known.values()] };
      delete next.incrementalFormatVersion; delete next.betaTest;
      if (Object.hasOwn(current, 'incrementalFormatVersion')) next.incrementalFormatVersion = current.incrementalFormatVersion;
      if (current.betaTest) next.betaTest = clone(current.betaTest);
      if (getBackupFormat(next) === 2 || (getBackupFormat(current) === 2 && destination.id !== current.destination.id)) pauseAutomation(next);
      if (getBackupFormat(next) === 2) compatibleSources(next);
      await ports.writeConfig(next);
      return getState({ refresh: true });
    });
  }
  async function persistAttempt(config, result, committed, clean, history, checkSample) {
    const record = clone(await recordFor(config));
    const status = await ports.readStatus();
    const durable = status.appBackups?.[config.destination.id];
    const verifying = result.outcome === 'verified-unchanged';
    record.verificationHistory = verificationRuns(durable?.verificationHistory);
    if (verifying && clean && checkSample) record.verificationHistory = [...record.verificationHistory, checkSample].slice(-5);
    if (verifying) {
      if (!same(durable?.lastClean, record.lastClean) || !same(durable?.lastCommitted, record.lastCommitted) ||
          !same(await ports.readConfig(), config)) {
        throw new Error('Backup baseline or configuration changed before verification could be saved.');
      }
      const saved = durable.timingHistory;
      record.timingHistory = Array.isArray(saved) ? saved.slice(-5).filter(validRun) : [];
    }
    if (clean && history) record.timingHistory = history;
    if (committed) record.lastCommitted = committed;
    if (clean) record.lastClean = clean;
    record.lastAttempt = { ...clone(result), attemptedAt: activeOperation.startedAt };
    const next = verifying ? { ...durable, verificationHistory: record.verificationHistory,
      lastClean: record.lastClean, lastAttempt: record.lastAttempt } : record;
    await ports.writeStatus({ ...status, appBackups: { ...status.appBackups, [config.destination.id]: clone(next) } });
    records.set(config.destination.id, record);
  }
  function runBackup({ allowNewDestination = false } = {}) {
    return dispatch(allowNewDestination, null);
  }
  function runScheduled(enrollment, slotId) {
    return dispatch(false, { enrollment: clone(enrollment), slotId });
  }
  function dispatch(allowNewDestination, scheduled) {
    return serialize(async () => {
      const config = await ports.readConfig();
      if (getBackupFormat(config) !== 2 || config.destination.backupFormatVersion !== 2) throw new Error('Incremental service requires an explicitly enrolled destination.');
      normalizeBackupDestination(config.destination);
      const operationId = scheduled ? scheduled.enrollment.operationId : ports.newId(), destinationId = config.destination.id;
      activeOperation = { operationId, destinationId, backupFormatVersion: 2, startedAt: ports.now().toISOString(), phase: 'starting' };
      let result = { schema: 'datasafe.app-backup-result', formatVersion: 1, operationId, destinationId, backupFormatVersion: 2, outcome: 'blocked', transactionId: null, committedAt: null, recoveryAction: 'none', scanCounts: null, copyBytes: null, historyCounts: null, warnings: [], message: '' };
      let workerStarted = false, previousRepository = null, committed = null, clean = null;
      let history, checkSample, accepting = false;
      let confirmationStart;
      try {
        compatibleSources(config);
        const verify = ports.verifyUnchanged === true;
        const before = await getState({ refresh: true, strictFresh: verify || Boolean(scheduled) });
        if (!canRun(before.catalog)) throw new Error('The selected catalog does not authorize manual backup.');
        previousRepository = ownedRepository(before.catalog);
        if (scheduled) {
          const authorization = previousRepository?.state === 'committed' &&
            await ports.authorizeScheduled(scheduled, before, config);
          if (authorization === 'rescheduled') {
            activeOperation = null;
            return { deferredOperationId:operationId };
          }
          if (authorization !== true) throw new Error('Scheduled authorization changed.');
        }
        await assertVolume(config);
        if (!same(await ports.readConfig(), config)) throw new Error('Configuration changed before backup started.');
        const operation = activeOperation;
        const timer = measureBackup(config, records.get(destinationId)?.timingHistory || [],
          Date.parse(operation.startedAt), Boolean(previousRepository?.currentManifestId),
          records.get(destinationId)?.verificationHistory || []);
        let received = 0, measured = false;
        async function onProgress(progress) {
          if (!accepting || progress?.operationId !== operationId || progress.destinationId !== destinationId ||
              progress.backupFormatVersion !== 2 || ['complete', 'finished-with-issue'].includes(progress.phase)) return;
          try {
            const { work, timing: ignored, ...event } = clone(progress);
            if (work) {
              event.timing = timer.observe(event.phase, work, ports.now().getTime());
              if (!event.timing) return;
              measured = true;
            } else if (measured) return;
            // Measure on arrival; an older asynchronous selection check
            // cannot roll back a newer publication or outlive this worker.
            const sequence = ++received;
            const current = await ports.readConfig();
            if (!accepting || operation !== activeOperation || sequence !== received ||
                key(current) !== key(config) || !same(current.jobs, config.jobs)) return;
            operation.phase = event.phase;
            operation.timing = event.timing;
            ports.publish(event);
          } catch { /* Optional telemetry never controls backup completion. */ }
        }
        const baseline = verify && verificationBaseline(before.catalog, before, config, operation, Date.parse(operation.startedAt));
        workerStarted = accepting = true;
        const response = await ports.runWorker({ config: clone(config), operationId, manualBetaRun: !scheduled,
          ...(baseline ? { verifyBaseline: clone(baseline) } : {}),
          scheduledAppRun: Boolean(scheduled), scheduledIntentHash: scheduled?.enrollment.scheduledIntentHash,
          allowNewDestination: Boolean(allowNewDestination), onProgress });
        accepting = false;
        try {
          confirmationStart = ports.now().getTime();
          history = timer.finish(confirmationStart);
        }
        catch { /* Failure to record timing is not a worker failure. */ }
        if (!await selected(config)) return getState({ refresh: true });
        const data = response?.data;
        if (!data || data.schema !== result.schema || data.formatVersion !== 1 || data.operationId !== operationId || data.destinationId !== destinationId || data.backupFormatVersion !== 2 || !['committed', 'committed-with-warning', 'verified-unchanged', 'blocked', 'failed', 'busy'].includes(data.outcome)) {
          throw new Error('Worker result is missing or does not match this operation and destination.');
        }
        result = clone(data);
        result.freshScan = data.freshScan === true;
        result.failureCode = data.failureCode == null ? null :
          ['source', 'failed', 'warning', 'busy', 'blocked', 'access', 'low-space', 'transient'].includes(data.failureCode) ? data.failureCode : 'failed';
        const fresh = await refreshCatalog(config, true);
        if (!await selected(config)) return getState();
        delete result.scheduledBinding;
        if (scheduled) result.scheduledBinding = scheduled.enrollment.scheduledBinding;
        // Older scheduled commits did not carry a binding. Record positive
        // provenance from the host dispatch, never from the worker payload.
        if (result.outcome === 'committed') result.manualRun = !scheduled;
        if (result.outcome === 'verified-unchanged') {
          history = undefined;
          const evidence = response.ok === true && validateUnchangedEvidence(data, baseline, before, fresh, config, operation);
          if (!evidence) throw new Error('Unchanged backup verification was not confirmed.');
          await assertVolume(config);
          if (!same(await ports.readConfig(), config)) throw new Error('Configuration changed during verification.');
          clean = evidence;
          checkSample = timer.finishChecking(confirmationStart, data);
        } else if (['committed', 'committed-with-warning'].includes(result.outcome)) {
          const own = ownedRepository(fresh);
          // Retained finalization evidence can need recovery even though the
          // qualified current pointer proves this commit. Preserve attention;
          // this does not grant browsing or turn a warning into plain success.
          const authoritativeState = own?.state === 'committed' ||
            (result.outcome === 'committed-with-warning' && own?.state === 'recovery-required');
          if (!response.ok || !connected(fresh) || !authoritativeState || !own.currentManifestId || !result.transactionId || own.currentTransactionId !== result.transactionId ||
              (result.currentManifestId != null && result.currentManifestId !== own.currentManifestId) ||
              (previousRepository?.currentTransactionId === result.transactionId && previousRepository.currentManifestId !== own.currentManifestId) ||
              (result.committedAt != null && result.committedAt !== own.committedAt)) {
            result = { ...result, outcome: 'failed', message: 'Worker completion was not confirmed by the authoritative local repository catalog.' };
          } else {
            clean = verifiedScan(result, before, fresh, own, config, activeOperation, ports.now());
            if (clean && !same(await ports.readConfig(), config)) clean = null;
            committed = { destinationId, transactionId: own.currentTransactionId, committedAt: own.committedAt ?? null };
          }
        }
      } catch (error) {
        accepting = false;
        result = { ...result, outcome: workerStarted ? 'failed' : 'blocked', message: error.message,
          failureCode: scheduled && workerStarted ? 'interrupted' : 'blocked' };
      }
      finally {
        if (!await selected(config)) activeOperation = null;
      }
      try {
        if (await selected(config)) {
          result.freshScan = result.freshScan === true;
          const success = ['committed', 'verified-unchanged'].includes(result.outcome);
          if (!success) {
            clean = null;
            result.failureCode = result.outcome === 'committed-with-warning' ? 'warning' :
              result.outcome === 'failed' && ['source','access','low-space','interrupted','transient'].includes(result.failureCode)
                ? result.failureCode : result.outcome;
          }
          await persistAttempt(config, result, committed, clean, history, checkSample);
          if (confirmationStart !== undefined) {
            try {
              const end = ports.now().getTime();
              ports.recordMetrics?.({ confirmationMs: end - confirmationStart,
                operationMs: end - Date.parse(activeOperation.startedAt) });
            } catch { /* Diagnostics do not affect completion. */ }
          }
          if (await selected(config)) ports.publish({ operationId, destinationId, backupFormatVersion: 2, phase: success ? 'complete' : 'finished-with-issue', outcome: result.outcome, detail: result.message });
        }
      } finally { activeOperation = null; }
      return getState();
    });
  }
  async function openLocation(request = {}) {
    try {
      if (Object.keys(request).sort().join(',') !== 'computerId,destinationId,locationId') throw new Error('Request only a catalog location identity.');
      const config = await ports.readConfig();
      if (request.destinationId !== config.destination.id || getBackupFormat(config) !== 2) throw new Error('Browse destination is no longer selected.');
      const fresh = await refreshCatalog(config, true);
      const repos = (fresh?.repositories || []).filter(r => r.computerId === request.computerId);
      if (!connected(fresh) || repos.length !== 1 || !repos[0].capabilities?.browse || !repos[0].locations.some(l => l.locationId === request.locationId)) throw new Error('Location is not in the current browseable catalog.');
      const location = await ports.catalogReader.resolveLocation(config, { computerId: request.computerId, locationId: request.locationId });
      await assertVolume(config);
      if (!await selected(config)) throw new Error('Destination changed during location resolution.');
      const error = await ports.openPath(location.path);
      return { opened: !error, message: error ? 'Could not open the validated backup location.' : 'Backup location opened.' };
    } catch (_error) { return { opened: false, message: 'Backup location could not be validated. Refresh the selected destination and try again.' }; }
  }
  return { getState, previewReplacement, withReplacementReview, commitReplacement, selectKnownReplacement,
    enrollIncrementalTest, runBackup, runScheduled, openLocation, saveConfig };
}

module.exports = { createBackupService, sourceFingerprint, matchesVerification };
