(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DataSafeBackupView = api;
})(typeof window !== "undefined" ? window : this, function () {
  function format(config) {
    return config?.destination?.backupFormatVersion ?? config?.incrementalFormatVersion ?? 1;
  }

  function projectBackupProgress({ operation, progress, now = Date.now() } = {}) {
    const started = new Date(operation?.startedAt).getTime();
    const elapsedSeconds = Number.isFinite(started) ? Math.max(0, Math.floor((new Date(now).getTime() - started) / 1000)) : 0;
    const labels = { starting: "Checking the backup drive", scanning: "Checking your files", staging: "Copying and checking changes", applying: "Saving the update", complete: "Confirming the saved update", "finished-with-issue": "Backup needs attention" };
    return { label: labels[progress?.phase || operation?.phase] || "Working on your backup", elapsedSeconds, indeterminate: true, percent: null, etaSeconds: null };
  }

  function scanSummary(attempt) {
    const c = attempt.scanCounts;
    const count = n => Number.isSafeInteger(n) && n >= 0;
    const moved = c?.moved === undefined ? 0 : c.moved;
    if (!c || ![c.files, c.added, moved, c.contentChanged, c.metadataChanged, c.unchanged, attempt.copyBytes].every(count)
        || c.files !== c.added + moved + c.contentChanged + c.metadataChanged + c.unchanged || c.sourceErrors) return "";
    const moves = moved ? `${moved} moved or renamed, ` : "";
    return ` ${c.files} ${c.files === 1 ? "file" : "files"} checked: ${c.added} added, ${moves}${c.contentChanged} content changed, ${c.metadataChanged} metadata only, ${c.unchanged} unchanged. ${attempt.copyBytes} ${attempt.copyBytes === 1 ? "byte" : "bytes"} copied.`;
  }

  function localTime(value, offsetMinutes) {
    if (!value) return "";
    const date = new Date(value);
    const options = { dateStyle: "medium", timeStyle: "short" };
    // Windows may know a local time zone that Electron's ICU does not.
    if (Number.isInteger(offsetMinutes) && Math.abs(offsetMinutes) <= 840) {
      date.setTime(date.getTime() + offsetMinutes * 60000);
      options.timeZone = "UTC";
    }
    return Number.isFinite(date.getTime())
      ? new Intl.DateTimeFormat(undefined, options).format(date)
      : "";
  }

  function projectHealth(health, attempt) {
    const {level, issues, title, action, lastSuccessAt, dueAt} = health;
    const tone = ["red", "critical", "error"].includes(level) ? "error" : ["info","good"].includes(level) ? "good" : "warning";
    const late = issues.includes("late") ? ` Overdue since ${localTime(dueAt,health.dueOffset) || "the missed backup"}.` : "";
    const outcome = attempt?.outcome === "committed" && issues.includes("partial") ? "incomplete scan" : attempt?.outcome;
    return {title:level === "critical" ? "Critical: " + title : title, tone, message:action + late,
      last:localTime(lastSuccessAt,health.verifiedOffset) || "No confirmed date",
      attempt:outcome ? `Latest attempt: ${outcome.replaceAll("-", " ")} · ${localTime(attempt.attemptedAt,health.attemptOffset) || "Time unavailable"}` : "No attempt recorded"};
  }

  function projectBackupView({ config, catalog, lastAttempt, activeOperation, meta, health } = {}) {
    const backupFormatVersion = format(config);
    const destinationId = config?.destination?.id;
    const valid = catalog?.schema === "datasafe.app-catalog" && catalog.formatVersion === 1 && catalog.destinationId === destinationId && catalog.backupFormatVersion === backupFormatVersion;
    const current = valid ? catalog : null;
    const v2 = backupFormatVersion === 2;
    const connected = current?.connection === "connected" && (!v2 || current.volumeMatch === true) && !current.lastKnown && current.state !== "invalid";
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
    if (attempt?.outcome === "committed") {
      if (confirmed && (summary || !attempt.recoveryAction || attempt.recoveryAction === "none")) {
        title = "Your backup is up to date";
        message = summary ? summary.trim() : message;
        const history = [];
        for (const [key, label] of [["previousVersions", "previous version"], ["deletedFiles", "deleted file"]]) {
          const n = attempt.historyCounts?.[key];
          if (summary && Number.isSafeInteger(n) && n > 0) history.push(`${n} ${label}${n === 1 ? "" : "s"}`);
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
    if (operation && connected) { title = "Backup in progress"; tone = "warning"; message = "Incremental backup. Elapsed time is shown; a copy ETA is not available."; }
    if (health && title === "Your backup is up to date") title = "Backup scan completed";
    const offline = current?.connection === "disconnected" || current?.lastKnown;
    const known = connected || offline ? own : null;
    const completed = localTime(known?.committedAt);
    const created = localTime(known?.backupCreatedAt, known?.createdOffsetMinutes);
    const backupTimeLabel = completed ? `Completed: ${completed}` : created ? `Backup created: ${created}` : "Time unavailable";
    const folder = known?.folderName || known?.computerName || config?.computerName || meta?.computerName;
    const base = (config?.destination?.driveLetter || "?").replace(/:$/, "") + ":\\DataSafe Backups";
    const layout = folder && !/[<>:"/\\|?*\x00-\x1f]/.test(folder) && !/^\.+$/.test(folder)
      ? base + "\\" + folder + "\\Latest Backup" : base;
    return {
      backupFormatVersion, title, message, tone, backupTimeLabel, repositories,
      layout,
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
  return { projectBackupView, projectBackupProgress, projectHealth };
});
