const { getBackupFormat } = require('./backup-format');
const { isDeepStrictEqual: same } = require('node:util');
const { sourceFingerprint, matchesVerification } = require('./backup-service');

const minute = 60000;
const day = 1440 * minute;
const iso = value => value == null ? null : new Date(value).toISOString();
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function timestamp(value, now, legacy = false) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT[0-2]\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      (!legacy && !value.endsWith('Z'))) return null;
  const ms = Date.parse(value);
  const wall = Date.parse(value.slice(0, 19) + 'Z');
  return ms <= now && Number.isFinite(wall) && iso(wall).startsWith(value.slice(0, 19)) ? ms : null;
}

// Use UTC arithmetic only for calendar labels. Local construction takes the
// earlier occurrence in a fold. A skipped minute moves to the gap's end.
function slotNear(epoch, schedule, forward) {
  const local = new Date(epoch);
  const label = new Date(Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()));
  const [hour, min] = schedule.time.split(':').map(Number);
  for (let i = 0; i <= 7; i++, label.setUTCDate(label.getUTCDate() + (forward ? 1 : -1))) {
    if (schedule.frequency === 'weekly' && weekdays[label.getUTCDay()] !== schedule.dayOfWeek) continue;
    const date = new Date(label.getUTCFullYear(), label.getUTCMonth(), label.getUTCDate(), hour, min);
    if (date.getHours() !== hour || date.getMinutes() !== min) {
      for (let n = 0; n < 1440 && new Date(date.getTime() - minute).getTimezoneOffset() === date.getTimezoneOffset(); n++) {
        date.setTime(date.getTime() - minute);
      }
    }
    if ((date.getTime() > epoch) === forward) {
      return { at: date.getTime(), id: label.toISOString().slice(0, 10) + 'T' + schedule.time };
    }
  }
}

function calendar(now, enrollment, clean, taskState) {
  const start = timestamp(enrollment?.enrolledAt, now);
  const schedule = enrollment?.schedule;
  if (start == null || !['daily', 'weekly'].includes(schedule?.frequency) ||
      (schedule.frequency === 'weekly' && !weekdays.includes(schedule.dayOfWeek)) ||
      typeof schedule.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)) return {};
  const after = Math.max(start, clean ?? start);
  // The Windows adapter always supplies this property, explicitly null on
  // failure. Never substitute Electron's potentially different time zone.
  if (taskState && Object.hasOwn(taskState,'calendar')) {
    const clock = taskState.calendar;
    if (!Number.isSafeInteger(clock?.dueAt) || clock.dueAt <= after ||
        clock.dueAt > after + 8 * day || !Number.isInteger(clock.dueOffset) ||
        Math.abs(clock.dueOffset) > 840) return {};
    const due = clock.dueAt <= Math.min(now,clock.checkedAt ?? now);
    if (due && (typeof clock.slotId !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(clock.slotId) ||
        !clock.slotId.endsWith(schedule.time))) return {};
    return {dueAt:clock.dueAt,slotId:due ? clock.slotId : null};
  }
  const first = slotNear(after, schedule, true);
  const latest = first.at <= now ? slotNear(now, schedule, false) : null;
  return { dueAt: first.at, slotId: latest?.id ?? null };
}

const guidance = {
  offline: ['Backup drive disconnected', 'Connect your backup drive.'],
  'wrong-drive': ['Different drive connected', 'Connect the drive you chose for backups.'],
  setup: ['Automatic backups need attention', 'Review automatic backups in Settings.'],
  integrity: ['Backup verification needs attention', 'Get help checking the saved backup.'],
  interrupted: ['Backup interrupted', 'Review the unfinished backup before trying again.'],
  'low-space': ['Not enough space', 'Get help checking available backup space.'],
  access: ['Access denied', 'Check permission to read your files and write to the drive.'],
  failed: ['Backup failed', 'Review your backup settings before trying again.'],
  partial: ['Backup incomplete', 'Review files that could not be backed up.'],
  never: ['No verified backup on record', 'Run a manual backup.'],
  missed: ['Scheduled backup not confirmed', 'Run a backup now. If it fails, contact support.'],
  late: ['Backup overdue', 'Check the drive and run a backup now.'],
  manual: ['Manual backups', 'Run a backup when your files change.'],
  running: ['Backup in progress', 'Keep the drive connected.'],
  ready: ['Last backup confirmed', 'Keep the backup drive connected.']
};

