(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DataSafeBackupView = api;
})(typeof window !== "undefined" ? window : this, function () {
  function format(config) {
    return config?.destination?.backupFormatVersion ?? config?.incrementalFormatVersion ?? 1;
  }

  function formatBackupBytes(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return "";
    if (bytes < 1000) return bytes + (bytes === 1 ? " byte" : " bytes");
    const units = ["KB", "MB", "GB", "TB", "PB"];
    let index = 0, divisor = 1000;
    while (bytes >= 999.95 * divisor && index < units.length - 1) {
      divisor *= 1000;
      index++;
    }
    return Math.round(bytes / (divisor / 10)) / 10 + " " + units[index];
  }

  function projectBackupProgress({ operation, progress, now = Date.now() } = {}) {
    const started = new Date(operation?.startedAt).getTime();
    const current = new Date(now).getTime();
    const elapsedSeconds = Number.isFinite(started) && Number.isFinite(current) ? Math.max(0, Math.floor((current - started) / 1000)) : 0;
    const active = operation?.backupFormatVersion === 2 && operation.operationId && operation.destinationId;
    const matches = active && progress?.operationId === operation.operationId &&
      progress.destinationId === operation.destinationId && progress.backupFormatVersion === 2;
    const terminal = matches && ["complete", "finished-with-issue"].includes(progress.phase);
    const newerSnapshot = operation?.timing && (!progress?.timing ||
      Date.parse(operation.timing.sampledAt) > Date.parse(progress.timing.sampledAt));
    const sample = matches && (terminal || !newerSnapshot) ? progress : operation;
    const phase = sample?.phase || "starting";
    const timing = active && sample.timing;
    const activity = timing?.activity;
    const measured = (phase === "staging" && ["copying", "verifying"].includes(activity)) ||
      (["scanning", "applying", "checking"].includes(phase) && phase === activity);
    const labels = { starting: "Preparing your backup…", scanning: "Checking files…", staging: "Copying and checking changes…",
      checking: "Checking the existing backup…",
      copying: timing?.noFilesToCopy ? "No files to copy." : "Copying files…",
      verifying: "Verifying files…", applying: "Saving changes…", complete: "Confirming your backup…",
      "finished-with-issue": "Backup needs attention" };
    let label = labels[measured ? activity : phase] || "Working on your backup…";
    const checked = timing?.filesChecked;
    const checking = measured && activity === "checking" && [timing.verifiedBytes, timing.verifiedFiles,
      timing.verificationTotalBytes, timing.verificationTotalFiles].every(n => Number.isSafeInteger(n) && n >= 0) &&
      timing.verifiedBytes <= timing.verificationTotalBytes && timing.verifiedFiles <= timing.verificationTotalFiles;
    if (checking) {
      label = "Checking your backup";
      if (timing.verificationTotalBytes) {
        label += ` · ${formatBackupBytes(timing.verifiedBytes)} of ${formatBackupBytes(timing.verificationTotalBytes)} checked`;
      }
      label += ` · ${timing.verifiedFiles.toLocaleString()} of ${timing.verificationTotalFiles.toLocaleString()} ${timing.verificationTotalFiles === 1 ? "file" : "files"} verified`;
    } else if (measured && Number.isSafeInteger(checked) && checked > 0) {
      label += ` ${checked.toLocaleString()} ${checked === 1 ? "file" : "files"} ${phase === "checking" ? "scanned" : "checked"}`;
    }
    const sampled = Date.parse(timing?.sampledAt);
    const etaSampled = checking && timing.etaSampledAt !== undefined ? Date.parse(timing.etaSampledAt) : sampled;
    const age = (current - etaSampled) / 1000;
    let etaSeconds = null;
    const saveReminder = "Keep your drive connected.";
    let etaText = phase === "complete" ? "Finishing up…" :
      phase === "checking" ? saveReminder :
      phase === "applying" ? "Still saving your changes. " + saveReminder :
      phase === "finished-with-issue" ? "Check the backup result." : "Calculating backup time…";
    const copyOnly = timing?.etaScope === "copy";
    const fresh = measured && etaSampled >= started && etaSampled <= sampled && sampled <= current && age < 30;
    if (fresh && activity === "copying" && !timing.noFilesToCopy && timing.bytesTotal > 0 && timing.bytesDone <= timing.bytesTotal) {
      const done = formatBackupBytes(timing.bytesDone), total = formatBackupBytes(timing.bytesTotal);
      if (done && total) etaText = `${done} of ${total} copied`;
    }
    const validScope = phase === "checking" ? checking && timing.etaScope === "checking" &&
      timing.verifiedFiles < timing.verificationTotalFiles : timing?.etaScope !== "checking";
    if (fresh && validScope && (!copyOnly || activity === "copying") &&
        Number.isSafeInteger(timing.etaSeconds) && timing.etaSeconds > age) {
      etaSeconds = timing.etaSeconds - Math.floor(age);
      const minutes = Math.round(etaSeconds / 60);
      const duration = etaSeconds < 60 ? "Less than a minute" :
        `About ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
      etaText = copyOnly ? `${duration} of copying left. Saving and checking come next.` : `${duration} remaining`;
      if (phase === "applying") etaText += ". " + saveReminder;
      if (checking) etaText = `${duration} of checking left.`;
    }
    if (phase === "applying" && etaSeconds === null) label = "Backup in progress";
    return { label, elapsedSeconds, indeterminate: true, percent: null, etaSeconds, etaText };
  }

  function scanSummary(attempt) {
    const c = attempt.scanCounts;
    const count = n => Number.isSafeInteger(n) && n >= 0;
    const moved = c?.moved === undefined ? 0 : c.moved;
    if (!c || ![c.files, c.added, moved, c.contentChanged, c.metadataChanged, c.unchanged, attempt.copyBytes].every(count)
        || c.files !== c.added + moved + c.contentChanged + c.metadataChanged + c.unchanged || c.sourceErrors) return "";
    const moves = moved ? `${moved} moved or renamed, ` : "";
    const deleted = attempt.historyCounts?.deletedFiles;
    const deletions = count(deleted) && deleted ? ` ${deleted} deleted.` : "";
    return ` ${c.files} ${c.files === 1 ? "file" : "files"} checked: ${c.added} added, ${moves}${c.contentChanged} content changed, ${c.metadataChanged} metadata only, ${c.unchanged} unchanged.${deletions} ${formatBackupBytes(attempt.copyBytes)} copied.`;
  }

  const validOffset = n => Number.isInteger(n) && Math.abs(n) <= 840;
  const displayDate = new Intl.DateTimeFormat("en-US", {dateStyle:"medium", timeStyle:"medium", timeZone:"UTC"});
  const recoveryDate = new Intl.DateTimeFormat("en-US", {dateStyle:"long", timeStyle:"short", timeZone:"UTC"});

  function displayEpoch(value) {
    const ms = typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? Date.parse(value) : value;
    return Number.isSafeInteger(ms) && ms >= -62135596800000 && ms <= 253402300799999 ? ms : NaN;
  }

  function formatDisplayTime(value, offsetMinutes, offsets, formatter = displayDate) {
    const ms = displayEpoch(value);
    if (!Number.isFinite(ms)) return "";
    const offset = validOffset(offsetMinutes) ? offsetMinutes : offsets?.[ms];
    return validOffset(offset) ? formatter.format(ms + offset * 60000) : formatter.format(ms) + " UTC";
  }

  async function requestDisplayOffsets(desktop, times, isCurrent = () => true) {
    const offsets = {};
    if (!desktop?.displayOffsets) return offsets;
    const batch = [...new Set(times.filter(Number.isFinite))];
    for (let i = 0; i < batch.length; i += 128) {
      if (!isCurrent()) break;
      const slice = batch.slice(i, i + 128);
      try {
        const reply = await desktop.displayOffsets(slice);
        for (const ms of slice) if (validOffset(reply?.[ms])) offsets[ms] = reply[ms];
      } catch { /* Keep labeled UTC for this batch. */ }
    }
    return offsets;
  }

  function projectDriveNotice({driveBlocked, overdue, relatedFailure}) {
    return {combineOverdue:driveBlocked && overdue, combineFailure:driveBlocked && relatedFailure};
  }

  const actions = {
    offline: "Reconnect your backup drive and leave this PC on and signed in.",
    "wrong-drive": "A different drive is connected. Connect the drive you chose for backups.",
    setup: "Review automatic backups in Settings to check your schedule and drive.",
    integrity: "Backup verification needs attention. Get help checking the saved backup before trying again.",
    interrupted: "The backup was interrupted. Get help reviewing the unfinished backup.",
    "low-space": "There is not enough space. Get help checking available backup space.",
    access: "Access was denied. Check permission to read your files and write to the backup drive.",
    failed: "Your backup failed. Review your backup settings before trying again.",
    partial: "Your backup was incomplete. Check that all protected files are available, then run a backup.",
    never: "Run a manual backup to verify your files.",
    missed: "The scheduled backup was not confirmed. Run a backup now."
  };

  function driveNoticeMessage(health, offsets, notice, running) {
    const incident = notice.combineOverdue ? health.overdueIncident : null;
    const dueAt = incident?.dueAt ?? health.dueAt;
    const verifiedAt = incident?.lastVerifiedAt ?? health.lastSuccessAt;
    const due = formatDisplayTime(dueAt, dueAt === health.dueAt ? health.dueOffset : undefined, offsets);
    const last = formatDisplayTime(verifiedAt, verifiedAt === health.lastSuccessAt ? health.verifiedOffset : undefined, offsets);
    const parts = [];
    if (!notice.combineFailure) parts.push(health.action);
    if (notice.combineOverdue) parts.push("Your backup is overdue.");
    if (due) parts.push("Due: " + due + ".");
    parts.push(last ? "Last verified: " + last + "." : "No verified backup on record.");
    for (const issue of health.issues) {
      if (!running && issue === health.issues[0]) continue;
      if (["offline","wrong-drive","never","manual","late"].includes(issue)) continue;
      if (Object.hasOwn(actions,issue)) parts.push(actions[issue]);
    }
    return parts.join(" ");
  }

  function overdueSupport(health, offsets) {
    const incident = health?.overdueIncident;
    if (!incident || health.enabled === false) return null;
    const {reason, dueAt, lastVerifiedAt} = incident;
    // The incident outlives its blocker until verified recovery.
    const issues = Array.isArray(health.issues) ? health.issues : [reason];
    const offline = issues.includes("offline");
    // No prior verification is history, not a second blocker to automatic dispatch.
    const current = issues.find(issue => Object.hasOwn(actions, issue) &&
      !(offline && (issue === "offline" || issue === "never")));
    const action = offline
      ? actions.offline + " " + (current ? actions[current] : "DataSafe will try again automatically.")
      : current ? actions[current] : "Verification is pending. Leave this PC on and signed in.";
    const due = formatDisplayTime(dueAt, dueAt === health.dueAt ? health.dueOffset : undefined, offsets);
    const last = formatDisplayTime(lastVerifiedAt, lastVerifiedAt === health.lastSuccessAt ? health.verifiedOffset : undefined, offsets);
    return {message:"Your backup is overdue. " + action,
      detail:(due ? "Due: " + due + " · " : "") + (last ? "Last verified: " + last : "No verified backup on record.")};
  }

  function projectHealth(health, attempt, offsets) {
    const localTime = (value, offset) => formatDisplayTime(value, offset, offsets);
    const {level, issues, title, action, lastSuccessAt, dueAt} = health;
    const tone = ["red", "critical", "error"].includes(level) ? "error" : ["info","good"].includes(level) ? "good" : "warning";
    const late = issues.includes("late") ? ` Overdue since ${localTime(dueAt,health.dueOffset) || "the missed backup"}.` : "";
    const outcome = attempt?.outcome === "committed" && issues.includes("partial") ? "incomplete scan" : attempt?.outcome;
    return {title:level === "critical" ? "Critical: " + title : title, tone, message:action + late,
      last:localTime(lastSuccessAt,health.verifiedOffset) || "No confirmed date",
      attempt:outcome ? `Latest attempt: ${outcome.replaceAll("-", " ")} · ${localTime(attempt.attemptedAt,health.attemptOffset) || "Time unavailable"}` : "No attempt recorded"};
  }

  function driveConnected(current, v2 = true) {
    return current?.connection === "connected" && (!v2 || current.volumeMatch === true) && !current.lastKnown && current.state !== "invalid";
  }

  function projectBackupView({ config, catalog, lastAttempt, activeOperation, meta, health, displayOffsets, now = Date.now() } = {}) {
    const localTime = (value, offset) => formatDisplayTime(value, offset, displayOffsets);
    const backupFormatVersion = format(config);
    const destinationId = config?.destination?.id;
    const valid = catalog?.schema === "datasafe.app-catalog" && catalog.formatVersion === 1 && catalog.destinationId === destinationId && catalog.backupFormatVersion === backupFormatVersion;
    const current = valid ? catalog : null;
    const v2 = backupFormatVersion === 2;
    const connected = driveConnected(current, v2);
    const jobs = (config?.jobs || []).filter(job => job.enabled);
    const publicJobs = jobs.filter(job => (job.includePublicFolder && String(job.includePublicFolder).trim()) || job.includePublicDesktop);
    const enrollmentIssue = publicJobs.length
      ? "Merged Public-folder sources are unsupported. Choose compatible custom sample sources or remain in Legacy; your source choices have not been changed."
      : !jobs.length ? "Select at least one compatible custom sample source before enrollment." : !connected ? "Refresh and connect the selected drive before enrollment." : "";
    const repositories = v2 ? (current?.repositories || []).map(repository => ({
      computerId: repository.computerId,
      label: `${repository.computerName || repository.computerId} — ${repository.ownedByCurrentComputer ? "This PC" : "Other PC (read-only)"}`,
      readOnly: !repository.ownedByCurrentComputer,
      locations: (repository.locations || []).map(location => ({
        locationId: location.locationId,
        label: location.kind === "latest" ? "Latest Backup" : `Earlier Versions — ${typeof location.label === "string" && location.label.trim() ? location.label : location.kind === "deleted" ? "deleted files" : "changed files"}`,
        partial: location.kind !== "latest",
        explanation: location.kind === "latest" ? "Complete latest committed backup." : "Partial changed/deleted-file history, not a complete snapshot of that date.",
        canOpen: connected && Boolean(repository.capabilities?.browse)
      }))
    })) : [];
    const owned = (current?.repositories || []).filter(repository => repository.ownedByCurrentComputer && repository.computerId === current.currentComputerId);
    const own = owned.length === 1 ? owned[0] : null;
    const saved = Boolean(own?.currentTransactionId && own.currentManifestId);
    const attempt = lastAttempt?.destinationId === destinationId && lastAttempt.backupFormatVersion === backupFormatVersion ? lastAttempt : null;
    const operation = activeOperation?.destinationId === destinationId && activeOperation.backupFormatVersion === backupFormatVersion ? activeOperation : null;
    let title = saved ? "Latest Backup available" : "No confirmed incremental backup";
    let message = saved ? "Latest Backup is the complete committed tree. Earlier Versions contains partial file history." : "Run a manual sample backup after reviewing the selected drive.";
    let tone = saved ? "good" : "warning";
    const matches = v2 && connected && saved && own.currentTransactionId === attempt?.transactionId;
    const confirmed = matches && own.state === "committed" && current.state === "committed";
    const summary = confirmed ? scanSummary(attempt) : "";
    const verified = Date.parse(attempt?.verifiedAt);
    const checked = Date.parse(current?.checkedAtUtc);
    const scheduleWarning = health?.scheduleMismatchOnly === true && health.level === "warning" &&
      health.issues.length === 1 && health.issues[0] === "setup";
    const pendingReady = health?.level === "warning" && health.enabled === false &&
      health.replacement?.pending === true && health.replacement.ready === true;
    const unchanged = attempt?.outcome === "verified-unchanged" && confirmed && !operation &&
      own.currentManifestId === attempt.currentManifestId && own.computerId === attempt.computerId &&
      current.lastKnown === false && verified <= checked && checked <= now &&
      (scheduleWarning || ((health?.level === "info" || pendingReady) && health.issues.every(issue => issue === "manual"))) &&
      Date.parse(health.lastSuccessAt) === verified;
    const justNowUntil = unchanged && now < verified + 60000 ? verified + 60000 : null;
    const checkedLabel = unchanged
      ? `Checked ${justNowUntil ? "just now" : localTime(attempt.verifiedAt,health.verifiedOffset)} — no changes found.` : "";
    if (unchanged && scheduleWarning) {
      title = "Automatic backups need attention";
      tone = "warning";
      message = "Backup checked — no changes found. Automatic backups need attention. Review your schedule in Settings.";
    } else if (unchanged) {
      title = "Backup checked";
      message = checkedLabel;
    } else if (lastAttempt?.outcome === "verified-unchanged") {
      title = "Backup check needs confirmation";
      tone = "warning";
      message = "Refresh backup history to confirm the last check for this drive.";
    } else if (attempt?.outcome === "committed") {
      if (confirmed && (summary || !attempt.recoveryAction || attempt.recoveryAction === "none")) {
        title = "Your backup is up to date";
        message = summary ? summary.trim() : message;
        const history = [];
        const hasHistory = kind => own.capabilities?.browse && own.locations?.some(location =>
          location.kind === kind && location.transactionId === attempt.transactionId);
        const c = attempt.scanCounts;
        const updatesOnly = summary && c.contentChanged && !c.added && !c.metadataChanged && !c.moved && !attempt.historyCounts?.deletedFiles;
        const previous = updatesOnly && c.contentChanged === 1 && attempt.historyCounts?.previousVersions === 1 && hasHistory("previous");
        if (updatesOnly) {
          const lead = `${c.contentChanged} ${c.contentChanged === 1 ? "file" : "files"} updated (${formatBackupBytes(attempt.copyBytes)}).`;
          message = lead + (previous ? " Your previous version is available." : "") +
            ` ${c.files} ${c.files === 1 ? "file" : "files"} checked, ${c.unchanged} unchanged.`;
        }
        for (const [key, label] of [["previousVersions", "previous version"], ["deletedFiles", "deleted file"]]) {
          const n = attempt.historyCounts?.[key];
          if (summary && !previous && Number.isSafeInteger(n) && n > 0 && hasHistory(key === "previousVersions" ? "previous" : "deleted")) {
            history.push(`${n} ${label}${n === 1 ? "" : "s"}`);
          }
        }
        if (history.length) message += ` Earlier Versions now includes ${history.join(" and ")}.`;
        if (attempt.copyBytes === 0 && !attempt.scanCounts?.moved && !attempt.scanCounts?.added && !attempt.scanCounts?.contentChanged) {
          message += " No file content needed copying. DataSafe still checks your files for changes.";
        }
      } else {
        tone = "warning";
        message += confirmed ? " Recovery did not confirm a new scan." : " The last attempt could not be matched to this backup.";
      }
    } else if (attempt) {
      title = attempt.recoveryAction === "rolledBack" ? "Update rolled back" : attempt.outcome === "committed-with-warning" ? "Backup saved — attention needed" : attempt.outcome === "busy" ? "Backup already running" : "Backup needs attention";
      tone = attempt.outcome === "failed" ? "error" : "warning";
      const warnings = (attempt.warnings || []).map(warning => {
        if (typeof warning === "string") return warning;
        if (typeof warning?.Message === "string" && warning.Message.trim()) return warning.Message;
        return typeof warning?.Code === "string" ? warning.Code : "";
      });
      const staleWarning = attempt.outcome === "committed-with-warning" && !matches;
      if (staleWarning) title = saved && !attempt.transactionId ? "Saved backup needs attention" : "Backup needs attention";
      message = [staleWarning && attempt.transactionId ? "" : attempt.message, ...warnings, saved ? "The last confirmed Latest Backup is retained." : "No new commit has been confirmed."].filter(Boolean).join(" ");
      if (attempt.outcome === "committed-with-warning") message += summary;
    }
    if (!connected) {
      title = current?.connection === "disconnected" || current?.lastKnown ? "Backup drive disconnected" : "Backup catalog needs attention";
      tone = "warning";
      message = current?.lastKnown || current?.connection === "disconnected"
        ? "Reconnect your backup drive. DataSafe will check it automatically." + (current?.lastKnown ? " Showing last-known history only." : "")
        : "Check that the correct backup drive is connected, then select Refresh backup history.";
    } else if (["invalid", "recovery-required"].includes(current.state) && attempt?.outcome !== "committed-with-warning") {
      title = "Backup interrupted"; tone = "warning";
      message = own?.state === "recovery-required" && own.capabilities?.manualBackup
        ? "Keep the drive connected and select Run backup to recover the unfinished backup."
        : "Leave the backup files in place and contact One Bite Technology for help.";
    }
    if (operation && connected) { title = "Backup in progress"; tone = "warning"; message = projectBackupProgress({ operation }).label; }
    if (health && title === "Your backup is up to date") title = "Backup scan completed";
    const offline = current?.connection === "disconnected" || current?.lastKnown;
    const known = connected || offline ? own : null;
    const completed = localTime(known?.committedAt);
    const created = localTime(known?.backupCreatedAt, known?.createdOffsetMinutes);
    const backupTimeLabel = unchanged ? `Last version saved: ${completed || created || "Time unavailable"}` :
      completed ? `Completed: ${completed}` : created ? `Backup created: ${created}` : "Time unavailable";
    const folder = known?.folderName || known?.computerName || config?.computerName || meta?.computerName;
    const base = (config?.destination?.driveLetter || "?").replace(/:$/, "") + ":\\DataSafe Backups";
    const layout = folder && !/[<>:"/\\|?*\x00-\x1f]/.test(folder) && !/^\.+$/.test(folder)
      ? base + "\\" + folder + "\\Latest Backup" : base;
    return {
      backupFormatVersion, title, message, tone, backupTimeLabel, repositories, unchanged, justNowUntil, checkedLabel,
      layout,
      replacementStep: !v2 ? null : !connected ? "reconnect" : health?.replacement?.canReuse ? "schedule"
        : health?.replacement?.pending ? (health.replacement.ready ? "settings" : "manual") : null,
      countStatus: offline ? "Drive disconnected" : current && !connected ? "Unavailable" : "",
      snapshotCount: v2 ? (saved ? 1 : 0) : (current?.legacySnapshots || []).length,
      canEnroll: !v2 && !enrollmentIssue,
      enrollmentIssue,
      canManualBackup: connected && (own ? Boolean(own.capabilities?.manualBackup) : ["empty", "identity-missing", "committed"].includes(current?.state) && (current.repositories || []).every(repository => repository.state === "committed" && !repository.ownedByCurrentComputer)),
      capabilities: { manualVerify: !v2, automaticRetention: !v2, legacyRestore: !v2 },
      storageEstimate: v2 ? "Incremental storage estimate not calculated" : "Legacy estimate",
      limitations: "Verify, assisted restore and automatic retention are unavailable for incremental beta. Browse ordinary files to recover them; full point-in-time restore, migration and deletion approval are not included."
    };
  }
  function projectOneDriveSetup(cloud, now = Date.now(), offsets) {
    const failed = cloud?.outcome === "failed";
    const data = failed ? cloud.previous : cloud;
    const time = typeof data?.checkedAt === "string" ? Date.parse(data.checkedAt) : NaN;
    const valid = data?.outcome === "checked" && data.provider === "OneDrive" &&
      data.verificationScope === "local-configuration" && typeof data.requestId === "string" &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(data.requestId) &&
      Number.isFinite(time) && time >= 0 && time <= now && new Date(time).toISOString() === data.checkedAt &&
      ["user", "machine", "absent"].includes(data.installation) &&
      typeof data.accountConfigured === "boolean" && typeof data.running === "boolean" &&
      [data.desktop, data.documents].every(value => ["inside", "outside", "unknown"].includes(value));
    if (!valid && !failed) return {
      title: "Setup not checked", message: "Review OneDrive on this PC. This does not verify uploads.",
      checkedLabel: "", action: "Select Check OneDrive setup to get a fresh result.", tone: "neutral"
    };

    let message = "No previous check is available.";
    let action = "To check upload progress, select the OneDrive cloud icon near the Windows clock.";
    let tone = "success";
    if (valid) {
      tone = "warning";
      if (data.installation === "absent") {
        message = data.running ? "OneDrive is running, but its installation could not be located." : "No OneDrive installation was found.";
        action = "Check the OneDrive installation or get help.";
      } else if (!data.running) {
        message = "OneDrive is installed but was not running.";
        action = "Start OneDrive, then check setup again.";
      } else if (!data.accountConfigured) {
        message = "OneDrive is running, but no configured account was detected.";
        action = "Check your account via the OneDrive cloud icon near the Windows clock.";
      } else if (data.desktop !== "inside" || data.documents !== "inside") {
        const folders = [];
        if (data.desktop !== "inside") folders.push("Desktop");
        if (data.documents !== "inside") folders.push("Documents");
        message = "OneDrive is running, but not all folder locations could be confirmed inside OneDrive.";
        action = "Check " + folders.join(" and ") + " using the OneDrive cloud icon near the Windows clock.";
      } else {
        tone = "success";
        message = "OneDrive is running. Desktop and Documents are in OneDrive.";
      }
    }
    const date = valid ? formatDisplayTime(time, undefined, offsets) : "";
    if (failed) return {
      title: "OneDrive setup could not be checked", message: valid ? "Earlier result: " + message : message,
      checkedLabel: valid ? "Previous check: " + date : "", action: "Retry the check or get help.", tone: "error"
    };
    return { title: tone === "success" ? "OneDrive setup checked" : "Review OneDrive setup",
      message, checkedLabel: "Checked: " + date, action, tone };
  }
  return { projectBackupView, projectBackupProgress, formatBackupBytes, projectHealth, overdueSupport, projectDriveNotice, driveNoticeMessage, driveConnected, projectOneDriveSetup,
    formatDisplayTime, displayEpoch, validOffset, recoveryDate, requestDisplayOffsets };
});