function failure(code) {
  if (['access', 'low-space', 'interrupted', 'integrity'].includes(code)) return code;
  if (['source', 'warning', 'partial', 'committed-with-warning'].includes(code)) return 'partial';
  return 'failed';
}

function checkRepository({ config, catalog, lastClean, enrollment, now }, automatic) {
  if (catalog?.connection === 'disconnected') return 'offline';
  if (catalog?.volumeMatch === false) return 'wrong-drive';
  if (catalog?.state === 'recovery-required') return 'interrupted';
  if (!lastClean && ['empty', 'identity-missing'].includes(catalog?.state)) return 'never';
  if (catalog?.connection !== 'connected' || catalog.lastKnown || catalog.volumeMatch !== true ||
      catalog.state !== 'committed' || catalog.destinationId !== config.destination?.id ||
      !Array.isArray(catalog.repositories) || !Array.isArray(catalog.warnings) || catalog.warnings.length) return 'integrity';
  const owned = catalog.repositories.filter(repo => repo?.ownedByCurrentComputer);
  const repo = owned[0];
  if (owned.length !== 1 || repo.state !== 'committed' || !repo.computerId ||
      repo.computerId !== catalog.currentComputerId || !repo.folderName) return 'integrity';
  if (!lastClean) return 'never';
  const matches = record => record.destinationId === catalog.destinationId &&
    record.computerId === repo.computerId && record.folderName === repo.folderName &&
    record.volumeUniqueId === config.destination.volumeUniqueId &&
    record.sourceFingerprint === sourceFingerprint(config);
  if (!config.jobs?.some(job => job.enabled) || !config.destination.volumeUniqueId ||
      !matches(lastClean) || (automatic && !matches(enrollment))) return 'setup';
  if (!repo.currentTransactionId || repo.currentTransactionId !== lastClean.transactionId ||
      !repo.currentManifestId || repo.currentManifestId !== lastClean.currentManifestId) return 'integrity';
  if (lastClean.outcome === 'verified-unchanged') {
    const checked = timestamp(catalog.checkedAtUtc, now);
    if (catalog.backupFormatVersion !== 2 || catalog.lastKnown !== false || repo.ownedByCurrentComputer !== true ||
        checked == null || checked < Date.parse(lastClean.verifiedAt) ||
        (repo.committedAt ?? null) !== lastClean.committedAt) return 'integrity';
  }
  return null;
}

// Only migrate untagged legacy evidence before any incremental activity.
function legacyStatusMatches(status, id) {
  return Object.hasOwn(status,'legacyDestinationId') ? Boolean(id && status.legacyDestinationId === id) : !status.appBackups;
}

function validVerification({lastClean:c,lastAttempt:a,lastCommitted:v,now,status}) {
  if (a?.outcome !== 'verified-unchanged') {
    // A later failed attempt does not erase the previous clean check.
    return c?.outcome !== 'verified-unchanged' || Boolean(a?.operationId && a.operationId !== c.operationId);
  }
  if (c?.outcome !== a.outcome || !v || !a.operationId || a.operationId !== c.operationId ||
      a.schema !== 'datasafe.app-backup-result' || a.formatVersion !== 1 || a.backupFormatVersion !== 2 ||
      a.destinationId !== c.destinationId || v.destinationId !== c.destinationId ||
      v.transactionId !== c.transactionId || v.committedAt !== c.committedAt ||
      a.verifiedAt !== c.verifiedAt || timestamp(a.attemptedAt,now) == null ||
      timestamp(c.verifiedAt,now) == null || Date.parse(a.attemptedAt) > Date.parse(c.verifiedAt)) return false;
  const durable=status?.appBackups?.[c.destinationId];
  if (status !== undefined && (!same(durable?.lastAttempt,a) || !same(durable?.lastClean,c) ||
      !same(durable?.lastCommitted,v))) return false;
  const {transactionId,currentManifestId,computerId,folderName,volumeUniqueId,sourceFingerprint}=c;
  return matchesVerification(a,{transactionId,currentManifestId,computerId,folderName,volumeUniqueId,sourceFingerprint},c.committedAt);
}

function evaluate(input) {
  const { config, now, lastClean, lastAttempt, enrollment, taskState } = input;
  const raw = input.status || {};
  const id = config.destination?.id;
  const status = legacyStatusMatches(raw, id) ? raw : {};
  const journal = input.journal || {};
  const incremental = getBackupFormat(config) === 2;
  const automatic = incremental && !input.replacement && enrollment?.enabled === true;
  const issues = new Set();
  const clean = incremental ? (validVerification(input) ? timestamp(lastClean?.verifiedAt, now) : null) :
    timestamp(status.lastBackupResult === 'success' ? status.lastBackupAt : raw.legacyCleanAt?.[id], now, true);
  const { dueAt, slotId } = automatic ? calendar(now, enrollment, clean, taskState) : {};
  if (incremental) {
    const repository = checkRepository(input, automatic);
    if (repository) issues.add(repository);
    if (automatic && (dueAt == null || taskState?.verified !== true)) issues.add('setup');
    if (lastClean && clean == null) issues.add('integrity');
    if (journal.pending) issues.add('interrupted');
    if (lastAttempt?.outcome === 'committed' && (!lastAttempt.operationId || lastAttempt.operationId !== lastClean?.operationId)) {
      issues.add('partial');
    }
  } else {
    if (status.destinationStatus === 'Drive Not Connected') issues.add('offline');
    if (status.destinationStatus === 'Destination Not Recognized') issues.add('wrong-drive');
    if (['warning', 'error'].includes(status.integrity?.level)) issues.add('integrity');
    if (status.lastBackupResult && status.lastBackupResult !== 'success') issues.add(failure(status.lastBackupResult));
    if (status.lastBackupResult === 'success' && clean == null) issues.add('integrity');
  }
  const blocked = [...issues][0];
  const failedAt = timestamp(journal.firstFailureAt, now);
  const outstanding = automatic && journal.failureCode && (failedAt == null || clean == null || failedAt > clean ||
    (journal.pending && lastClean?.outcome === 'verified-unchanged'));
  if (outstanding) issues.add(failure(journal.failureCode));
  if (incremental && lastAttempt && (!lastAttempt.operationId || lastAttempt.operationId !== lastClean?.operationId) &&
      lastAttempt.outcome !== 'committed') issues.add(failure(lastAttempt.failureCode || lastAttempt.outcome));
  if (clean == null) issues.add('never');
  if (!automatic && (incremental || !config.schedule?.enabled)) issues.add('manual');
  return { issues, automatic, clean, dueAt, slotId, blocked, failedAt, outstanding, journal };
}

function nextAction(input) {
  const { now, activeOperation } = input;
  const { automatic, slotId, dueAt, blocked, failedAt, journal, outstanding } = evaluate(input);
  const decision = (action, reason, time) => ({ action, reason, slotId: slotId ?? null, nextEligibleAt: iso(time) });
  if (activeOperation) return decision('wait', 'running');
  if (!automatic) return decision('wait', 'manual');
  if (journal.pending) return decision('reconcile', 'interrupted');
  if (blocked) return decision('blocked', blocked);
  if (!slotId) return decision('wait', 'scheduled', dueAt);
  if (outstanding && !['busy', 'transient'].includes(journal.failureCode)) {
    return decision('blocked', failure(journal.failureCode));
  }
  if (journal.slotId > slotId) return decision('blocked', 'clock');
  if (journal.slotId === slotId) {
    if (!outstanding || failedAt == null || ![1, 2].includes(journal.attempts)) {
      return decision('blocked', 'attempted');
    }
    const retryAt = failedAt + (journal.attempts === 1 ? 15 : 60) * minute;
    if (now < retryAt) return decision('wait', 'retry', retryAt);
    return decision('run', 'retry', retryAt);
  }
  return decision('run', 'due', dueAt);
}

function milestone(days) {
  if (days >= 30) return [30 + 7 * Math.floor((days - 30) / 7), 'critical'];
  if (days >= 14) return [14, 'red'];
  if (days >= 7) return [7, 'orange'];
  if (days >= 3) return [3, 'yellow'];
  return [0, 'late'];
}

// A stale binding persists independently of how overdue the calendar is.
// This is evidence for review only, never authority to run a backup.
function hasDestinationMismatch({enrollment,config,taskState,destinationMismatchOnly}) {
  return Boolean(enrollment?.enabled && enrollment.destinationId && enrollment.volumeUniqueId &&
    (destinationMismatchOnly === true || (taskState?.verified === true &&
      (enrollment.destinationId !== config.destination.id || enrollment.volumeUniqueId !== config.destination.volumeUniqueId))));
}

// The journal is replaced on re-enrollment and retained for reminder edits.
// Keep one observation in its string receipts, independent of slot/attempts.
const incidentPrefix = 'care:v1:';
const acceptedPrefix = 'care:accepted:';
const receiptStarts = prefix => key => typeof key === 'string' && key.startsWith(prefix);
const isIncident = receiptStarts(incidentPrefix);
const isAccepted = receiptStarts(acceptedPrefix);
function incidentState(input, facts, check) {
  const { enrollment, config, now, activeOperation } = input;
  const { automatic, clean, journal, slotId, dueAt, blocked, outstanding } = facts;
  const receipts = Array.isArray(journal.receipts) ? journal.receipts : [];
  const keep = receipts.filter(key => !isIncident(key) && !isAccepted(key));
  if (!automatic || enrollment.destinationId !== config.destination?.id ||
      enrollment.volumeUniqueId !== config.destination?.volumeUniqueId ||
      !Array.isArray(config.jobs) || enrollment.sourceFingerprint !== sourceFingerprint(config) ||
      input.destinationChanged) return {incidentReceipts:keep};

  const saved = receipts.find(isIncident);
  const [epoch, previous, alerted] = saved?.slice(incidentPrefix.length).split(':') || [];
  const originalDue = Number(epoch);
  const recovered = clean != null && clean >= originalDue && !journal.pending &&
    ['computerId','destinationId','volumeUniqueId','folderName','sourceFingerprint']
      .every(key => enrollment[key] === input.lastClean?.[key]);
  const prior = !recovered && Number.isSafeInteger(originalDue) && Number.isFinite(new Date(originalDue).getTime()) &&
    originalDue > Date.parse(enrollment.enrolledAt) &&
    Object.hasOwn(guidance, previous);
  const current = check && slotId && !activeOperation &&
    (blocked || (outstanding && failure(journal.failureCode)) || (journal.slotId >= slotId && 'missed'));
  if (!prior && !current) return {incidentReceipts:keep};
  const at = prior ? originalDue : dueAt;
  const reason = current || previous;
  const alreadyEscalated = prior && Object.hasOwn(guidance, alerted);
  const escalate = prior && !alreadyEscalated && current && now >= at + 30 * minute;
  const escalationReason = alreadyEscalated ? alerted : escalate ? reason : '';
  keep.push(incidentPrefix + [at,reason,escalationReason].join(':'));
  if (prior) keep.push(...receipts.filter(isAccepted));
  return {incidentReceipts:keep, escalate, escalationReason, active:true, reasonChanged:prior && previous !== reason,
    overdueIncident:escalationReason ? {reason,dueAt:iso(at),lastVerifiedAt:iso(clean)} : null};
}

function assessHealth(input, {check=false}={}) {
  const { now, config, activeOperation, enrollment } = input;
  const facts = evaluate(input);
  const { issues, automatic, clean, dueAt, slotId, journal, outstanding, failedAt } = facts;
  const incident = incidentState(input,facts,check);
  const running = Boolean(activeOperation);
  const late = Boolean(slotId && !running && now >= dueAt + 15 * minute);
  if (!running && slotId && journal.slotId >= slotId && !issues.size) issues.add('missed');
  const urgent = [...issues].filter(issue => !['manual', 'never'].includes(issue));
  if (late) issues.add('late');
  const primary = running ? 'running' : [...issues][0] || 'ready';
  const [title, generalAction] = guidance[primary];
  const sourceFailure = (outstanding ? journal.failureCode : input.lastAttempt?.failureCode) === 'source';
  const action = primary === 'partial' && sourceFailure
    ? 'Check the protected location. Reconnect the drive or use Change on the protected item to locate a renamed folder. Then run a backup.'
    : generalAction;
  const [stage, severity] = milestone((now - dueAt) / day);
  const level = late ? severity : urgent.length || issues.has('never') ? 'warning' : 'info';

  // A receipt for immediate guidance also consumes the current reminder.
  // Receipt scope never leaves the local controller.
  const scope = JSON.stringify([enrollment?.computerId, config.destination?.id, iso(dueAt)]);
  const prefix = scope + ':day:';
  const reminder = prefix + stage;
  // A toast speaks only for its primary issue. Hidden issues must still
  // qualify when the customer resolves that first blocker.
  const immediate = urgent.slice(0,1).map(issue => scope + ':' + issue + ':' + (outstanding ? failedAt : ''));
  const seen = new Set(Array.isArray(journal.receipts) ? journal.receipts : []);
  const covered = [...seen].some(key => typeof key === 'string' && key.startsWith(prefix) && Number(key.slice(prefix.length)) >= stage);
  const enabled = (enrollment?.reminders ?? config.reminders?.enabled) === true;
  const fresh = immediate.find(key => !seen.has(key));
  let notificationKey = null;
  if (automatic && !running) {
    if (fresh && (outstanding || journal.pending || !dueAt || issues.has('missed') || (enabled && (slotId || issues.has('setup') || input.catalog?.inspectionFailed)))) {
      notificationKey = fresh;
    } else if (enabled && late && !covered) notificationKey = reminder;
  }
  // The dashboard persists even when Windows rejects the escalation. Only
  // consume the same displayed condition; other urgent issues still qualify.
  const accepted = acceptedPrefix + primary;
  if (incident.active && incident.incidentReceipts.includes(accepted)) {
    notificationKey = null;
  } else if (incident.escalate) {
    // A reconnect can expose a new urgent failure on the escalation tick.
    // Keep that action while reserving the overdue warning on the dashboard.
    const distinctUrgent = incident.reasonChanged && fresh && (outstanding || journal.pending || issues.has('missed'));
    if (!distinctUrgent) notificationKey = immediate.some(key=>seen.has(key)) ? null : 'care:overdue';
  } else if (incident.escalationReason &&
      (primary === incident.escalationReason || notificationKey === reminder)) {
    notificationKey = null;
  }
  const notificationReceipts = notificationKey ? [...immediate, ...(slotId ? [reminder] : [])] : [];
  if (notificationKey && incident.active) notificationReceipts.push(accepted);
  const elapsed = late && stage ? ' Overdue by ' + Math.floor((now - dueAt) / day) + ' days.' : '';
  const clock = input.taskState?.calendar;
  const scheduleMismatchOnly = automatic && !running && dueAt != null &&
    issues.size === 1 && issues.has('setup') &&
    hasDestinationMismatch(input) &&
    ['computerId','folderName','sourceFingerprint'].every(key => enrollment[key] === input.lastClean?.[key]) &&
    input.lastAttempt?.outcome === 'verified-unchanged' && !Object.hasOwn(input.lastAttempt,'scheduledBinding') &&
    input.status !== undefined && clean != null && !input.catalog?.inspectionFailed && !checkRepository(input,false);
  return { issues: [...issues], title, action, message: title + '.' + elapsed + ' ' + action + ' Get help in DataSafe.',
    ...(scheduleMismatchOnly ? {scheduleMismatchOnly} : {}),
    dueOffset:clock?.dueAt === dueAt ? clock?.dueOffset : undefined,
    verifiedOffset:clean != null && clock?.verifiedMs === clean ? clock.verifiedOffset : undefined,
    attemptOffset:clock?.attemptMs === Date.parse(input.lastAttempt?.attemptedAt) ? clock.attemptOffset : undefined,
    level, lastSuccessAt: iso(clean), dueAt: iso(dueAt), slotId: slotId ?? null,
    overdueIncident:incident.overdueIncident ?? null,
    ...(check ? {incidentReceipts:incident.incidentReceipts} : {}),
    notificationKey, notificationReceipts };
}

module.exports = { assessHealth, nextAction, legacyStatusMatches, hasDestinationMismatch };
