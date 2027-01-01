const state = {
  config: null,
  status: null,
  meta: null,
  storage: null,
  driveInsights: null,
  backupProgress: null,
  backupTiming: null,
  catalog: null,
  lastAttempt: null,
  activeOperation: null,
  catalogRequest: 0,
  notifiedUpdateVersion: null,
  pendingUpdateVersion: null,
  updateChannelDraft: null,
  appearanceDraftLogoDataUrl: null,
  settingsActivePanelId: "automation-section",
  notifiedDriveInsightSignature: null,
  initialAutomationPromptShown: false,
  actionInFlight: false,
  termsBypassedForSession: false,
  detectedBrowsers: [],
  detectedEmailData: [],
  detectedUserFolders: [],
  pendingAddItem: null,
  restoreTargetPath: ""
};

let backupProgressTimer = null;
let updateCheckTimer = null;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const el = {
  backupStatusCard: document.getElementById("backup-status-card"),
  protectionState: document.getElementById("protection-state"),
  protectionMessage: document.getElementById("protection-message"),
  lastBackup: document.getElementById("last-backup"),
  lastBackupDetail: document.getElementById("last-backup-detail"),
  snapshotCount: document.getElementById("snapshot-count"),
  snapshotCountLabel: document.getElementById("snapshot-count-label"),
  knownDestinationSelect: document.getElementById("known-destination-select"),
  betaSummary: document.getElementById("beta-summary"),
  betaConfirmManual: document.getElementById("beta-confirm-manual"),
  betaConfirmLimitations: document.getElementById("beta-confirm-limitations"),
  enrollIncremental: document.getElementById("enroll-incremental"),
  refreshBackups: document.getElementById("refresh-backups"),
  backupLocations: document.getElementById("backup-locations"),
  betaLimitations: document.getElementById("beta-limitations"),
  cloudSummary: document.getElementById("cloud-summary"),
  cloudChecked: document.getElementById("cloud-checked"),
  cloudAction: document.getElementById("cloud-action"),
  cloudOpen: document.getElementById("cloud-open"),
  cloudHealthIndicator: document.getElementById("cloud-health-indicator"),
  cloudHealthLabel: document.getElementById("cloud-health-label"),
  buildVersion: document.getElementById("build-version"),
  versionStatusPill: document.getElementById("version-status-pill"),
  versionStatusLight: document.getElementById("version-status-light"),
  jobsList: document.getElementById("jobs-list"),
  destinationMode: document.getElementById("destination-mode"),
  destinationDriveLetter: document.getElementById("destination-drive-letter"),
  destinationLabel: document.getElementById("destination-label"),
  destinationBaseFolder: document.getElementById("destination-base-folder"),
  destinationPickedSummary: document.getElementById("destination-picked-summary"),
  destinationHealthSummary: document.getElementById("destination-health-summary"),
  destinationFinalSummary: document.getElementById("destination-final-summary"),
  headerCustomerLogo: document.getElementById("header-customer-logo"),
  backupSizeEstimate: document.getElementById("backup-size-estimate"),
  destinationFreeSpace: document.getElementById("destination-free-space"),
  destinationIntegritySummary: document.getElementById("destination-integrity-summary"),
  destinationModeSummary: document.getElementById("destination-mode-summary"),
  retentionDays: document.getElementById("retention-days"),
  retentionMonths: document.getElementById("retention-months"),
  retentionYears: document.getElementById("retention-years"),
  scheduleEnabled: document.getElementById("schedule-enabled"),
  scheduleFrequency: document.getElementById("schedule-frequency"),
  scheduleDayOfWeek: document.getElementById("schedule-day-of-week"),
  scheduleTime: document.getElementById("schedule-time"),
  timeFormat: document.getElementById("time-format"),
  remindersEnabled: document.getElementById("reminders-enabled"),
  reminderDays: document.getElementById("reminder-days"),
  cloudCheckEnabled: document.getElementById("cloud-check-enabled"),
  supportName: document.getElementById("support-name"),
  supportPhone: document.getElementById("support-phone"),
  supportEmail: document.getElementById("support-email"),
  supportUrl: document.getElementById("support-url"),
  appearanceLogoPreviewShell: document.getElementById("appearance-logo-preview-shell"),
  appearanceLogoPreview: document.getElementById("appearance-logo-preview"),
  appearanceLogoEmpty: document.getElementById("appearance-logo-empty"),
  appearanceUploadLogo: document.getElementById("appearance-upload-logo"),
  appearanceClearLogo: document.getElementById("appearance-clear-logo"),
  licensingServiceUrl: document.getElementById("licensing-service-url"),
  licensingCustomerRef: document.getElementById("licensing-customer-ref"),
  licensingWarningDays: document.getElementById("licensing-warning-days"),
  licensingGraceDays: document.getElementById("licensing-grace-days"),
  licensingStatusCopy: document.getElementById("licensing-status-copy"),
  receiveBetaUpdates: document.getElementById("receive-beta-updates"),
  saveConfig: document.getElementById("save-config"),
  runBackup: document.getElementById("run-backup"),
  runCloudCheck: document.getElementById("run-cloud-check"),
  openRestore: document.getElementById("open-restore"),
  installAutomation: document.getElementById("install-automation"),
  browseDestination: document.getElementById("browse-destination"),
  manageDestination: document.getElementById("manage-destination"),
  useManagedFolder: document.getElementById("use-managed-folder"),
  useExistingFolder: document.getElementById("use-existing-folder"),
  openSettings: document.getElementById("open-settings"),
  closeSettings: document.getElementById("close-settings"),
  settingsDrawer: document.getElementById("settings-drawer"),
  settingsNav: document.getElementById("settings-nav"),
  settingsPanelStage: document.getElementById("settings-panel-stage"),
  settingsRetentionSummary: document.getElementById("settings-retention-summary"),
  settingsScheduleSummary: document.getElementById("settings-schedule-summary"),
  appVersion: document.getElementById("app-version"),
  settingsVersionCopy: document.getElementById("settings-version-copy"),
  updateLatestVersion: document.getElementById("update-latest-version"),
  updateStatus: document.getElementById("update-status"),
  checkUpdates: document.getElementById("check-updates"),
  downloadUpdate: document.getElementById("download-update"),
  installUpdate: document.getElementById("install-update"),
  reportIssue: document.getElementById("report-issue"),
  openLogsFolder: document.getElementById("open-logs-folder"),
  updateProgressShell: document.getElementById("update-progress-shell"),
  updateProgressBar: document.getElementById("update-progress-bar"),
  updateProgressLabel: document.getElementById("update-progress-label"),
  resultModal: document.getElementById("result-modal"),
  resultModalTitle: document.getElementById("result-modal-title"),
  resultModalMessage: document.getElementById("result-modal-message"),
  resultDetails: document.getElementById("result-modal-details"),
  resultDiagnostic: document.getElementById("result-modal-diagnostic"),
  resultProgressShell: document.getElementById("result-progress-shell"),
  resultProgressBar: document.getElementById("result-progress-bar"),
  resultProgressLabel: document.getElementById("result-progress-label"),
  resultProgressDetail: document.getElementById("result-progress-detail"),
  resultProgressElapsed: document.getElementById("result-progress-elapsed"),
  resultProgressEta: document.getElementById("result-progress-eta"),
  resultModalList: document.getElementById("result-modal-list"),
  resultModalSecondary: document.getElementById("result-modal-secondary"),
  resultModalClose: document.getElementById("result-modal-close"),
  addJob: document.getElementById("add-job"),
  detectUserFolders: document.getElementById("detect-user-folders"),
  detectBrowsers: document.getElementById("detect-browsers"),
  detectEmailData: document.getElementById("detect-email-data"),
  jobTemplate: document.getElementById("job-template"),
  browserModal: document.getElementById("browser-modal"),
  browserModalMessage: document.getElementById("browser-modal-message"),
  browserModalList: document.getElementById("browser-modal-list"),
  browserModalClose: document.getElementById("browser-modal-close"),
  browserModalApply: document.getElementById("browser-modal-apply"),
  emailModal: document.getElementById("email-modal"),
  emailModalMessage: document.getElementById("email-modal-message"),
  emailModalList: document.getElementById("email-modal-list"),
  emailModalClose: document.getElementById("email-modal-close"),
  emailModalApply: document.getElementById("email-modal-apply"),
  userFolderModal: document.getElementById("user-folder-modal"),
  userFolderModalMessage: document.getElementById("user-folder-modal-message"),
  userFolderModalList: document.getElementById("user-folder-modal-list"),
  userFolderModalClose: document.getElementById("user-folder-modal-close"),
  userFolderModalApply: document.getElementById("user-folder-modal-apply"),
  addItemModal: document.getElementById("add-item-modal"),
  addItemChooseFolder: document.getElementById("add-item-choose-folder"),
  addItemChooseFile: document.getElementById("add-item-choose-file"),
  addItemSelectionName: document.getElementById("add-item-selection-name"),
  addItemSelectionPath: document.getElementById("add-item-selection-path"),
  addItemModalClose: document.getElementById("add-item-modal-close"),
  addItemModalApply: document.getElementById("add-item-modal-apply"),
  restoreSnapshotSelect: document.getElementById("restore-snapshot-select"),
  restoreJobSelect: document.getElementById("restore-job-select"),
  restoreSupportNote: document.getElementById("restore-support-note"),
  restoreModeSelect: document.getElementById("restore-mode-select"),
  restorePickTarget: document.getElementById("restore-pick-target"),
  restoreTargetSummary: document.getElementById("restore-target-summary"),
  runRestore: document.getElementById("run-restore"),
  termsGate: document.getElementById("terms-gate"),
  termsCopy: document.getElementById("terms-copy"),
  termsConfirm: document.getElementById("terms-confirm"),
  termsAccept: document.getElementById("terms-accept"),
  termsSkip: document.getElementById("terms-skip"),
  settingsTermsCopy: document.getElementById("settings-terms-copy"),
  settingsTermsStatus: document.getElementById("settings-terms-status")
};

async function request(url, options = {}) {
  if (window.onebiteDesktop) {
    return desktopRequest(url, options);
  }

  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json"
    },
    ...options
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Request failed.");
  }

  return payload;
}

async function desktopRequest(url, options = {}) {
  const body = options.body ? JSON.parse(options.body) : null;

  if (url === "/api/state") {
    return window.onebiteDesktop.getState();
  }

  if (url === "/api/config" && options.method === "POST") {
    return window.onebiteDesktop.saveConfig(body);
  }

  if (url === "/api/run-backup" && options.method === "POST") {
    return window.onebiteDesktop.runBackup(body);
  }

  if (url === "/api/enroll-incremental" && options.method === "POST") {
    return window.onebiteDesktop.enrollIncrementalTest(body);
  }

  if (url === "/api/check-cloud" && options.method === "POST") {
    return window.onebiteDesktop.checkCloud();
  }

  if (url === "/api/install-automation" && options.method === "POST") {
    return window.onebiteDesktop.installAutomation();
  }

  if (url === "/api/check-updates" && options.method === "POST") {
    return window.onebiteDesktop.checkForUpdates(body);
  }

  if (url === "/api/detect-browsers") {
    return window.onebiteDesktop.detectBrowsers();
  }

  if (url === "/api/detect-user-folders") {
    return window.onebiteDesktop.detectUserFolders();
  }

  if (url === "/api/detect-email-data") {
    return window.onebiteDesktop.detectEmailData();
  }

  if (url === "/api/storage-analysis") {
    return window.onebiteDesktop.analyzeStorage();
  }

  if (url === "/api/restore-snapshot" && options.method === "POST") {
    return window.onebiteDesktop.restoreSnapshot(body);
  }

  if (url === "/api/restore-plan" && options.method === "POST") {
    return window.onebiteDesktop.planRestore(body);
  }

  throw new Error(`Unsupported desktop request: ${url}`);
}

function normalizeConfig(config) {
  const existingDestination = config.destination || {};
  const normalizedBaseFolder = existingDestination.baseFolder === "One Bite Backups" || existingDestination.baseFolder === "OB Tools Backup" || !existingDestination.baseFolder
    ? "DataSafe Backup"
    : existingDestination.baseFolder;
  const normalizedDestination = {
    id: existingDestination.id || `dest-${Math.random().toString(36).slice(2, 10)}`,
    mode: "driveLetter",
    driveLetter: "",
    label: "",
    baseFolder: normalizedBaseFolder,
    folderMode: "managed",
    selectedPath: "",
    ...existingDestination,
    folderMode: "managed",
    baseFolder: normalizedBaseFolder
  };
  const retentionSource = config.retention || {};
  const legacyCount = Number(config.retentionCount || 0);
  const normalizedRetention = {
    days: Math.max(Number(retentionSource.days ?? legacyCount ?? 3) || 0, 0),
    months: Math.max(Number(retentionSource.months ?? 0) || 0, 0),
    years: Math.max(Number(retentionSource.years ?? 0) || 0, 0)
  };

  if ((normalizedRetention.days + normalizedRetention.months + normalizedRetention.years) <= 0) {
    normalizedRetention.days = 1;
  }

  const normalizedSupport = {
    name: String(config.support?.name || config.businessName || "One Bite Technology").trim(),
    phone: String(config.support?.phone || "").trim(),
    email: String(config.support?.email || "info@onebitetechnology.ca").trim(),
    contactUrl: String(config.support?.contactUrl || "").trim()
  };

  const normalizedAppearance = {
    headerLogoDataUrl: String(config.appearance?.headerLogoDataUrl || "").trim()
  };

  const normalizedLicensing = {
    enabled: false,
    planName: String(config.licensing?.planName || "Annual License").trim(),
    serviceUrl: String(config.licensing?.serviceUrl || "").trim(),
    customerReference: String(config.licensing?.customerReference || "").trim(),
    renewalWarningDays: Math.max(Number(config.licensing?.renewalWarningDays ?? 30) || 30, 1),
    graceDays: Math.max(Number(config.licensing?.graceDays ?? 14) || 14, 1)
  };

  return {
    ...config,
    businessName: config.businessName || "One Bite Technology",
    destination: normalizedDestination,
    knownDestinations: Array.isArray(config.knownDestinations)
      ? config.knownDestinations.map((entry) => ({
          id: entry.id || `dest-${Math.random().toString(36).slice(2, 10)}`,
          mode: "driveLetter",
          driveLetter: "",
          label: "",
          baseFolder: normalizedBaseFolder,
          folderMode: "managed",
          selectedPath: "",
          lastSeenAt: null,
          lastSnapshotAt: null,
          lastSnapshotName: null,
          ...entry,
          folderMode: "managed"
        }))
      : (normalizedDestination.driveLetter ? [normalizedDestination] : []),
    cloudCheck: {
      enabled: true,
      ...(config.cloudCheck || {})
    },
    schedule: {
      enabled: true,
      frequency: "weekly",
      time: "18:30",
      ...(config.schedule || {}),
      dayOfWeek: normalizeDayOfWeek(config.schedule?.dayOfWeek)
    },
    reminders: {
      enabled: true,
      staleDays: 7,
      ...(config.reminders || {})
    },
    retention: normalizedRetention,
    support: normalizedSupport,
    appearance: normalizedAppearance,
    licensing: normalizedLicensing,
    preferences: {
      timeFormat: "12h",
      ...(config.preferences || {})
    },
    updates: {
      channel: "beta",
      ...(config.updates || {})
    },
    terms: {
      version: "2026-03-16",
      acceptedAt: null,
      acceptedVersion: null,
      ...(config.terms || {})
    }
  };
}

function normalizeStatus(status) {
  const shouldResetPreviewStatus =
    (typeof status.lastBackupMessage === "string" &&
      status.lastBackupMessage.startsWith("Preview mode:")) ||
    status.destinationStatus === "Preview Mode" ||
    (typeof status.cloud?.summary === "string" && status.cloud.summary.startsWith("Preview mode:")) ||
    (typeof status.automation?.message === "string" && status.automation.message.startsWith("Preview mode:"));

  return {
    ...(shouldResetPreviewStatus
      ? {
          lastBackupAt: null,
          lastBackupResult: null,
          lastBackupMessage: "No backups have been run yet.",
          destinationStatus: "Unknown",
          recentSnapshots: []
        }
      : status),
    recentSnapshots: shouldResetPreviewStatus ? [] : status.recentSnapshots || [],
    integrity: {
      checkedAt: null,
      level: "info",
      summary: "Backup integrity has not been verified yet.",
      snapshotName: null,
      filesChecked: 0,
      ...(shouldResetPreviewStatus ? {} : status.integrity || {})
    },
    cloud: {
      checkedAt: null,
      summary: "Cloud check has not been run yet.",
      level: "info",
      recommendations: [],
      ...(shouldResetPreviewStatus ? {} : status.cloud || {})
    },
    automation: {
      installedAt: null,
      message: "Windows automation has not been installed yet.",
      ...(shouldResetPreviewStatus ? {} : status.automation || {})
    },
    licensing: {
      enabled: false,
      state: "disabled",
      message: "Licensing is disabled while backup testing continues.",
      renewalDate: null,
      lastCheckedAt: null,
      ...(shouldResetPreviewStatus ? {} : status.licensing || {})
    }
  };
}

function normalizeDayOfWeek(value) {
  return DAY_NAMES.includes(value) ? value : "Monday";
}

let displayedDates, refreshDialogDate;
function requestStatusDates() {
  if (!window.onebiteDesktop?.displayOffsets) return;
  const {displayEpoch, validOffset, requestDisplayOffsets} = window.DataSafeBackupView;
  const {status, health, catalog, config, lastAttempt} = state;
  const times = new Set();
  const include = (value, offset) => {
    const ms = displayEpoch(value);
    if (Number.isFinite(ms) && !validOffset(offset)) times.add(ms);
  };
  const cloud = status.cloud;
  include(cloud?.outcome === "failed" ? cloud.previous?.checkedAt : cloud?.checkedAt);
  include(config?.terms?.acceptedAt);
  if (!health && !isIncremental()) include(status.lastBackupAt);
  include(health?.lastSuccessAt, health?.verifiedOffset);
  include(health?.dueAt, health?.dueOffset);
  const incident = health?.overdueIncident;
  if (incident && incident.dueAt !== health.dueAt) include(incident.dueAt);
  if (incident && incident.lastVerifiedAt !== health.lastSuccessAt) include(incident.lastVerifiedAt);
  include(isIncremental() ? lastAttempt?.attemptedAt : status.lastBackupAttemptAt, health?.attemptOffset);
  for (const repo of catalog?.repositories || []) {
    if (!repo.ownedByCurrentComputer) continue;
    if (Number.isFinite(displayEpoch(repo.committedAt))) include(repo.committedAt);
    else include(repo.backupCreatedAt, repo.createdOffsetMinutes);
  }
  for (const drive of config?.knownDestinations || []) {
    const clean = status.rememberedBackups?.find(item => item.id === drive.id);
    include(clean ? clean.verifiedAt : drive.lastSnapshotAt);
  }
  // A response can supply offsets only for the current set of instants.
  // Re-project current evidence; never restore the requesting status object.
  const key = [...times].join(",");
  if (displayedDates?.key === key && displayedDates.expires > Date.now()) return;
  const request = displayedDates = {key, expires:Infinity};
  requestDisplayOffsets(window.onebiteDesktop, [...times], () => request === displayedDates).then(offsets => {
    if (request !== displayedDates) return;
    request.expires = Date.now() + 60000;
    const hadOffsets = Object.keys(state.displayOffsets || {}).length > 0;
    state.displayOffsets = offsets;
    if (!hadOffsets && !Object.keys(offsets).length) return;
    renderStatus();
    renderTermsReview();
    refreshDialogDate?.();
  });
}

function formatDate(value) {
  return window.DataSafeBackupView.formatDisplayTime(value, undefined, state.displayOffsets) || (value ? "Time unavailable" : "Never");
}

function formatSnapshotLabel(snapshotName) {
  const match = String(snapshotName || "").match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})$/);
  if (!match) {
    return String(snapshotName || "");
  }

  const [, year, month, day, hour, minute, second] = match;
  // Legacy filenames already contain wall-clock fields, not UTC instants.
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  if (Number.isNaN(parsed.getTime())) {
    return String(snapshotName || "");
  }

  return new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  }).format(parsed);
}

function formatTimeOfDay(timeValue, timeFormat = state.config?.preferences?.timeFormat || "12h") {
  const match = String(timeValue || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    return String(timeValue || "");
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return String(timeValue || "");
  }

  if (timeFormat === "24h") {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
  }

  const suffix = hours >= 12 ? "PM" : "AM";
  const hour12 = hours % 12 || 12;
  return `${hour12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.round(Number(ms || 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }

  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }

  return `${seconds}s`;
}

function buildBackupTiming(progress = null) {
  if (!state.backupTiming?.startedAt) {
    return null;
  }

  const elapsedMs = Math.max(0, Date.now() - state.backupTiming.startedAt);
  const percent = Math.max(0, Math.min(100, Number(progress?.percent ?? state.backupProgress?.percent ?? 0)));
  const phase = progress?.phase || state.backupProgress?.phase || "starting";
  let etaText = "Estimated remaining: Calculating...";

  if (phase === "complete" || percent >= 100) {
    etaText = "Estimated remaining: Finishing up...";
  } else if (elapsedMs >= 10000 && percent >= 10) {
    const estimatedTotalMs = elapsedMs / (percent / 100);
    const remainingMs = Math.max(0, estimatedTotalMs - elapsedMs);
    etaText = `Estimated remaining: About ${formatDuration(remainingMs)}`;
  }

  return {
    elapsedText: `Elapsed: ${formatDuration(elapsedMs)}`,
    etaText
  };
}

function getBackupProgressView(progress = state.backupProgress) {
  if (!progress && !state.activeOperation) {
    return null;
  }

  if (isIncremental()) {
    const projected = window.DataSafeBackupView.projectBackupProgress({ operation: state.activeOperation || { startedAt: state.backupTiming?.startedAt, backupFormatVersion: 2 }, progress });
    if (state.activeOperation && !window.DataSafeBackupView.driveConnected(state.catalog)) {
      projected.label = "Checking the backup drive…";
      projected.etaSeconds = null;
      projected.etaText = "Waiting for the drive…";
    }
    return { ...projected, detail: projected.label, timing: { elapsedText: `Elapsed: ${formatDuration(projected.elapsedSeconds * 1000)}`, etaText: projected.etaText } };
  }

  const detail = progress?.jobName
    ? `${progress.detail || "Copying files"} ${progress.jobName}`
    : (progress?.detail || "Processing backup files...");

  return {
    percent: progress?.percent || 0,
    detail,
    indeterminate: progress?.phase === "starting",
    timing: buildBackupTiming(progress)
  };
}

function stopBackupProgressTimer() {
  if (backupProgressTimer) {
    clearInterval(backupProgressTimer);
    backupProgressTimer = null;
  }
}

function refreshBackupProgress() {
  const progressView = getBackupProgressView();
  if (!progressView) {
    return;
  }

  if (isIncremental() && state.activeOperation && window.DataSafeBackupView.driveConnected(state.catalog)) {
    el.protectionMessage.textContent = `${progressView.detail} · ${progressView.timing.elapsedText} · ${progressView.etaText}`;
  }
  if (el.resultModal.hidden || el.resultModalTitle.textContent !== "Backup In Progress") return;
  renderResultProgress(progressView);
  el.resultModalMessage.textContent = isIncremental() ? "" : progressView.detail;
}

function ensureBackupProgressTimer() {
  if (backupProgressTimer || !state.backupTiming?.startedAt) {
    return;
  }

  backupProgressTimer = setInterval(() => {
    refreshBackupProgress();
  }, 1000);
}

function formatBytes(bytes) {
  const size = Number(bytes || 0);
  if (!Number.isFinite(size) || size <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = size;
  let index = 0;

  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }

  const rounded = value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1);
  return `${rounded} ${units[index]}`;
}

function sanitizeBackupSegment(value, fallback = "Item") {
  return String(value || fallback)
    .replace(/\.[^./\\]+$/, "")
    .replace(/[^a-zA-Z0-9 _-]/g, "-")
    .replace(/\s+/g, " ")
    .trim() || fallback;
}

function backupDestinationSegments(job) {
  if (Array.isArray(job.relativeDestination) && job.relativeDestination.length) {
    const segments = job.relativeDestination
      .map((segment) => sanitizeBackupSegment(segment, "Item"))
      .filter(Boolean);
    if (segments.length) {
      return segments;
    }
  }

  if (job.backupDestinationKey) {
    return [sanitizeBackupSegment(job.backupDestinationKey, "Item")];
  }

  return [sanitizeBackupSegment(job.name || job.id, "Item")];
}

function backupDestinationKey(job) {
  return backupDestinationSegments(job).join("\\").toLowerCase();
}

function normalizePathKey(value) {
  return String(value || "").trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function validateBackupPlan(config, { requireDestination = false } = {}) {
  const issues = [];
  const enabledJobs = (config.jobs || []).filter((job) => job.enabled);
  const destinations = new Map();
  const paths = new Map();

  if (requireDestination && !config.destination?.driveLetter) {
    issues.push("Choose a backup location before running a backup.");
  }

  if (!enabledJobs.length) {
    issues.push("Turn on at least one backup item before running a backup.");
  }

  enabledJobs.forEach((job) => {
    const name = job.name || "Unnamed backup item";
    const rawPath = String(job.path || "").trim();

    if (!rawPath) {
      issues.push(`${name} needs a Windows path before it can be backed up.`);
      return;
    }

    const pathKey = normalizePathKey(rawPath);
    if (paths.has(pathKey)) {
      issues.push(`${name} points to the same source as ${paths.get(pathKey)}. Remove the duplicate or choose a different path.`);
    } else {
      paths.set(pathKey, name);
    }

    const destinationKey = backupDestinationKey(job);
    if (destinations.has(destinationKey)) {
      issues.push(`${name} would write to the same backup folder as ${destinations.get(destinationKey)}. Rename one item or remove the duplicate before saving.`);
    } else {
      destinations.set(destinationKey, name);
    }
  });

  return issues;
}

function showBackupPlanIssues(issues) {
  const missingDestination = issues.some((issue) => /choose a backup location/i.test(issue));
  const onlyMissingDestination = missingDestination && issues.length === 1;

  showResultModal({
    title: onlyMissingDestination ? "Choose Backup Location" : "Backup Setup Needs Attention",
    message: onlyMissingDestination
      ? "Choose where DataSafe should save this PC's backups before running the first backup."
      : "A few setup details need attention before DataSafe can run this backup safely.",
    list: issues,
    closeLabel: onlyMissingDestination ? "Choose Backup Location" : "Review Backup Items"
  });
}

function retentionSummary(retention = state.config?.retention || { days: 1, months: 0, years: 0 }) {
  const parts = [];

  if (retention.days > 0) {
    parts.push(`${retention.days} ${retention.days === 1 ? "day" : "days"}`);
  }

  if (retention.months > 0) {
    parts.push(`${retention.months} ${retention.months === 1 ? "month" : "months"}`);
  }

  if (retention.years > 0) {
    parts.push(`${retention.years} ${retention.years === 1 ? "year" : "years"}`);
  }

  return parts.length ? parts.join(" / ") : "1 day";
}

function protectionSummary(status) {
  const staleDays = state.config?.reminders?.staleDays || 7;
  const backupMessage = summarizeActionMessage(status.lastBackupMessage || "The latest backup needs review.");

  if (status.destinationStatus === "Destination Not Recognized") {
    return {
      tone: "warning",
      title: "Check Backup Drive",
      message: "The selected drive does not look like the backup drive that was used before."
    };
  }

  if (status.destinationStatus === "Drive Not Connected") {
    return {
      tone: "warning",
      title: "Backup Drive Missing",
      message: "Reconnect the selected backup drive, then run the backup again."
    };
  }

  if (status.integrity?.level === "error") {
    return {
      tone: "error",
      title: "Backup Verification Failed",
      message: summarizeActionMessage(status.integrity.summary || "A saved snapshot failed its checksum verification.")
    };
  }

  if (status.integrity?.level === "warning") {
    return {
      tone: "warning",
      title: "Backup Verification Needs Attention",
      message: summarizeActionMessage(status.integrity.summary || "The latest backup integrity check needs review.")
    };
  }

  if (!status.lastBackupAt) {
    return {
      tone: "warning",
      title: "Backup Needed",
      message: "Choose a backup location, then run the first backup."
    };
  }

  if (status.lastBackupResult === "warning") {
    return {
      tone: "warning",
      title: "Completed With Warnings",
      message: backupMessage
    };
  }

  if (status.lastBackupResult && status.lastBackupResult !== "success") {
    return {
      tone: "error",
      title: "Issue Detected",
      message: backupMessage
    };
  }

  const ageInDays = (Date.now() - new Date(status.lastBackupAt).getTime()) / (1000 * 60 * 60 * 24);
  if (ageInDays > staleDays) {
    return {
      tone: "warning",
      title: "Backup Overdue",
      message: `Last backup is older than ${staleDays} day${staleDays === 1 ? "" : "s"}.`
    };
  }

  return {
    tone: "good",
    title: "Up To Date",
    message: backupMessage || "The latest backup looks healthy."
  };
}

function renderMeta() {
  const version = state.meta?.version || "Unknown";
  const updateInfo = state.meta?.updateStatus || {};
  const updateMessage = updateInfo.message || "Update checks are not ready yet.";
  const latestVersion = updateInfo.availableVersion || "Not checked yet";
  const showProgress = Boolean(updateInfo.downloading);
  const progressValue = updateInfo.downloaded
    ? 100
    : Math.max(0, Math.min(100, Number(updateInfo.downloadProgress || 0)));
  const updateSupported = Boolean(window.onebiteDesktop && updateInfo.supported);

  el.buildVersion.textContent = `Version ${version}`;
  el.appVersion.textContent = version;
  el.settingsVersionCopy.textContent = version;
  el.updateLatestVersion.textContent = latestVersion;
  el.updateStatus.textContent = updateMessage;
  if (el.receiveBetaUpdates) {
    const selectedChannel = state.updateChannelDraft || updateInfo.channel || state.config?.updates?.channel || "beta";
    el.receiveBetaUpdates.checked = selectedChannel === "beta";
  }
  el.updateStatus.classList.toggle("warning-copy", Boolean(updateInfo.updateAvailable && !updateInfo.downloaded) && !/failed/i.test(updateMessage));
  el.updateStatus.classList.toggle("error-copy", /failed/i.test(updateMessage));

  el.updateProgressShell.hidden = !showProgress;
  el.updateProgressBar.style.width = `${progressValue}%`;
  el.updateProgressLabel.textContent = `${progressValue}%`;

  el.checkUpdates.disabled = state.actionInFlight || !updateSupported || Boolean(updateInfo.downloading);
  el.downloadUpdate.disabled = state.actionInFlight || !updateSupported || !updateInfo.updateAvailable || Boolean(updateInfo.downloading) || Boolean(updateInfo.downloaded);
  el.installUpdate.disabled = state.actionInFlight || !updateSupported || !updateInfo.downloaded;
}

function summarizeActionMessage(message) {
  const raw = String(message || "").replace(/\r/g, "").trim();
  if (!raw) {
    return "The action finished, but no details were returned.";
  }

  if (/No destination drive could be resolved/i.test(raw)) {
    return "Choose a backup drive in Settings before running the first backup.";
  }

  if (/Destination drive is not available/i.test(raw)) {
    return "The selected backup drive is not connected. Reconnect it and try again.";
  }

  if (/DataSafe backup is already running/i.test(raw)) {
    return "DataSafe is already backing up this PC. Leave it open and wait for the backup to finish. If nothing appears to be happening after a few minutes, close and reopen DataSafe, then contact One Bite Technology if the warning comes back.";
  }

  if (/backup files were copied.*could not update its backup status/i.test(raw) || /WriteAllText/i.test(raw)) {
    return "DataSafe copied the backup files, but it could not update its status screen. Close DataSafe completely, reopen it, and run the backup again. If this keeps happening, contact One Bite Technology.";
  }

  if (/Scheduled backup task installed/i.test(raw) && /Windows would not allow DataSafe to update/i.test(raw)) {
    return "Scheduled backups are set up, but Windows blocked one helper task used for reminders or missed-backup catch-up. Manual backups and the saved backup schedule can still be used. If this message comes back, contact One Bite Technology.";
  }

  if (/Register-ScheduledTask|Windows would not allow DataSafe to update|Access is denied|PermissionDenied/i.test(raw)) {
    return "Windows would not allow DataSafe to update one of its automatic task settings. Manual backups still work. Try closing and reopening DataSafe, then install Windows Tasks again. If the message comes back, contact One Bite Technology.";
  }

  if (/does not look like the backup drive that was used before/i.test(raw) || /previous DataSafe Backup folder was not found/i.test(raw) || /appears to belong to a different install/i.test(raw)) {
    return "The selected drive does not look like the backup drive used before. Confirm the correct backup drive is connected before creating a new backup set.";
  }

  if (/Backup source missing:/i.test(raw)) {
    const match = raw.match(/Backup source missing:\s*(.+)/i);
    return match ? `One of the backup items could not be found: ${match[1].trim()}` : "One of the backup items could not be found.";
  }

  if (/ERROR 112|not enough space on the disk/i.test(raw)) {
    return "The backup drive ran out of space while copying files. Free up space or use a larger drive, then run the backup again.";
  }

  if ((/ERROR 32|used by another process|cannot access the file/i.test(raw)) && /Google\\Chrome\\User Data/i.test(raw)) {
    return "Chrome was open while its profile data was being backed up. Close Chrome completely, wait a moment, and run the backup again.";
  }

  if ((/ERROR 32|used by another process|cannot access the file/i.test(raw)) && /Microsoft\\Edge\\User Data/i.test(raw)) {
    return "Edge was open while its profile data was being backed up. Close Edge completely, wait a moment, and run the backup again.";
  }

  if ((/ERROR 32|used by another process|cannot access the file/i.test(raw)) && /BraveSoftware\\Brave-Browser\\User Data/i.test(raw)) {
    return "Brave was open while its profile data was being backed up. Close Brave completely, wait a moment, and run the backup again.";
  }

  if ((/ERROR 2|The system cannot find the file specified/i.test(raw)) && /Google\\Chrome\\User Data/i.test(raw)) {
    return "Chrome changed some profile files while the backup was running. Close Chrome fully, wait a moment, and run the backup again.";
  }

  if ((/ERROR 2|The system cannot find the file specified/i.test(raw)) && /Microsoft\\Edge\\User Data/i.test(raw)) {
    return "Edge changed some profile files while the backup was running. Close Edge fully, wait a moment, and run the backup again.";
  }

  if ((/ERROR 2|The system cannot find the file specified/i.test(raw)) && /BraveSoftware\\Brave-Browser\\User Data/i.test(raw)) {
    return "Brave changed some profile files while the backup was running. Close Brave fully, wait a moment, and run the backup again.";
  }

  if (/Some files in .* could not be copied/i.test(raw)) {
    const firstSentence = raw.match(/Some files in .*? could not be copied\.[^\n]*/i);
    return firstSentence ? firstSentence[0].trim() : "Some files could not be copied. Close open files or sync apps, then try the backup again.";
  }

  if (/Robocopy failed for /i.test(raw)) {
    return "Some files could not be copied. Close open files or cloud-sync apps, then try the backup again.";
  }

  const primaryLine = raw
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !/^(at |CategoryInfo:|FullyQualifiedErrorId:|\+|~)/.test(line));

  return primaryLine || raw;
}

function backupErrorSummary(diagnostic, setup = false) {
  if (setup && diagnostic.includes("Automation pause is incomplete")) {
    return diagnostic.includes("ownership is not verified")
      ? "DataSafe couldn’t verify its scheduled tasks. Setup stopped. Contact One Bite Technology for help."
      : "DataSafe couldn’t turn off all automatic tasks. Wait for any backup to finish, then try again.";
  }
  if (setup && diagnostic.includes("automation remains paused")) {
    return "Automatic backups are off. Reopen DataSafe to check whether setup finished.";
  }
  const text = diagnostic.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
  if (text && text.length <= 160 && !/Error:|Exception|\n|\bIPC\b/i.test(text)) return text;
  return setup ? "DataSafe couldn’t confirm setup. Check the backup drive and try again."
    : "DataSafe couldn’t confirm this backup. Try again. If it happens again, contact One Bite Technology.";
}

function showResultModal({ title, message, diagnostic = "", list = [], secondaryAction = null, hideClose = false, closeLabel = "Close", progress = null }) {
  refreshDialogDate = null;
  el.resultDetails.open = false;
  el.resultDetails.hidden = !diagnostic || diagnostic === message;
  el.resultDiagnostic.textContent = el.resultDetails.hidden ? "" : diagnostic;
  el.resultModalTitle.textContent = title;
  el.resultModalMessage.textContent = message;
  renderResultProgress(progress);
  el.resultModalList.innerHTML = "";

  if (!list.length) {
    el.resultModalList.hidden = true;
  } else {
    el.resultModalList.hidden = false;
    list.forEach((entry) => {
      const item = document.createElement("li");
      item.textContent = entry;
      el.resultModalList.appendChild(item);
    });
  }

  el.resultModalSecondary.className = secondaryAction?.primary ? "primary" : "secondary";
  el.resultModalClose.className = secondaryAction?.primary ? "secondary" : "primary";
  if (secondaryAction) {
    el.resultModalSecondary.hidden = false;
    el.resultModalSecondary.textContent = secondaryAction.label;
    el.resultModalSecondary.onclick = () => {
      secondaryAction.onClick().catch((error) => {
        el.resultModalMessage.textContent = error.message;
      });
    };
  } else {
    el.resultModalSecondary.hidden = true;
    el.resultModalSecondary.onclick = null;
  }

  el.resultModalClose.hidden = hideClose;
  el.resultModalClose.textContent = closeLabel;
  el.resultModal.hidden = false;
}

function closeResultModal() {
  refreshDialogDate = null;
  el.resultModal.hidden = true;
  renderResultProgress(null);
  setTimeout(() => {
    maybeShowDriveInsightPrompt();
    maybeShowInitialAutomationPrompt();
    if (state.pendingUpdateVersion) {
      maybeShowAutoUpdatePrompt();
    }
  }, 0);
}

function findKnownDestination(destinationId) {
  if (!destinationId) {
    return null;
  }

  return (state.config?.knownDestinations || []).find((entry) => entry.id === destinationId) || null;
}

async function switchPrimaryDestination(destinationId) {
  const destination = findKnownDestination(destinationId);
  if (!destination) {
    throw new Error("That backup drive could not be found in the remembered destinations.");
  }

  state.config = normalizeConfig({
    ...state.config,
    destination: { ...destination }
  });
  clearBackupSelection();
  renderConfig();
  renderStatus();
  await saveConfig(false, { suppressDriveInsightPrompt: true });
}

function driveInsightModalConfig(insight) {
  if (!insight) {
    return null;
  }

  if (insight.type === "alternate-stale-connected") {
    return {
      title: "Older Backup Drive Connected",
      message: insight.message,
      list: [
        "Your current drive already has the newest snapshots.",
        "Switching will make the older drive your active backup location so you can update it."
      ],
      secondaryAction: {
        label: "Switch To Older Drive",
        onClick: async () => {
          closeResultModal();
          await switchPrimaryDestination(insight.targetDestinationId);
          showResultModal({
            title: "Primary Backup Drive Updated",
            message: "The older backup drive is now selected. Run a new backup to bring it up to date."
          });
        }
      },
      closeLabel: "Keep Current Drive"
    };
  }

  if (insight.type === "newer-drive-available") {
    return {
      title: "Newer Backup Drive Available",
      message: insight.message,
      list: [
        "The connected drive has newer snapshots than the currently selected backup drive.",
        "Switching will make that newer drive your active backup location."
      ],
      secondaryAction: {
        label: "Use Newer Drive",
        onClick: async () => {
          closeResultModal();
          await switchPrimaryDestination(insight.targetDestinationId);
          showResultModal({
            title: "Primary Backup Drive Updated",
            message: "The newer backup drive is now selected as the primary destination."
          });
        }
      },
      closeLabel: "Keep Current Drive"
    };
  }

  return {
    title: "Multiple Backup Drives Detected",
    message: insight.message,
    list: [
      "DataSafe can remember more than one backup drive for the same PC.",
      "Use the newest one as your primary drive unless you intentionally want to update an older backup drive."
    ],
    secondaryAction: insight.targetDestinationId
      ? {
          label: "Use Newest Drive",
          onClick: async () => {
            closeResultModal();
            await switchPrimaryDestination(insight.targetDestinationId);
            showResultModal({
              title: "Primary Backup Drive Updated",
              message: "The newest connected backup drive is now selected as the primary destination."
            });
          }
        }
      : null,
    closeLabel: "Keep Current Drive"
  };
}

function maybeShowDriveInsightPrompt(force = false) {
  const insight = state.driveInsights;
  if (!insight?.signature) {
    return;
  }

  if (!force && state.notifiedDriveInsightSignature === insight.signature) {
    return;
  }

  if (!el.termsGate.hidden) {
    return;
  }

  if (!force && !el.resultModal.hidden) {
    return;
  }

  const modalConfig = driveInsightModalConfig(insight);
  if (!modalConfig) {
    return;
  }

  state.notifiedDriveInsightSignature = insight.signature;
  showResultModal(modalConfig);
}

function confirmRemoveJob(job) {
  showResultModal({
    title: "Remove Backup Item?",
    message: `Remove ${job.name || "this backup item"} from the backup list? This does not delete any files from the backup drive, but it will stop future backups for this item.`,
    secondaryAction: {
      label: "Remove",
      onClick: async () => {
        state.config.jobs = state.config.jobs.filter((candidate) => candidate.id !== job.id);
        renderJobs();
        closeResultModal();
        try {
          await refreshStorageAnalysis();
        } catch (_error) {
          state.storage = null;
          renderStorageAnalysis();
        }
      }
    },
    closeLabel: "Cancel"
  });
}

function renderResultProgress(progress = null) {
  if (!progress) {
    el.resultProgressShell.hidden = true;
    el.resultProgressBar.classList.remove("indeterminate");
    el.resultProgressBar.style.width = "0%";
    el.resultProgressLabel.textContent = "0%";
    el.resultProgressDetail.textContent = "";
    el.resultProgressElapsed.textContent = "Elapsed: 0s";
    el.resultProgressEta.textContent = "Estimated remaining: Calculating...";
    return;
  }

  const percent = Math.max(0, Math.min(100, Number(progress.percent || 0)));
  const indeterminate = Boolean(progress.indeterminate);
  el.resultProgressShell.hidden = false;
  el.resultProgressBar.classList.toggle("indeterminate", indeterminate);
  el.resultProgressBar.style.width = indeterminate ? "45%" : `${percent}%`;
  el.resultProgressLabel.textContent = indeterminate ? "Working..." : `${percent}%`;
  el.resultProgressDetail.textContent = progress.detail || "Processing backup files...";
  el.resultProgressElapsed.textContent = progress.timing?.elapsedText || "Elapsed: Calculating...";
  el.resultProgressEta.textContent = progress.timing?.etaText || "Estimated remaining: Calculating...";
}

function renderBrowserModal() {
  el.browserModalList.innerHTML = "";

  if (!state.detectedBrowsers.length) {
    el.browserModalMessage.textContent = "No supported browsers were found on this PC.";
    el.browserModalApply.disabled = true;
    return;
  }

  el.browserModalMessage.textContent = "Check the browsers you want to include in backups.";
  el.browserModalApply.disabled = false;

  state.detectedBrowsers.forEach((browser) => {
    const row = document.createElement("label");
    row.className = "browser-option";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = true;
    input.value = browser.id;

    const copy = document.createElement("div");
    copy.className = "browser-option-copy";

    const title = document.createElement("div");
    title.className = "browser-option-title";
    title.textContent = browser.name;

    const detail = document.createElement("div");
    detail.className = "browser-option-detail";
    detail.textContent = `${browser.detail} | ${browser.path}`;

    copy.append(title, detail);
    row.append(input, copy);
    el.browserModalList.appendChild(row);
  });
}

function renderUserFolderModal() {
  el.userFolderModalList.innerHTML = "";

  if (!state.detectedUserFolders.length) {
    el.userFolderModalMessage.textContent = "No common user folders were found on this PC.";
    el.userFolderModalApply.disabled = true;
    return;
  }

  el.userFolderModalMessage.textContent = "Check the user folders you want to include in backups.";
  el.userFolderModalApply.disabled = false;

  const groupedFolders = state.detectedUserFolders.reduce((groups, folder) => {
    const key = folder.userName || "Current User";
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(folder);
    return groups;
  }, new Map());

  groupedFolders.forEach((folders, userName) => {
    const group = document.createElement("section");
    group.className = "folder-group";

    const heading = document.createElement("div");
    heading.className = "folder-group-title";
    heading.textContent = userName;
    group.appendChild(heading);

    folders.forEach((folder) => {
      const row = document.createElement("label");
      row.className = "browser-option";

      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = true;
      input.value = folder.id;

      const copy = document.createElement("div");
      copy.className = "browser-option-copy";

      const title = document.createElement("div");
      title.className = "browser-option-title";
      title.textContent = folder.name;

      const detail = document.createElement("div");
      detail.className = "browser-option-detail";
      detail.textContent = `${folder.detail} | ${folder.path}`;

      copy.append(title, detail);
      row.append(input, copy);
      group.appendChild(row);
    });

    el.userFolderModalList.appendChild(group);
  });
}

function openBrowserModal() {
  renderBrowserModal();
  el.browserModal.hidden = false;
}

function closeBrowserModal() {
  el.browserModal.hidden = true;
}

function renderEmailModal() {
  el.emailModalList.innerHTML = "";

  if (!state.detectedEmailData.length) {
    el.emailModalMessage.textContent = "No supported email data was found on this PC.";
    el.emailModalApply.disabled = true;
    return;
  }

  el.emailModalMessage.textContent = "Check the email data you want to include in backups.";
  el.emailModalApply.disabled = false;

  const groupedItems = state.detectedEmailData.reduce((groups, item) => {
    const key = item.userName || "Current User";
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(item);
    return groups;
  }, new Map());

  groupedItems.forEach((items, userName) => {
    const group = document.createElement("section");
    group.className = "folder-group";

    const heading = document.createElement("div");
    heading.className = "folder-group-title";
    heading.textContent = userName;
    group.appendChild(heading);

    items.forEach((itemData) => {
      const row = document.createElement("label");
      row.className = "browser-option";

      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = true;
      input.value = itemData.id;

      const copy = document.createElement("div");
      copy.className = "browser-option-copy";

      const title = document.createElement("div");
      title.className = "browser-option-title";
      title.textContent = itemData.name;

      const detail = document.createElement("div");
      detail.className = "browser-option-detail";
      detail.textContent = `${itemData.detail} | ${itemData.path}`;

      copy.append(title, detail);
      row.append(input, copy);
      group.appendChild(row);
    });

    el.emailModalList.appendChild(group);
  });
}

function openEmailModal() {
  renderEmailModal();
  el.emailModal.hidden = false;
}

function closeEmailModal() {
  el.emailModal.hidden = true;
}

function openUserFolderModal() {
  renderUserFolderModal();
  el.userFolderModal.hidden = false;
}

function closeUserFolderModal() {
  el.userFolderModal.hidden = true;
}

function renderAddItemModal() {
  const pending = state.pendingAddItem;
  if (!pending) {
    el.addItemSelectionName.textContent = "Nothing selected yet";
    el.addItemSelectionPath.textContent = "Choose a file or folder to continue.";
    el.addItemModalApply.disabled = true;
    return;
  }

  el.addItemSelectionName.textContent = pending.name || "Selected Item";
  el.addItemSelectionPath.textContent = pending.path || "";
  el.addItemModalApply.disabled = !pending.path;
}

function openAddItemModal() {
  state.pendingAddItem = null;
  renderAddItemModal();
  el.addItemModal.hidden = false;
}

function closeAddItemModal() {
  el.addItemModal.hidden = true;
}

async function chooseItemForAdd(type) {
  if (!window.onebiteDesktop) {
    return;
  }

  const selected = await window.onebiteDesktop.pickPath(type);
  if (!selected) {
    return;
  }

  const selectedPath = typeof selected === "string" ? selected : selected.path || "";
  const selectedType = typeof selected === "string" ? type : (selected.type || type);
  const normalizedName = selectedPath
    ? selectedPath.split(/[\\/]/).filter(Boolean).pop()
    : "New Backup Item";

  state.pendingAddItem = {
    name: normalizedName || "New Backup Item",
    path: selectedPath,
    type: selectedType === "file" ? "file" : "folder",
    enabled: true
  };

  renderAddItemModal();
}

function addSelectedItemFromModal() {
  if (!state.pendingAddItem?.path) {
    return;
  }

  const jobId = `job-${Date.now()}`;
  const safeName = sanitizeBackupSegment(state.pendingAddItem.name || "New Backup Item", "New Backup Item");

  state.config.jobs.push({
    id: jobId,
    name: state.pendingAddItem.name || "New Backup Item",
    path: state.pendingAddItem.path,
    type: state.pendingAddItem.type || "folder",
    relativeDestination: ["Manual Items", `${safeName}-${jobId}`],
    enabled: true
  });

  renderJobs();
  refreshStorageAnalysis().catch(() => {
    state.storage = null;
    renderStorageAnalysis();
  });
  closeAddItemModal();
}

function addDetectedBrowserJobs() {
  const selectedIds = Array.from(el.browserModalList.querySelectorAll("input[type='checkbox']:checked"))
    .map((input) => input.value);

  if (!selectedIds.length) {
    closeBrowserModal();
    return;
  }

  const existingPaths = new Set(state.config.jobs.map((job) => String(job.path || "").toLowerCase()));
  const toAdd = state.detectedBrowsers.filter((browser) => selectedIds.includes(browser.id));

  toAdd.forEach((browser) => {
    if (existingPaths.has(browser.path.toLowerCase())) {
      return;
    }

    state.config.jobs.push({
      id: `job-${Date.now()}-${browser.id}`,
      name: `${browser.name} User Data`,
      path: browser.path,
      type: "folder",
      sourceKind: "browser",
      restoreSupport: browser.restoreSupport || "good",
      processNames: browser.processNames || [],
      enabled: true
    });
  });

  renderJobs();
  refreshStorageAnalysis().catch(() => {
    state.storage = null;
    renderStorageAnalysis();
  });
  closeBrowserModal();
}

function addDetectedUserFolderJobs() {
  const selectedIds = Array.from(el.userFolderModalList.querySelectorAll("input[type='checkbox']:checked"))
    .map((input) => input.value);

  if (!selectedIds.length) {
    closeUserFolderModal();
    return;
  }

  const existingPaths = new Set(state.config.jobs.map((job) => String(job.path || "").toLowerCase()));
  const toAdd = state.detectedUserFolders.filter((folder) => selectedIds.includes(folder.id));
  const knownFolderByName = {
    Desktop: "Desktop",
    Documents: "MyDocuments",
    Pictures: "MyPictures"
  };

  toAdd.forEach((folder) => {
    if (existingPaths.has(folder.path.toLowerCase())) {
      return;
    }

    const knownFolder = folder.isCurrentUser ? knownFolderByName[folder.name] : undefined;
    state.config.jobs.push({
      id: `job-${Date.now()}-${folder.id}`,
      name: folder.userName ? `${folder.userName} ${folder.name}` : folder.name,
      path: folder.path,
      type: "folder",
      sourceKind: "user-folder",
      userName: folder.userName || "",
      windowsKnownFolder: knownFolder || undefined,
      includePublicFolder: knownFolder ? folder.name : undefined,
      includePublicDesktop: knownFolder && folder.name === "Desktop",
      relativeDestination: ["Users", folder.userName || "Current User", folder.name],
      enabled: true
    });
  });

  renderJobs();
  refreshStorageAnalysis().catch(() => {
    state.storage = null;
    renderStorageAnalysis();
  });
  closeUserFolderModal();
}

async function detectBrowsers() {
  const payload = await request("/api/detect-browsers");
  state.detectedBrowsers = payload.browsers || [];
  openBrowserModal();
}

async function detectUserFolders() {
  const payload = await request("/api/detect-user-folders");
  state.detectedUserFolders = payload.folders || [];
  openUserFolderModal();
}

async function detectEmailData() {
  const payload = await request("/api/detect-email-data");
  state.detectedEmailData = payload.items || [];
  openEmailModal();
}

function addDetectedEmailJobs() {
  const selectedIds = Array.from(el.emailModalList.querySelectorAll("input[type='checkbox']:checked"))
    .map((input) => input.value);

  if (!selectedIds.length) {
    closeEmailModal();
    return;
  }

  const existingPaths = new Set(state.config.jobs.map((job) => String(job.path || "").toLowerCase()));
  const toAdd = state.detectedEmailData.filter((item) => selectedIds.includes(item.id));

  toAdd.forEach((item) => {
    if (existingPaths.has(item.path.toLowerCase())) {
      return;
    }

    state.config.jobs.push({
      id: `job-${Date.now()}-${item.id}`,
      name: item.name,
      path: item.path,
      type: item.type || "folder",
      sourceKind: "email",
      userName: item.userName || "",
      emailApp: item.emailApp || "",
      restoreSupport: item.restoreSupport || "partial",
      processNames: item.processNames || [],
      relativeDestination: item.relativeDestination || null,
      enabled: true
    });
  });

  renderJobs();
  refreshStorageAnalysis().catch(() => {
    state.storage = null;
    renderStorageAnalysis();
  });
  closeEmailModal();
}

function updateModalSecondaryAction() {
  const updateInfo = state.meta?.updateStatus || {};

  if (window.onebiteDesktop?.installUpdate && updateInfo.downloaded) {
    return {
      label: "Install Now",
      onClick: async () => {
        const result = await window.onebiteDesktop.installUpdate();
        state.meta = result.meta || state.meta;
        renderMeta();
        if (!result.ok) {
          throw new Error(result.message);
        }
        el.resultModalMessage.textContent = result.message;
        el.resultModalSecondary.hidden = true;
      }
    };
  }

  if (window.onebiteDesktop?.downloadUpdate && updateInfo.updateAvailable) {
    return {
      label: "Download Update",
      onClick: async () => {
        el.resultModalMessage.textContent = "Downloading update...";
        const result = await window.onebiteDesktop.downloadUpdate();
        state.meta = result.meta || state.meta;
        renderMeta();

        if (state.meta?.updateStatus?.downloaded) {
          showResultModal({
            title: "Update Ready",
            message: state.meta.updateStatus.message,
            secondaryAction: updateModalSecondaryAction()
          });
          return;
        }

        el.resultModalMessage.textContent = state.meta?.updateStatus?.message || "Update download finished.";
      }
    };
  }

  if (window.onebiteDesktop?.openReleasesPage && updateInfo.updateAvailable) {
    return {
      label: "Open Releases",
      onClick: async () => {
        const result = await window.onebiteDesktop.openReleasesPage();
        if (!result.ok) {
          throw new Error(result.message);
        }
        el.resultModalMessage.textContent = result.message;
      }
    };
  }

  return null;
}

function maybeShowAutoUpdatePrompt() {
  const updateInfo = state.meta?.updateStatus || {};
  const availableVersion = updateInfo.availableVersion || null;

  if (!availableVersion || !updateInfo.updateAvailable || updateInfo.downloaded) {
    if (!updateInfo.updateAvailable) {
      state.pendingUpdateVersion = null;
    }
    return;
  }

  if (state.notifiedUpdateVersion === availableVersion) {
    state.pendingUpdateVersion = null;
    return;
  }

  if (state.actionInFlight || !el.resultModal.hidden) {
    state.pendingUpdateVersion = availableVersion;
    return;
  }

  state.notifiedUpdateVersion = availableVersion;
  state.pendingUpdateVersion = null;
  showResultModal({
    title: "Update Available",
    message: `DataSafe ${availableVersion} is available to download.`,
    list: [
      `Current version: ${state.meta?.version || "Unknown"}`,
      "Download now to keep this PC on the newest DataSafe build.",
      "You can also install it later from Settings."
    ],
    secondaryAction: updateModalSecondaryAction(),
    closeLabel: "Later"
  });
}

function runBackgroundUpdateCheck() {
  if (!window.onebiteDesktop?.checkForUpdates || state.actionInFlight) {
    return;
  }

  window.onebiteDesktop.checkForUpdates().catch(() => {
    // Silent background check; Settings still exposes manual retry details.
  });
}

function startBackgroundUpdateChecks() {
  if (!window.onebiteDesktop?.checkForUpdates || updateCheckTimer) {
    return;
  }

  setTimeout(runBackgroundUpdateCheck, 4000);
  updateCheckTimer = setInterval(runBackgroundUpdateCheck, UPDATE_CHECK_INTERVAL_MS);
}

function setActionButtonsDisabled(disabled) {
  state.actionInFlight = disabled;
  updateSaveButton();
  el.runBackup.disabled = disabled;
  el.runCloudCheck.disabled = disabled;
  el.installAutomation.disabled = disabled;
  renderMeta();
  renderBetaControls();
}

function displayJobType(job) {
  if (job.sourceKind === "browser") {
    return "Browser Data";
  }

  if (job.sourceKind === "email") {
    return "Email Data";
  }

  if (job.type === "file") {
    return "File";
  }

  return "Folder";
}

function backupItemSourceSummary(job) {
  const path = String(job.path || "").trim();
  const name = String(job.name || "Backup item").trim();

  if (!path) {
    return "Choose a file or folder before this item can be backed up.";
  }

  if (job.sourceKind === "browser") {
    return `${name} will be included when the related browser is closed.`;
  }

  if (job.sourceKind === "email") {
    return `${name} will be included when the related email app is closed.`;
  }

  const normalizedPath = path.replace(/\//g, "\\");
  const knownFolders = [
    { pattern: /^%USERPROFILE%\\Documents$/i, label: "Your Documents folder" },
    { pattern: /^%USERPROFILE%\\Desktop$/i, label: "Your Desktop folder" },
    { pattern: /^%USERPROFILE%\\Pictures$/i, label: "Your Pictures folder" },
    { pattern: /^%USERPROFILE%\\Downloads$/i, label: "Your Downloads folder" }
  ];
  const knownFolder = knownFolders.find((entry) => entry.pattern.test(normalizedPath));
  if (knownFolder) {
    return knownFolder.label;
  }

  const lastSegment = normalizedPath.split("\\").filter(Boolean).pop();
  return lastSegment ? `Selected ${displayJobType(job).toLowerCase()}: ${lastSegment}` : "Location saved.";
}

function updateJobCardSummary(card, job) {
  const nameDisplay = card.querySelector("[data-field='name-display']");
  const kindSummary = card.querySelector("[data-field='kind-summary']");
  const typeSummary = card.querySelector("[data-field='type-summary']");
  const pathSummary = card.querySelector("[data-field='path-summary']");
  const enabled = Boolean(job.enabled);

  if (nameDisplay) {
    nameDisplay.textContent = job.name || "Backup item";
  }

  if (kindSummary) {
    if (job.sourceKind === "browser") {
      kindSummary.textContent = "Browser data";
    } else if (job.sourceKind === "email") {
      kindSummary.textContent = "Email data";
    } else {
      kindSummary.textContent = displayJobType(job);
    }
  }

  if (typeSummary) {
    typeSummary.textContent = enabled ? "Included" : "Paused";
    typeSummary.classList.toggle("is-paused", !enabled);
  }

  if (pathSummary) {
    pathSummary.textContent = backupItemSourceSummary(job);
  }
}

async function syncJobTypeFromPath(job, typeDisplayInput) {
  if (job.sourceKind === "browser" || job.sourceKind === "email") {
    if (job.sourceKind === "browser") {
      job.type = "folder";
    }
    if (typeDisplayInput) {
      typeDisplayInput.value = displayJobType(job);
    }
    return;
  }

  if (!job.path || !window.onebiteDesktop?.inspectPath) {
    if (typeDisplayInput) {
      typeDisplayInput.value = displayJobType(job);
    }
    return;
  }

  try {
    const inspection = await window.onebiteDesktop.inspectPath(job.path);
    if (inspection?.type === "file" || inspection?.type === "folder") {
      job.type = inspection.type;
    }
  } catch (_error) {
    // Keep the existing inferred type when the path can't be inspected.
  }

  if (typeDisplayInput) {
    typeDisplayInput.value = displayJobType(job);
  }
}

function renderJobs() {
  el.jobsList.innerHTML = "";

  state.config.jobs.forEach((job) => {
    const fragment = el.jobTemplate.content.cloneNode(true);
    const card = fragment.querySelector(".job-card");
    const typeDisplayInput = card.querySelector("[data-field='type-display']");
    const pathInput = card.querySelector("[data-field='path']");

    updateJobCardSummary(card, job);

    for (const input of card.querySelectorAll("input[data-field]")) {
      const field = input.dataset.field;
      if (field === "type-display") {
        input.value = displayJobType(job);
        continue;
      }

      if (input.type === "checkbox") {
        input.checked = Boolean(job[field]);
      } else {
        input.value = job[field] || "";
      }

      input.addEventListener("input", (event) => {
        job[field] = input.type === "checkbox" ? event.target.checked : event.target.value;
        updateJobCardSummary(card, job);
      });
    }

    if (typeDisplayInput) {
      typeDisplayInput.value = displayJobType(job);
    }

    const browseButton = card.querySelector("[data-action='browse']");
    if (job.sourceKind === "browser" || job.sourceKind === "email") {
      browseButton.textContent = "Details";
    }

    if (pathInput && job.sourceKind !== "browser" && job.sourceKind !== "email") {
      pathInput.addEventListener("blur", () => {
        syncJobTypeFromPath(job, typeDisplayInput).then(() => {
          updateJobCardSummary(card, job);
        }).catch(() => {
          if (typeDisplayInput) {
            typeDisplayInput.value = displayJobType(job);
          }
          updateJobCardSummary(card, job);
        });
      });
    }

    browseButton.addEventListener("click", async () => {
      if (job.sourceKind === "browser" || job.sourceKind === "email") {
        showResultModal({
          title: `${job.name || "Backed-Up Data"} Path`,
          message: job.path || "No backup path is configured yet."
        });
        return;
      }

      if (!window.onebiteDesktop) {
        return;
      }

      const selected = await window.onebiteDesktop.pickPath(job.type);
      if (!selected) {
        return;
      }

      const path = typeof selected === "string" ? selected : selected.path;
      if (!path) return;
      const applySelection = async () => {
        job.path = path;
        if (selected.type === "file" || selected.type === "folder") job.type = selected.type;
        pathInput.value = path;
        await syncJobTypeFromPath(job, typeDisplayInput);
        updateJobCardSummary(card, job);
        updateSaveButton();
      };
      if (!isIncremental() || !job.path || path === job.path) return applySelection();
      const inspection = await window.onebiteDesktop.inspectPath(path).catch(() => null);
      if (!inspection?.type || inspection.type !== job.type) {
        showResultModal({
          title: "Check the protected location",
          message: "DataSafe could not confirm the selected item. Reconnect the drive and choose the same type of file or folder."
        });
        return;
      }
      showResultModal({
        title: "Change protected location?",
        message: `Use ${path}? DataSafe will keep the existing backup label “${backupDestinationSegments(job).join("\\")}” and history. Save your changes, then run a backup to check the new location.`,
        closeLabel: "Cancel",
        secondaryAction: { label: "Change", onClick: async () => {
          await applySelection();
          closeResultModal();
        } }
      });
    });

    card.querySelector("[data-action='remove']").addEventListener("click", () => {
      confirmRemoveJob(job);
    });

    el.jobsList.appendChild(fragment);
    syncJobTypeFromPath(job, typeDisplayInput).then(() => {
      updateJobCardSummary(card, job);
    }).catch(() => {
      if (typeDisplayInput) {
        typeDisplayInput.value = displayJobType(job);
      }
      updateJobCardSummary(card, job);
    });
  });
  updateSaveButton();
}

function isIncremental() {
  return (state.config?.destination?.backupFormatVersion ?? state.config?.incrementalFormatVersion ?? 1) !== 1;
}

function backupView() {
  return window.DataSafeBackupView.projectBackupView(state);
}

function clearBackupSelection() {
  state.health = null;
  document.getElementById("health-detail-copy").textContent = "";
  document.getElementById("latest-attempt").textContent = "";
  state.catalogRequest++;
  state.catalog = null;
  state.lastAttempt = null;
  state.activeOperation = null;
  state.backupProgress = null;
  state.backupTiming = null;
  stopBackupProgressTimer();
  if (el.resultModalTitle.textContent === "Backup In Progress") {
    el.resultModal.hidden = true;
    renderResultProgress(null);
  }
}

function applyBackupProjection(payload) {
  const destinationId = state.config?.destination?.id;
  const format = state.config?.destination?.backupFormatVersion ?? state.config?.incrementalFormatVersion ?? 1;
  const catalog = payload?.catalog;
  if (format === 2 && payload?.lastAttempt?.outcome === "verified-unchanged" &&
      (payload.config?.destination?.volumeUniqueId !== state.config.destination.volumeUniqueId ||
       JSON.stringify(payload.config?.jobs) !== JSON.stringify(state.config.jobs))) {
    clearBackupSelection();
    return false;
  }
  if (!catalog || catalog.schema !== "datasafe.app-catalog" || catalog.formatVersion !== 1 || catalog.destinationId !== destinationId || catalog.backupFormatVersion !== format) {
    clearBackupSelection();
    return false;
  }
  // Every accepted replacement supersedes reads started before it, including
  // same-destination reads still holding a pre-terminal operation snapshot.
  state.catalogRequest++;
  state.catalog = catalog;
  state.health = payload.health || null;
  state.lastAttempt = payload.lastAttempt?.destinationId === destinationId && payload.lastAttempt.backupFormatVersion === format ? payload.lastAttempt : null;
  const operation = payload.activeOperation;
  state.activeOperation = operation?.destinationId === destinationId && operation.backupFormatVersion === format && operation.operationId ? operation : null;
  if (state.backupProgress && state.backupProgress.operationId !== state.activeOperation?.operationId) state.backupProgress = null;
  if (format === 2 && state.activeOperation) {
    state.backupTiming = { startedAt: Date.parse(operation.startedAt) };
    ensureBackupProgressTimer();
  } else if (format === 2 && !state.backupProgress) {
    state.backupTiming = null;
    stopBackupProgressTimer();
  }
  return true;
}

async function refreshBackupCatalog({ force = true } = {}) {
  if (!window.onebiteDesktop?.refreshBackups) return;
  const selection = JSON.stringify(state.config?.destination);
  const requestId = ++state.catalogRequest;
  let payload;
  try {
    payload = await (force ? window.onebiteDesktop.refreshBackups() : window.onebiteDesktop.getState());
  } catch (error) {
    if (force && requestId === state.catalogRequest && selection === JSON.stringify(state.config?.destination) && isIncremental() && !state.activeOperation) {
      clearBackupSelection();
      renderStatus();
    }
    throw error;
  }
  if (requestId !== state.catalogRequest || JSON.stringify(state.config?.destination) !== selection) {
    if (state.catalog?.destinationId !== state.config?.destination?.id) clearBackupSelection();
    return;
  }
  if (applyBackupProjection(payload)) {
    state.status = normalizeStatus(payload.status || state.status);
  }
  // A rejected projection clears the selection; repaint stale success and
  // browse controls immediately even though we cannot use its status.
  renderStatus();
  renderStorageAnalysis();
}

async function receiveBackupProgress(progress) {
  if (isIncremental()) {
    if (!progress || progress.destinationId !== state.config.destination.id || progress.backupFormatVersion !== 2 || !progress.operationId) return;
    // The first marker can precede the response to backup:run. Obtain the
    // operation identity from main state; a marker never appoints itself.
    if (!state.activeOperation) await refreshBackupCatalog({ force: false });
    if (progress.destinationId !== state.config.destination.id || progress.operationId !== state.activeOperation?.operationId) return;
    if (["complete", "finished-with-issue"].includes(progress.phase)) {
      state.backupProgress = progress;
      refreshBackupProgress();
      await refreshBackupCatalog({ force: false });
      return;
    }
    if (["complete", "finished-with-issue"].includes(state.backupProgress?.phase)) return;
    const previous = state.backupProgress;
    if (previous?.operationId === progress.operationId && previous.timing &&
        (!progress.timing || Date.parse(previous.timing.sampledAt) > Date.parse(progress.timing.sampledAt))) return;
  } else if (progress?.backupFormatVersion === 2 || progress?.destinationId && progress.destinationId !== state.config.destination.id) return;
  state.backupProgress = progress || null;
  if (progress && !state.backupTiming?.startedAt) state.backupTiming = { startedAt: state.activeOperation?.startedAt ? new Date(state.activeOperation.startedAt).getTime() : Date.now() };
  if (progress?.phase === "complete") stopBackupProgressTimer();
  else if (progress) ensureBackupProgressTimer();
  refreshBackupProgress();
}

const automatic = name => document.getElementById("automatic-" + name);
const replacement = name => document.getElementById("replacement-" + name);
const driveDialog = replacement("dialog");
let driveReview;
let scheduleEdit;
let selectingDrive = false;
let switchBackId = null;

function rememberedDrive(record) {
  if (!record) return "Previous drive";
  const clean = state.status?.rememberedBackups?.find(item => item.id === record.id);
  const parts = [record.label || "Unnamed drive", (record.driveLetter || "?").replace(/:$/, "") + ":",
    record.backupFormatVersion === 2 ? "DataSafe Backups" : record.baseFolder];
  if (clean) parts.push(clean.folderName, "PC: " + clean.computerId, "Verified " + formatDate(clean.verifiedAt));
  else if (record.lastSnapshotAt) parts.push("Saved " + formatDate(record.lastSnapshotAt));
  else parts.push("Set " + record.id.slice(-8));
  return parts.filter(Boolean).join(" · ");
}

function renderReplacement(view, busy) {
  const step = view.replacementStep;
  replacement("guide").hidden = !step || !window.onebiteDesktop?.previewReplacement;
  if (!step) return;
  const pending = state.health?.replacement;
  const returning = pending?.previousId === state.config.destination.id;
  const reconnect = step === "reconnect";
  replacement("heading").textContent = reconnect ? "Check your backup drive" :
    step === "manual" ? "Verify this drive" : "Your new backup drive is ready";
  replacement("message").textContent = reconnect
    ? "Reconnect " + (state.config.destination.label || "your selected backup drive") + " and check again." + (pending ? " Automatic backups remain blocked." : "")
    : step === "manual" ? "Automatic backups are blocked. Complete a verified manual backup before setting a schedule."
    : "Automatic backups are blocked until you choose a schedule. You can still back up manually.";
  replacement("reconnect").hidden = !reconnect;
  if (pending?.pending && !pending.canReuse) {
    replacement("message").textContent += " To discard the previous setup, choose Turn off automatic backups in Settings.";
  }
  replacement("reconnect").textContent = pending ? "Check selected drive again" : "Reconnect original drive";
  replacement("setup").hidden = !reconnect && !returning;
  replacement("manual").hidden = step !== "manual";
  replacement("manual").textContent = state.lastAttempt ? "Retry manual backup" : "Run first backup";
  replacement("schedule").hidden = !["schedule","settings"].includes(step);
  replacement("schedule").textContent = step === "settings" ? "Set up automatic backups" : "Choose schedule";
  replacement("switch").hidden = !pending?.previousId || returning;
  for (const name of ["reconnect","setup","switch","manual","schedule"]) replacement(name).disabled = busy;
  replacement("manual").disabled = busy || !view.canManualBackup;
}

function resetDriveReview(message = "", retrySchedule = false) {
  driveReview = null;
  replacement("retry").hidden = !retrySchedule;
  replacement("details").textContent = message;
  for (const name of ["confirm","known","recover","consent","reuse","edit","off"]) replacement(name).hidden = true;
  replacement("limitations").checked = replacement("destination").checked = false;
  replacement("confirm").disabled = true;
}

function closeDriveDialog(event) {
  event?.preventDefault?.();
  if (selectingDrive) return;
  resetDriveReview();
  driveDialog.close();
}

function openDriveDialog(schedule, previous) {
  if (driveDialog.open || state.activeOperation || state.actionInFlight) return;
  const record = previous ? findKnownDestination(state.health?.replacement?.previousId) : null;
  switchBackId = previous ? state.health.replacement.previousId : null;
  resetDriveReview(previous ? "Reconnect " + rememberedDrive(record) + " and check its current letter." : "");
  replacement("title").textContent = schedule ? "Your new backup drive is ready" :
    previous ? "Switch back to your previous drive" : "Set up replacement drive";
  replacement("picker").hidden = schedule;
  replacement("letter").value = (record?.driveLetter || "").replace(/:$/, "");
  replacement("cancel").textContent = schedule ? "Decide later" : "Cancel";
  driveDialog.showModal();
  replacement(schedule ? "cancel" : "letter").focus();
  if (schedule) return reviewDrive(true);
}

function currentDriveReview(review) {
  return review && review.revision === state.catalogRequest && !state.activeOperation &&
    review.saved === savedSettings && savedSettings === JSON.stringify(collectConfig());
}

async function reviewDrive(schedule) {
  const letter = replacement("letter").value.trim().toUpperCase();
  if (!schedule && !/^[A-Z]$/.test(letter)) return resetDriveReview("Enter one drive letter, such as E.");
  resetDriveReview(schedule ? "Checking your previous schedule…" : "Checking the drive and available space…");
  const review = driveReview = {letter, revision:state.catalogRequest, saved:savedSettings};
  const api = window.onebiteDesktop;
  try {
    const saved = await api.getState();
    if (driveReview !== review) return;
    if (!currentDriveReview(review) || enrollmentSelection(collectConfig()) !== enrollmentSelection(normalizeConfig(saved.config))) {
      return resetDriveReview("Save your sources and drive choices, then try again.", schedule);
    }
    const result = schedule ? await api.reviewReplacementSchedule() : await api.previewReplacement(letter);
    if (driveReview !== review) return;
    if (!currentDriveReview(review)) return resetDriveReview("Your choices changed. Review them again.", schedule);
    review.result = result;
    const sources = "Sources: " + result.sources.join(", ");
    if (schedule) {
      const s = result.schedule;
      const when = s.frequency === "weekly" ? "weekly on " + s.dayOfWeek : "daily";
      replacement("details").textContent = "Continue " + when + " at " + formatTimeOfDay(s.time) +
        " local time on " + result.drive + "?\nMissed backup reminders: " + (s.reminders ? "on" : "off") +
        "\n" + sources + "\nWindows checks every 15 minutes while signed in, even after Quit. Missed backups can run later.";
      for (const name of ["reuse","edit","off"]) replacement(name).hidden = false;
      return;
    }
    const lines = [result.drive, result.folder, sources];
    if (result.capacityBytes) lines.push(formatBytes(result.freeBytes) + " free of " + formatBytes(result.capacityBytes) +
      " · First backup needs " + formatBytes(result.requiredBytes) + " including reserve.");
    if (switchBackId && (result.disposition !== "known" || result.knownId !== switchBackId)) {
      lines.push("This is not the previous backup. Check the drive letter and try again.");
    } else if (result.disposition === "new" && result.reviewId) {
      lines.push("A separate backup starts here. History stays on your old drive. Nothing is erased.",
        "Confirming stops the old schedule, even if the first backup fails. Back up manually, then choose whether to schedule backups.");
      replacement("consent").hidden = replacement("confirm").hidden = false;
    } else if (result.disposition === "known" && result.knownId) {
      lines.push("Remembered: " + rememberedDrive(findKnownDestination(result.knownId)),
        "Select this existing backup without starting a backup. Check automatic backups in Settings.");
      replacement("known").hidden = false;
    } else if (result.disposition === "recover") {
      lines.push("An existing backup was found. Restore separate copies or choose another drive.");
      replacement("recover").hidden = false;
    } else {
      lines.push(result.freeBytes < result.requiredBytes ? "Not enough free space. Choose a larger drive." :
        "Cannot confirm this drive. Check the letter and removable drive, then try again or get help.");
    }
    replacement("details").textContent = lines.filter(Boolean).join("\n");
  } catch {
    if (driveReview === review) {
      resetDriveReview("Could not verify your choices. Check the drive, then try again or get help.", schedule);
    }
  }
}

async function selectReviewedDrive(known) {
  const review = driveReview;
  if (selectingDrive || !review?.result) return;
  const {reviewId, knownId, disposition} = review.result;
  const confirmedDestination = replacement("destination").checked;
  const confirmedLimitations = replacement("limitations").checked;
  if (!currentDriveReview(review) || review.letter !== replacement("letter").value.trim().toUpperCase() ||
      (known ? disposition !== "known" : disposition !== "new" || !confirmedDestination || !confirmedLimitations)) {
    return resetDriveReview("Check the drive and saved sources again.");
  }
  selectingDrive = true;
  setActionButtonsDisabled(true);
  for (const name of ["letter","preview","cancel"]) replacement(name).disabled = true;
  resetDriveReview("Checking the drive again and saving your choice…");
  try {
    const api = window.onebiteDesktop;
    let payload;
    let selectionFailed = false;
    try {
      payload = known ? await api.selectKnownReplacement({knownId,letter:review.letter}) :
        await api.confirmReplacement({reviewId,confirmedDestination,confirmedLimitations});
    } catch {
      // The write can succeed before catalog refresh fails. Read the full saved
      // selection: a catalog alone would be rejected against the old drive ID.
      selectionFailed = true;
      payload = await api.getState();
    }
    if (savedSettings !== review.saved || JSON.stringify(collectConfig()) !== review.saved) {
      return resetDriveReview("Your selection changed. Reopen DataSafe to check which drive was saved.");
    }
    const destination = payload.config.destination;
    const unchanged = destination.id === state.config.destination.id &&
      destination.driveLetter === state.config.destination.driveLetter;
    clearBackupSelection();
    state.config = normalizeConfig(payload.config);
    state.status = normalizeStatus(payload.status);
    applyBackupProjection(payload);
    renderConfig({saved:true});
    renderStatus();
    if (selectionFailed && unchanged) {
      return resetDriveReview("Selection not confirmed. Check the drive again or get help.");
    }
    driveDialog.close();
    (replacement("guide").hidden ? el.backupStatusCard : replacement("heading")).focus();
  } catch {
    resetDriveReview("Could not check which drive was saved. Reopen DataSafe before continuing or get help.");
  } finally {
    selectingDrive = false;
    for (const name of ["letter","preview","cancel"]) replacement(name).disabled = false;
    setActionButtonsDisabled(false);
  }
}

replacement("setup").addEventListener("click", () => openDriveDialog(false, false));
replacement("switch").addEventListener("click", () => openDriveDialog(false, true));
replacement("preview").addEventListener("click", () => reviewDrive(false));
replacement("retry").addEventListener("click", () => reviewDrive(true));
replacement("letter").addEventListener("input", () => resetDriveReview());
replacement("reconnect").addEventListener("click", () => refreshBackupCatalog().catch(() => {
  replacement("message").textContent = "Drive check failed. Try again or get help.";
}));
replacement("manual").addEventListener("click", () => el.runBackup.click());
replacement("recover").addEventListener("click", () => { closeDriveDialog(); el.openRestore.click(); });
replacement("help").addEventListener("click", openHealthHelp);
replacement("dialog-help").addEventListener("click", openHealthHelp);
replacement("cancel").addEventListener("click", closeDriveDialog);
driveDialog.addEventListener("cancel", closeDriveDialog);
for (const name of ["destination","limitations"]) replacement(name).addEventListener("change", () => {
  replacement("confirm").disabled = !replacement("destination").checked || !replacement("limitations").checked;
});
replacement("confirm").addEventListener("click", () => selectReviewedDrive(false));
replacement("known").addEventListener("click", () => selectReviewedDrive(true));

replacement("schedule").addEventListener("click", () => {
  if (state.health?.replacement?.canReuse) return openDriveDialog(true, false);
  openSettingsDrawer("automation-section");
  automatic("frequency").focus();
});

function decideSchedule(choice) {
  const review = choice === "edit" ? scheduleEdit : driveReview;
  if (!review?.result?.schedule) return;
  if (!currentDriveReview(review) || !state.health?.replacement?.canReuse) {
    if (driveDialog.open) return resetDriveReview("Choices changed. Review your schedule again.", true);
    if (scheduleEdit) closeSettingsDrawer();
    showResultModal({title:"Review your schedule again",message:"Save any changes and check your drive before choosing a schedule."});
    return;
  }
  const request = {reviewId:review.result.reviewId, choice};
  if (choice === "edit") {
    const frequency = automatic("frequency").value;
    if (!automatic("time").value) return automatic("time").focus();
    request.schedule = {frequency,time:automatic("time").value,reminders:automatic("reminders").checked};
    if (frequency === "weekly") request.schedule.dayOfWeek = automatic("day").value;
    closeSettingsDrawer();
  } else closeDriveDialog();
  return automaticAction(() => window.onebiteDesktop.resolveReplacement(request));
}

for (const choice of ["reuse","off"]) replacement(choice).addEventListener("click", () => decideSchedule(choice));
replacement("edit").addEventListener("click", () => {
  if (!currentDriveReview(driveReview)) return resetDriveReview("Choices changed. Review your schedule again.", true);
  scheduleEdit = driveReview;
  const s = scheduleEdit.result.schedule;
  closeDriveDialog();
  openSettingsDrawer("automation-section");
  automatic("frequency").value = s.frequency;
  automatic("day").value = s.dayOfWeek || "Monday";
  automatic("time").value = s.time;
  automatic("reminders").checked = s.reminders;
  renderBetaControls();
  automatic("frequency").focus();
});

function renderAutomaticControls(v2, busy) {
  automatic("settings").hidden = !v2;
  document.getElementById("legacy-settings").hidden = v2;
  if (!v2) return;
  const health = state.health;
  const schedule = health?.schedule;
  const enabled = health?.enabled;
  const repair = health?.issues.includes("setup");
  const key = JSON.stringify([state.config.destination.id, schedule, health?.reminders]);
  if (key !== state.automaticKey) {
    state.automaticKey = key;
    automatic("frequency").value = schedule?.frequency || "daily";
    automatic("day").value = schedule?.dayOfWeek || "Monday";
    automatic("time").value = schedule?.time || "18:00";
    automatic("reminders").checked = enabled ? health.reminders : true;
  }
  automatic("day").disabled = automatic("frequency").value !== "weekly";
  const pending = health?.replacement?.pending && !enabled;
  automatic("off").hidden = !enabled && !repair && !health?.cleanupNeeded && !pending;
  automatic("off").textContent = health?.cleanupNeeded ? "Retry checker removal" : "Turn off automatic backups";
  automatic("off").disabled = busy || !window.onebiteDesktop?.disableAutomatic;
  automatic("review").disabled = busy || !window.onebiteDesktop?.reviewAutomatic || !health;
  automatic("review").textContent = repair ? "Review and repair setup" : "Review automatic backups";
  const timing = schedule?.frequency === "weekly" ? "Weekly on " + schedule.dayOfWeek : "Daily";
  const status = repair ? "Repair needed. Check your drive and saved sources. Review setup to restore a missing checker. If Windows disabled or changed it, get help."
    : pending ? "Automatic backups are paused. Choose Turn off automatic backups to discard the previous schedule setup and remove the Windows checker. Your backups stay on their drives."
    : enabled ? `${timing} at ${schedule.time} local time. Reminders ${health.reminders ? "on" : "off"}.`
    : health ? "Manual backups only." : "Automatic status unavailable. Check again in the installed Windows app.";
  automatic("status").textContent = health?.cleanupNeeded ? "Automatic backups are off. " + health.action : status;
  el.settingsScheduleSummary.textContent = health?.cleanupNeeded ? "Off — checker removal pending" : repair ? "Setup needs attention" : status;
  if (scheduleEdit) {
    const {drive,sources} = scheduleEdit.result;
    automatic("status").textContent = "Save to enable backups on " + drive + ". Sources: " + sources.join(", ");
    automatic("review").disabled = busy;
    automatic("review").textContent = "Save and enable automatic backups";
    automatic("off").hidden = true;
  }
}

async function automaticAction(action) {
  if (!isIncremental() || state.actionInFlight || state.activeOperation) return;
  const id = state.config.destination.id;
  setActionButtonsDisabled(true);
  try {
    const health = await action();
    if (health && id === state.config.destination.id) {
      state.catalogRequest++;
      state.health = health;
      renderStatus();
    }
  } catch {
    try {
      const health = await window.onebiteDesktop.getHealth();
      if (id === state.config.destination.id) {
        state.catalogRequest++;
        state.health = health;
        renderStatus();
      }
    } catch { clearBackupSelection(); renderStatus(); }
    showResultModal(state.health?.cleanupNeeded
      ? {title:"Automatic backups are off", message:"Windows checker removal was not confirmed. " + state.health.action}
      : {title:"Check automatic backups", message:"Check the drive and complete a verified manual backup before setup. If Windows cannot verify or remove the checker, get help."});
  } finally { setActionButtonsDisabled(false); }
}

async function reviewAutomatic() {
  const api = window.onebiteDesktop;
  const selection = enrollmentSelection(collectConfig());
  const saved = await api.getState();
  if (selection !== enrollmentSelection(normalizeConfig(saved.config))) {
    showResultModal({title:"Save your choices", message:"Save your sources and drive before reviewing automatic backups."});
    return;
  }
  const {reviewId, drive, sources} = await api.reviewAutomatic();
  if (selection !== enrollmentSelection(collectConfig())) return;
  const schedule = {frequency:automatic("frequency").value, dayOfWeek:automatic("day").value,
    time:automatic("time").value, reminders:automatic("reminders").checked};
  if (!schedule.time) {
    showResultModal({title:"Select a local time", message:"Choose when to back up this PC."});
    return;
  }
  const when = schedule.frequency === "weekly" ? "Weekly on " + schedule.dayOfWeek : "Daily";
  showResultModal({
    title:"Enable automatic backups?",
    message:"Allow Windows to check every 15 minutes while signed in, even after Quit. Missed backups can run later.",
    list:["Drive: " + drive, ...sources.map(source => "Source: " + source),
      `${when} at ${schedule.time} local time`, "Missed backup reminders: " + (schedule.reminders ? "on" : "off")],
    closeLabel:"Cancel",
    secondaryAction:{label:"Enable automatic backups", primary:state.health?.enabled === false, onClick:async () => {
      closeResultModal();
      if (selection !== enrollmentSelection(collectConfig())) return;
      await automaticAction(() => api.enableAutomatic({reviewId, schedule}));
    }}
  });
}

const supportDialog = document.getElementById("support-dialog");
const supportDraft = document.getElementById("support-draft");
const supportContact = document.getElementById("support-contact");
const supportFeedback = document.getElementById("support-feedback");
const supportPreview = document.getElementById("support-preview");
const supportCancel = document.getElementById("support-cancel");
let supportSession;

async function openHealthHelp() {
  if (supportDialog.open) return;
  const session = supportSession = {};
  const details = document.getElementById("support-details");
  details.textContent = "One Bite Technology · 587-290-0200 · info@onebitetechnology.ca";
  supportDraft.disabled = supportContact.hidden = true;
  supportContact.disabled = false;
  supportPreview.value = "";
  supportFeedback.textContent = "Preparing preview…";
  supportDialog.showModal();
  supportCancel.focus();
  try {
    const preview = await window.onebiteDesktop.prepareSupport();
    if (session !== supportSession) return window.onebiteDesktop.cancelSupport(preview.id);
    const {contacts, subject, body} = preview;
    session.id = preview.id;
    details.textContent = contacts.name + " · " + contacts.phone + " · " + contacts.email;
    supportContact.textContent = "Visit " + contacts.contactUrl;
    supportPreview.value = "To: " + contacts.email + "\nSubject: " + subject + "\n\n" + body;
    supportDraft.disabled = supportContact.hidden = false;
    supportFeedback.textContent = "";
  } catch {
    if (session === supportSession) supportFeedback.textContent = "Preview unavailable. Call or email us directly.";
  }
}

function cancelHelp(event) {
  event.preventDefault?.();
  const id = supportSession?.id;
  supportSession = null;
  supportDialog.close();
  if (id) return window.onebiteDesktop.cancelSupport(id);
}

async function launchHelp(mail) {
  const session = supportSession;
  if (!session?.id) return;
  if (mail) supportDraft.disabled = supportContact.disabled = true;
  let opened = false;
  try {
    opened = mail ? await window.onebiteDesktop.openDraft(session.id) : await window.onebiteDesktop.openContact(session.id);
  } catch { /* Keep the copyable preview available. */ }
  if (supportSession !== session) return;
  supportFeedback.textContent = !opened ? "Could not open. Check the contact details, then copy the preview or call us."
    : mail ? "If no draft appeared, copy the preview or call us." : "Contact page requested.";
}

supportCancel.addEventListener("click", cancelHelp);
supportDialog.addEventListener("cancel", cancelHelp);
supportDraft.addEventListener("click", () => launchHelp(true));
supportContact.addEventListener("click", () => launchHelp(false));
document.getElementById("result-help").addEventListener("click", openHealthHelp);
document.getElementById("automatic-help").addEventListener("click", openHealthHelp);
document.getElementById("overdue-help").addEventListener("click", openHealthHelp);
window.onebiteDesktop?.onSupport?.(openHealthHelp);

function renderBetaControls() {
  if (!state.config) return;
  const view = backupView();
  const v2 = isIncremental();
  const desktop = Boolean(window.onebiteDesktop?.enrollIncrementalTest);
  const busy = state.actionInFlight || Boolean(state.activeOperation);
  renderReplacement(view, busy);
  renderAutomaticControls(v2, busy);
  for (const input of [el.betaConfirmManual, el.betaConfirmLimitations]) input.closest("label").hidden = v2;
  if (el.knownDestinationSelect) {
    el.knownDestinationSelect.innerHTML = "";
    (state.config.knownDestinations || []).forEach(destination => {
      const option = document.createElement("option");
      option.value = destination.id;
      option.textContent = (destination.backupFormatVersion === 2 ? "Incremental" : "Legacy") + " — " + rememberedDrive(destination);
      option.selected = destination.id === state.config.destination.id;
      el.knownDestinationSelect.appendChild(option);
    });
    el.knownDestinationSelect.disabled = state.actionInFlight;
  }
  if (el.betaSummary) {
    const choices = v2 && state.config.betaTest?.previousAutomation || { schedule: state.config.schedule, reminders: state.config.reminders, cloudChecks: state.config.cloudCheck };
    const automationCopy = `Schedule: ${choices.schedule?.enabled ? `enabled (${choices.schedule.frequency || "saved cadence"}, ${choices.schedule.dayOfWeek || ""} ${choices.schedule.time || "saved time"})` : "disabled"}; reminders: ${choices.reminders?.enabled ? `enabled (after ${choices.reminders.staleDays || "saved"} days)` : "disabled"}; cloud checks: ${choices.cloudChecks?.enabled ? "enabled" : "disabled"}`;
    const drive = state.config.destination.driveLetter?.replace(":", "") || "?";
    el.betaSummary.textContent = `${drive}: — saved name: ${state.config.destination.label || "not set"}. Catalog: ${state.catalog?.connection || "not checked"}. ${v2 ? "Incremental layout" : "Future layout"}: ${view.layout}. Enrollment freshly checks and binds Windows volume identity; the saved name is not proof of hardware identity. ${v2 ? "Previous" : "Current saved"} automation choices — ${automationCopy}. Use custom generated sample sources. Save source/settings edits before enrollment. ${view.enrollmentIssue}`;
  }
  if (el.enrollIncremental) {
    el.enrollIncremental.hidden = v2;
    el.enrollIncremental.disabled = busy || !desktop || !view.canEnroll || !el.betaConfirmManual?.checked || !el.betaConfirmLimitations?.checked;
  }
  for (const input of [el.betaConfirmManual, el.betaConfirmLimitations]) if (input) input.disabled = busy || v2 || !desktop;
  if (el.betaLimitations) el.betaLimitations.textContent = window.onebiteDesktop?.chooseRecoveryDrive
    ? "Browse ordinary files in Explorer below. Legacy assisted restore, manual Verify and automatic retention are unavailable for incremental backups."
    : `${!desktop ? "Preview: real incremental enrollment, backup and browsing require the installed Windows app. " : ""}${view.limitations}`;
  if (el.betaLimitations) el.betaLimitations.hidden = !v2;
  const tools = document.getElementById("incremental-tools");
  if (tools) tools.hidden = !v2;
  const retentionNote = document.getElementById("incremental-retention-note");
  if (retentionNote) retentionNote.hidden = !v2;
  if (el.refreshBackups) el.refreshBackups.disabled = !window.onebiteDesktop?.refreshBackups || state.actionInFlight;
  if (v2) {
    el.runBackup.disabled = busy || !desktop || !view.canManualBackup;
    el.installAutomation.disabled = true;
    el.openRestore.textContent = window.onebiteDesktop?.chooseRecoveryDrive ? "Restore files" : "Browse backup files";
    el.settingsRetentionSummary.textContent = "Unavailable in incremental beta";
    el.destinationIntegritySummary.textContent = "Verify is unavailable in incremental beta; no manual integrity check is offered.";
    el.destinationIntegritySummary.classList.remove("integrity-success", "integrity-error");
    const layout = view.layout;
    el.destinationFinalSummary.textContent = layout;
    el.destinationHealthSummary.textContent = layout;
    el.destinationModeSummary.textContent = "Drive-root incremental layout.";
  } else {
    el.runBackup.disabled = busy;
    el.installAutomation.disabled = busy;
    el.openRestore.textContent = "Restore files";
  }
  for (const control of [el.retentionDays, el.retentionMonths, el.retentionYears, el.scheduleEnabled, el.scheduleFrequency, el.scheduleTime, el.remindersEnabled, el.reminderDays, el.cloudCheckEnabled]) control.disabled = v2;
  if (el.scheduleDayOfWeek) el.scheduleDayOfWeek.disabled = v2 || state.config.schedule.frequency !== "weekly";
  if (el.backupLocations) {
    el.backupLocations.replaceChildren();
    view.repositories.forEach(repository => {
      const heading = document.createElement("h4"); heading.textContent = repository.label; el.backupLocations.appendChild(heading);
      repository.locations.forEach(location => {
        const row = document.createElement("div"); row.className = "backup-location";
        const button = document.createElement("button"); button.type = "button"; button.className = "secondary"; button.textContent = location.label; button.disabled = busy || !desktop || !location.canOpen;
        button.addEventListener("click", () => openBackupLocation(repository.computerId, location.locationId).catch(error => showResultModal({ title: "Browse Needs Attention", message: error.message })));
        const explanation = document.createElement("p"); explanation.className = "hint"; explanation.textContent = location.explanation;
        if (view.unchanged && !repository.readOnly && !location.partial) {
          explanation.textContent += " " + view.message + " " + view.backupTimeLabel;
        }
        row.appendChild(button); row.appendChild(explanation); el.backupLocations.appendChild(row);
      });
    });
  }
}

function enrollmentSelection(config) {
  return JSON.stringify([config.destination.id, config.destination.driveLetter, config.destination.baseFolder,
    config.jobs, config.schedule.enabled, config.schedule.frequency, config.schedule.dayOfWeek, config.schedule.time,
    config.reminders.enabled, config.reminders.staleDays, config.cloudCheck.enabled]);
}

async function enrollIncrementalTest() {
  const view = backupView();
  if (!window.onebiteDesktop?.enrollIncrementalTest || state.actionInFlight || !view.canEnroll || !el.betaConfirmManual?.checked || !el.betaConfirmLimitations?.checked) return;
  const destinationId = state.config.destination.id;
  const displayed = enrollmentSelection(collectConfig());
  setActionButtonsDisabled(true);
  try {
    const saved = await window.onebiteDesktop.getState();
    if (state.config.destination.id !== destinationId) return;
    if (displayed !== enrollmentSelection(collectConfig()) || displayed !== enrollmentSelection(normalizeConfig(saved.config))) {
      showResultModal({ title: "Save Before Enrollment", message: "Save your backup items and settings before starting the incremental beta test. No settings were saved and enrollment has not started." });
      return;
    }
    const payload = await postConfigChange("/api/enroll-incremental", { destinationId, confirmedManualTesting: true, confirmedLimitations: true });
    if (state.config.destination.id !== destinationId) return;
    clearBackupSelection();
    state.config = normalizeConfig(payload.config); state.status = normalizeStatus(payload.status);
    applyBackupProjection(payload); renderConfig({saved:true}); renderStatus();
    showResultModal({ title: "Incremental Beta Ready", message: "Automatic tasks are off. Your previous settings are saved. Select Run backup to copy your sample files." });
  } finally { el.betaConfirmManual.checked = false; el.betaConfirmLimitations.checked = false; setActionButtonsDisabled(false); }
}

async function openBackupLocation(computerId, locationId) {
  const repository = backupView().repositories.find(item => item.computerId === computerId);
  if (!window.onebiteDesktop?.openBackupLocation || !repository?.locations.some(location => location.locationId === locationId && location.canOpen)) return;
  const result = await window.onebiteDesktop.openBackupLocation({ destinationId: state.config.destination.id, computerId, locationId });
  if (!result.opened) throw new Error(result.message || "The backup location could not be validated. Refresh and try again.");
}

let checkedLabelTimer;
function renderStatus() {
  requestStatusDates();
  const projected = isIncremental() ? backupView() : null;
  clearTimeout(checkedLabelTimer);
  if (projected?.justNowUntil) {
    checkedLabelTimer = setTimeout(renderStatus, Math.max(1, projected.justNowUntil - Date.now()));
  }
  const health = state.health;
  const attempt = projected ? state.lastAttempt : {outcome:state.status.lastBackupResult, attemptedAt:state.status.lastBackupAttemptAt};
  const summary = health ? window.DataSafeBackupView.projectHealth(health, attempt, state.displayOffsets) : projected || protectionSummary(state.status);
  const warning = window.DataSafeBackupView.overdueSupport(health, state.displayOffsets);
  const driveIssue = issue => issue === "offline" || issue === "wrong-drive";
  const driveBlocked = projected?.replacementStep === "reconnect" &&
    Boolean(window.onebiteDesktop?.previewReplacement && health?.issues.some(driveIssue));
  const notice = window.DataSafeBackupView.projectDriveNotice({
    driveBlocked, overdue:Boolean(warning || health?.issues.includes("late")),
    // Only replace a drive-specific primary summary, never an active operation or unrelated failure.
    relatedFailure:!state.activeOperation && driveIssue(health?.issues[0])
  });
  document.getElementById("health-help").hidden = driveBlocked;
  document.getElementById("overdue-warning").hidden = !warning || notice.combineOverdue;
  document.getElementById("overdue-message").textContent = warning?.message || "";
  document.getElementById("overdue-detail").textContent = warning?.detail || "";
  if (projected?.tone === "good" && health && summary.tone === "good" && attempt?.outcome === "committed") {
    summary.message = projected.message + " " + summary.message;
  }
  if (projected && health && attempt?.outcome === "verified-unchanged") {
    if (projected.unchanged) {
      summary.message = health.scheduleMismatchOnly ? projected.message : projected.message + " " + summary.message;
      summary.last = projected.backupTimeLabel;
      summary.attempt = projected.checkedLabel;
    } else {
      summary.attempt = projected.message;
      if (summary.tone === "good") Object.assign(summary, { tone:projected.tone, title:projected.title, message:projected.message });
    }
  }
  el.backupStatusCard.dataset.level = health?.level || "";
  document.getElementById("latest-attempt").hidden = !health;
  document.getElementById("health-details").hidden = !health;
  if (health) {
    document.getElementById("latest-attempt").textContent = summary.attempt;
    document.getElementById("health-detail-copy").textContent = projected?.message || state.status.lastBackupMessage || summary.message;
  }

  el.backupStatusCard.classList.remove("status-good", "status-warning", "status-error");
  el.backupStatusCard.classList.add(`status-${summary.tone}`);
  if (el.versionStatusPill) {
    el.versionStatusPill.classList.remove("status-good", "status-warning", "status-error", "status-flashing");
    el.versionStatusPill.classList.add(`status-${summary.tone}`);
    if (summary.tone !== "good") {
      el.versionStatusPill.classList.add("status-flashing");
    }
  }
  if (el.versionStatusLight) {
    el.versionStatusLight.classList.remove("status-good", "status-warning", "status-error", "status-flashing");
    el.versionStatusLight.classList.add(`status-${summary.tone}`);
    if (summary.tone !== "good") {
      el.versionStatusLight.classList.add("status-flashing");
    }
  }
  el.protectionState.textContent = summary.title;
  el.protectionMessage.textContent = driveBlocked
    ? window.DataSafeBackupView.driveNoticeMessage(health, state.displayOffsets, notice, Boolean(state.activeOperation))
    : summary.message;
  if (projected && state.activeOperation) refreshBackupProgress();
  el.lastBackup.textContent = summary.last || formatDate(state.status.lastBackupAt);
  el.lastBackupDetail.textContent = el.lastBackup.textContent;
  renderOneDriveSetup();
  const snapshots = state.status.recentSnapshots || [];
  el.snapshotCount.textContent = String(snapshots.length);

  if (el.destinationHealthSummary) {
    el.destinationHealthSummary.textContent = state.config?.destination?.driveLetter
      ? `Using ${state.config.destination.driveLetter.replace(":", "")}:\\${state.config.destination.baseFolder || "DataSafe Backup"}`
      : "No backup location selected yet.";
  }
  if (el.destinationIntegritySummary) {
    const integrity = state.status.integrity || {};
    el.destinationIntegritySummary.textContent = integrity.summary || "Backup integrity has not been verified yet.";
    el.destinationIntegritySummary.classList.toggle("integrity-success", integrity.level === "success");
    el.destinationIntegritySummary.classList.toggle("integrity-error", integrity.level === "error");
  }

  renderRestoreSection();
  if (projected) {
    el.lastBackup.textContent = summary.last || projected.backupTimeLabel;
    el.lastBackupDetail.textContent = summary.last || projected.backupTimeLabel;
    el.snapshotCount.textContent = projected.countStatus || String(projected.snapshotCount);
    if (!window.onebiteDesktop) el.protectionMessage.textContent = "Preview: incremental actions require the installed Windows app.";
  }
  if (el.snapshotCountLabel) el.snapshotCountLabel.textContent = projected ? "Complete latest backups (this PC)" : "Snapshots kept";
  renderBetaControls();
}

function openSettingsDrawer(panelId = state.settingsActivePanelId || "automation-section") {
  updateSaveButton();
  setActiveSettingsPanel(panelId);
  el.settingsDrawer.hidden = false;
  document.body.classList.add("settings-open");
}

function closeSettingsDrawer() {
  if (scheduleEdit) {
    scheduleEdit = null;
    state.automaticKey = null;
    renderBetaControls();
    replacement("schedule").focus();
  }
  state.updateChannelDraft = state.config?.updates?.channel || "beta";
  state.appearanceDraftLogoDataUrl = state.config?.appearance?.headerLogoDataUrl || "";
  renderMeta();
  renderHeaderBranding();
  el.settingsDrawer.hidden = true;
  document.body.classList.remove("settings-open");
}

function setActiveSettingsPanel(nextPanelId) {
  const panelStage = el.settingsPanelStage;
  if (!panelStage) {
    return;
  }

  const panels = [...panelStage.querySelectorAll(".settings-page")];
  if (!panels.length) {
    return;
  }

  const resolvedPanelId = panels.some((panel) => panel.id === nextPanelId)
    ? nextPanelId
    : panels[0].id;

  state.settingsActivePanelId = resolvedPanelId;

  panels.forEach((panel) => {
    panel.classList.toggle("active", panel.id === resolvedPanelId);
  });

  el.settingsNav?.querySelectorAll(".settings-nav-button").forEach((button) => {
    const active = button.dataset.panelTarget === resolvedPanelId;
    button.classList.toggle("active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });

  panelStage.scrollTop = 0;
}

function initializeSettingsPanels() {
  const nav = el.settingsNav;
  const panelStage = el.settingsPanelStage;
  if (!nav || !panelStage) {
    return;
  }

  const panels = [...panelStage.querySelectorAll(".settings-page")];
  const buttons = [...nav.querySelectorAll(".settings-nav-button")];
  if (!panels.length || !buttons.length) {
    return;
  }

  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      setActiveSettingsPanel(button.dataset.panelTarget);
    });
  });

  setActiveSettingsPanel(state.settingsActivePanelId || "automation-section");
}

function renderSettingsSummary() {
  const { retention, schedule, preferences } = state.config;
  el.settingsRetentionSummary.textContent = isIncremental() ? "Unavailable in incremental beta" : retentionSummary(retention);

  if (!schedule.enabled) {
    el.settingsScheduleSummary.textContent = "Manual only";
    return;
  }

  const scheduleTime = formatTimeOfDay(schedule.time, preferences?.timeFormat);
  el.settingsScheduleSummary.textContent = schedule.frequency === "weekly"
    ? `Weekly on ${normalizeDayOfWeek(schedule.dayOfWeek)} at ${scheduleTime}`
    : `Daily at ${scheduleTime}`;
}

function renderScheduleControls() {
  if (!el.scheduleDayOfWeek || !el.scheduleFrequency) {
    return;
  }

  const weekly = el.scheduleFrequency.value === "weekly";
  el.scheduleDayOfWeek.disabled = !weekly;
  el.scheduleDayOfWeek.closest("label")?.classList.toggle("disabled-field", !weekly);
}

function restoreSupportNote(job) {
  if (!job) {
    return "Choose a snapshot and backup item to review restore support notes.";
  }

  if (job.sourceKind === "browser") {
    return "Browser restores usually work best when the browser is fully closed. On a fresh install, launch the browser once, close it, then restore the selected snapshot.";
  }

  if (job.sourceKind === "email") {
    if (job.emailApp === "thunderbird") {
      return "Thunderbird profile restores are usually reliable when Thunderbird is closed first. On a fresh install, launch Thunderbird once before restoring.";
    }

    if (job.emailApp === "outlook-pst") {
      return "Outlook PST data files can be restored, but account sign-in and profile reconnect steps may still be needed afterward. Close Outlook first.";
    }

    return "Email restores may need follow-up inside the mail app after files are copied back. Close the email app before restoring.";
  }

  return "A separate-folder restore never replaces current files. For an original-location restore, DataSafe first makes and verifies a rollback copy of the current files.";
}

function getSnapshotCatalogEntry(snapshotName) {
  return (state.status?.snapshotCatalog || []).find((snapshot) => snapshot.name === snapshotName) || null;
}

function getSnapshotRestoreJobs(snapshotName) {
  const snapshot = getSnapshotCatalogEntry(snapshotName);
  return Array.isArray(snapshot?.jobs) && snapshot.jobs.length
    ? snapshot.jobs
    : (state.config?.jobs || []);
}

function getSelectedRestoreJob() {
  const snapshotName = el.restoreSnapshotSelect?.value || "";
  const jobId = el.restoreJobSelect?.value || "";
  return getSnapshotRestoreJobs(snapshotName).find((job) => job.id === jobId) || null;
}

function renderRestoreSection() {
  if (!el.restoreSnapshotSelect || !el.restoreJobSelect) {
    return;
  }

  const legacyControls = document.getElementById("legacy-restore-controls");
  if (legacyControls) legacyControls.hidden = isIncremental();
  if (isIncremental()) {
    el.runRestore.disabled = true;
    el.restorePickTarget.disabled = true;
    el.restoreSnapshotSelect.disabled = true;
    el.restoreJobSelect.disabled = true;
    el.restoreSupportNote.textContent = "Legacy snapshot restore is separate from incremental recovery.";
    return;
  }

  const snapshots = state.status?.recentSnapshots || [];
  const currentSnapshot = el.restoreSnapshotSelect.value;
  const currentJobId = el.restoreJobSelect.value;

  el.restoreSnapshotSelect.innerHTML = "";
  if (!snapshots.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No snapshots available yet";
    el.restoreSnapshotSelect.appendChild(option);
    el.restoreSnapshotSelect.disabled = true;
  } else {
    snapshots.forEach((snapshot, index) => {
      const option = document.createElement("option");
      option.value = snapshot;
      option.textContent = formatSnapshotLabel(snapshot);
      if ((currentSnapshot && currentSnapshot === snapshot) || (!currentSnapshot && index === 0)) {
        option.selected = true;
      }
      el.restoreSnapshotSelect.appendChild(option);
    });
    el.restoreSnapshotSelect.disabled = false;
  }

  const selectedSnapshotName = el.restoreSnapshotSelect.value;
  const jobs = getSnapshotRestoreJobs(selectedSnapshotName);
  const snapshotCatalog = getSnapshotCatalogEntry(selectedSnapshotName);

  el.restoreJobSelect.innerHTML = "";
  if (!jobs.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = snapshotCatalog ? "No backup items were recorded in this snapshot" : "No backup items configured yet";
    el.restoreJobSelect.appendChild(option);
    el.restoreJobSelect.disabled = true;
  } else {
    jobs.forEach((job, index) => {
      const option = document.createElement("option");
      option.value = job.id;
      option.textContent = `${job.name} (${displayJobType(job)})`;
      if ((currentJobId && currentJobId === job.id) || (!currentJobId && index === 0)) {
        option.selected = true;
      }
      el.restoreJobSelect.appendChild(option);
    });
    el.restoreJobSelect.disabled = false;
  }

  const selectedJob = jobs.find((job) => job.id === el.restoreJobSelect.value) || jobs[0] || null;
  const configuredJob = (state.config?.jobs || []).find((job) => job.id === selectedJob?.id) || null;
  const originalModeOption = el.restoreModeSelect?.querySelector("option[value='original']");
  const originalRestoreUnavailable = Boolean(snapshotCatalog && (!selectedJob?.sourcePath || !configuredJob));
  if (originalModeOption) {
    originalModeOption.disabled = originalRestoreUnavailable;
  }
  if (originalRestoreUnavailable && el.restoreModeSelect?.value === "original") {
    el.restoreModeSelect.value = "alternate";
  }
  el.restoreSupportNote.textContent = originalRestoreUnavailable
    ? "This backup item is no longer configured on this PC, so DataSafe will restore it only to a separate folder."
    : restoreSupportNote(selectedJob);
  const usingAlternate = el.restoreModeSelect?.value === "alternate";
  el.restorePickTarget.disabled = !usingAlternate;
  el.restoreTargetSummary.textContent = usingAlternate
    ? (state.restoreTargetPath || "Choose a restore folder for the recovered files.")
    : "DataSafe will verify a safety copy before replacing any current files.";
  el.runRestore.disabled = !snapshots.length || !jobs.length || (usingAlternate && !state.restoreTargetPath);
}

function renderStorageAnalysis() {
  if (isIncremental()) {
    el.backupSizeEstimate.textContent = backupView().storageEstimate;
    el.destinationFreeSpace.textContent = "Not calculated for incremental beta";
    return;
  }
  if (!state.storage) {
    el.backupSizeEstimate.textContent = "Waiting for analysis";
    el.destinationFreeSpace.textContent = "Waiting for analysis";
    return;
  }

  el.backupSizeEstimate.textContent = formatBytes(state.storage.requiredBytes ?? state.storage.estimatedBytes);
  el.destinationFreeSpace.textContent = state.storage.freeBytes == null ? "Unavailable" : formatBytes(state.storage.freeBytes);
}

async function refreshStorageAnalysis() {
  if (isIncremental() || !window.onebiteDesktop?.analyzeStorage) {
    state.storage = null;
    renderStorageAnalysis();
    return;
  }

  el.backupSizeEstimate.textContent = "Calculating...";
  el.destinationFreeSpace.textContent = "Checking...";

  const payload = await request("/api/storage-analysis");
  state.storage = payload.storage || null;
  renderStorageAnalysis();
}

function isTermsAccepted(config) {
  return Boolean(
    config?.terms?.acceptedAt &&
    config?.terms?.acceptedVersion &&
    config?.terms?.acceptedVersion === config?.terms?.version
  );
}

function renderTermsGate() {
  const mustAccept = !isTermsAccepted(state.config) && !state.termsBypassedForSession;
  const allowInternalSkip = state.meta?.isPackaged === false;
  el.termsGate.hidden = !mustAccept;
  document.body.classList.toggle("terms-open", mustAccept);
  el.termsSkip.hidden = !allowInternalSkip;
  el.termsConfirm.checked = false;
  el.termsAccept.disabled = true;
}

function renderTermsReview() {
  if (el.settingsTermsCopy && el.termsCopy) {
    const termsParagraphs = [...el.termsCopy.children].map((paragraph) => paragraph.cloneNode(true));
    el.settingsTermsCopy.replaceChildren(...termsParagraphs);
  }

  if (!el.settingsTermsStatus) {
    return;
  }

  const terms = state.config?.terms || {};
  const version = terms.version || "Not recorded";
  if (!isTermsAccepted(state.config)) {
    el.settingsTermsStatus.textContent = `Version ${version} has not been accepted on this PC.`;
    return;
  }

  const acceptedLabel = window.DataSafeBackupView.formatDisplayTime(terms.acceptedAt, undefined, state.displayOffsets) || "an unknown date";
  el.settingsTermsStatus.textContent = `Version ${terms.acceptedVersion} accepted on ${acceptedLabel}.`;
}

function renderHeaderBranding() {
  const logoDataUrl = (state.appearanceDraftLogoDataUrl ?? state.config?.appearance?.headerLogoDataUrl) || "";
  const hasLogo = Boolean(logoDataUrl);

  if (el.headerCustomerLogo) {
    el.headerCustomerLogo.hidden = !hasLogo;
    if (hasLogo) {
      el.headerCustomerLogo.src = logoDataUrl;
    } else {
      el.headerCustomerLogo.removeAttribute("src");
    }
  }

  if (el.appearanceLogoPreview) {
    el.appearanceLogoPreview.hidden = !hasLogo;
    if (hasLogo) {
      el.appearanceLogoPreview.src = logoDataUrl;
    } else {
      el.appearanceLogoPreview.removeAttribute("src");
    }
  }

  if (el.appearanceLogoEmpty) {
    el.appearanceLogoEmpty.hidden = hasLogo;
  }

  if (el.appearanceLogoPreviewShell) {
    el.appearanceLogoPreviewShell.classList.toggle("is-empty", !hasLogo);
  }
}

let savedSettings = null;
let savingSettings = false;
const unconfirmedSettings = Symbol("unconfirmed settings");

function postConfigChange(url, config) {
  applicationScan?.invalidate();
  // A write can reach disk even if the response fails. Unlike initial load
  // (null), this must allow retries and never match a serialized draft.
  savedSettings = unconfirmedSettings;
  updateSaveButton();
  return request(url, { method: "POST", body: JSON.stringify(config) });
}

function updateSaveButton() {
  el.saveConfig.disabled = savedSettings === null || savingSettings || state.actionInFlight ||
    JSON.stringify(collectConfig()) === savedSettings;
}

function renderConfig({saved = false} = {}) {
  const { destination, retention, schedule, reminders, cloudCheck, updates, preferences, support, licensing } = state.config;
  state.updateChannelDraft = updates?.channel || "beta";
  state.appearanceDraftLogoDataUrl = state.config?.appearance?.headerLogoDataUrl || "";
  el.destinationMode.value = destination.mode;
  el.destinationDriveLetter.value = destination.driveLetter;
  el.destinationLabel.value = destination.label;
  el.destinationBaseFolder.value = destination.baseFolder;
  if (destination.selectedPath) {
    el.destinationPickedSummary.textContent = `Selected: ${destination.selectedPath}`;
  } else if (destination.driveLetter) {
    el.destinationPickedSummary.textContent = `Selected drive: ${destination.driveLetter.replace(":", "")}:`;
  } else {
    el.destinationPickedSummary.textContent = "No backup drive or folder selected yet.";
  }

  const managedFolderName = destination.baseFolder || "DataSafe Backup";
  el.destinationModeSummary.textContent = `DataSafe will create and maintain a ${managedFolderName} folder on the selected drive.`;

  if (el.useManagedFolder) {
    el.useManagedFolder.classList.add("choice-active");
  }
  if (el.useExistingFolder) {
    el.useExistingFolder.classList.remove("choice-active");
  }

  if (destination.driveLetter) {
    const summaryText = `Backups will be saved to: ${destination.driveLetter.replace(":", "")}:\\${managedFolderName}`;
    el.destinationFinalSummary.textContent = summaryText;
    if (el.destinationHealthSummary) {
      el.destinationHealthSummary.textContent = summaryText.replace("Backups will be saved to: ", "");
    }
  } else {
    el.destinationFinalSummary.textContent = "Backups will appear here once a destination is selected.";
    if (el.destinationHealthSummary) {
      el.destinationHealthSummary.textContent = "No backup location selected yet.";
    }
  }
  el.retentionDays.value = retention?.days ?? 1;
  el.retentionMonths.value = retention?.months ?? 0;
    el.retentionYears.value = retention?.years ?? 0;
    el.scheduleEnabled.checked = Boolean(schedule.enabled);
    el.scheduleFrequency.value = schedule.frequency;
    if (el.scheduleDayOfWeek) {
      el.scheduleDayOfWeek.value = normalizeDayOfWeek(schedule.dayOfWeek);
    }
    el.scheduleTime.value = schedule.time;
    renderScheduleControls();
  if (el.timeFormat) {
    el.timeFormat.value = preferences?.timeFormat || "12h";
  }
  el.remindersEnabled.checked = Boolean(reminders.enabled);
  el.reminderDays.value = reminders.staleDays;
  el.cloudCheckEnabled.checked = Boolean(cloudCheck.enabled);
  renderTermsReview();
  if (el.supportName) {
    el.supportName.value = support?.name || "";
  }
  if (el.supportPhone) {
    el.supportPhone.value = support?.phone || "";
  }
  if (el.supportEmail) {
    el.supportEmail.value = support?.email || "";
  }
  if (el.supportUrl) {
    el.supportUrl.value = support?.contactUrl || "";
  }
  if (el.licensingServiceUrl) {
    el.licensingServiceUrl.value = licensing?.serviceUrl || "";
  }
  if (el.licensingCustomerRef) {
    el.licensingCustomerRef.value = licensing?.customerReference || "";
  }
  if (el.licensingWarningDays) {
    el.licensingWarningDays.value = licensing?.renewalWarningDays ?? 30;
  }
  if (el.licensingGraceDays) {
    el.licensingGraceDays.value = licensing?.graceDays ?? 14;
  }
  if (el.licensingStatusCopy) {
    el.licensingStatusCopy.textContent = state.status?.licensing?.message || "Licensing is disabled while backup testing continues.";
  }
  renderHeaderBranding();
  if (el.receiveBetaUpdates) {
    el.receiveBetaUpdates.checked = (state.updateChannelDraft || "beta") === "beta";
  }
  renderJobs();
  renderSettingsSummary();
  renderRestoreSection();
  renderStorageAnalysis();
  renderMeta();
  renderTermsGate();
  renderBetaControls();
  // Compare the same normalized values Save submits. Repainting a draft
  // (e.g. after browsing for a drive) must not count as persisting it.
  if (saved) {
    applicationScan?.invalidate();
    savedSettings = JSON.stringify(collectConfig());
  }
  updateSaveButton();
}

function collectConfig() {
  return {
    ...state.config,
    destination: {
      ...state.config.destination,
      mode: el.destinationMode.value,
      driveLetter: el.destinationDriveLetter.value.trim(),
      label: el.destinationLabel.value.trim(),
      baseFolder: el.destinationBaseFolder.value.trim(),
      folderMode: "managed",
      selectedPath: state.config.destination.selectedPath || ""
    },
    retention: (() => {
      const days = Math.max(Number(el.retentionDays.value || 0), 0);
      const months = Math.max(Number(el.retentionMonths.value || 0), 0);
      const years = Math.max(Number(el.retentionYears.value || 0), 0);
      return (days + months + years) > 0
        ? { days, months, years }
        : { days: 1, months: 0, years: 0 };
    })(),
    retentionCount: undefined,
      schedule: {
        enabled: el.scheduleEnabled.checked,
        frequency: el.scheduleFrequency.value,
        dayOfWeek: normalizeDayOfWeek(el.scheduleDayOfWeek?.value),
        time: el.scheduleTime.value
      },
    preferences: {
      ...(state.config.preferences || {}),
      timeFormat: el.timeFormat?.value || "12h"
    },
    reminders: {
      enabled: el.remindersEnabled.checked,
      staleDays: Number(el.reminderDays.value || 7)
    },
    cloudCheck: {
      enabled: el.cloudCheckEnabled.checked
    },
    support: {
      name: el.supportName?.value.trim() || state.config.support?.name || state.config.businessName || "One Bite Technology",
      phone: el.supportPhone?.value.trim() || "",
      email: el.supportEmail?.value.trim() || "",
      contactUrl: el.supportUrl?.value.trim() || ""
    },
    appearance: {
      headerLogoDataUrl: state.appearanceDraftLogoDataUrl || ""
    },
    licensing: {
      enabled: false,
      planName: state.config.licensing?.planName || "Annual License",
      serviceUrl: el.licensingServiceUrl?.value.trim() || "",
      customerReference: el.licensingCustomerRef?.value.trim() || "",
      renewalWarningDays: Math.max(Number(el.licensingWarningDays?.value || 30) || 30, 1),
      graceDays: Math.max(Number(el.licensingGraceDays?.value || 14) || 14, 1)
    },
    updates: {
      channel: el.receiveBetaUpdates?.checked ? "beta" : "latest"
    },
    terms: {
      ...state.config.terms
    },
    jobs: state.config.jobs.map((job, index) => ({
      ...job,
      id: job.id || `job-${index + 1}`
    }))
  };
}

async function load() {
  const payload = await request("/api/state");
  state.config = normalizeConfig(payload.config);
  state.status = normalizeStatus(payload.status);
  state.meta = payload.meta || null;
  state.driveInsights = payload.driveInsights || null;
  applyBackupProjection(payload);
  state.updateChannelDraft = state.config?.updates?.channel || state.meta?.updateStatus?.channel || "beta";
  if (window.onebiteDesktop?.onUpdateStatus) {
    window.onebiteDesktop.onUpdateStatus((updateStatus) => {
      state.updateChannelDraft = updateStatus?.channel || state.updateChannelDraft;
      state.meta = {
        ...(state.meta || {}),
        version: state.meta?.version || "Unknown",
        updateStatus
      };
      renderMeta();
      maybeShowAutoUpdatePrompt();
    });
  }
  if (window.onebiteDesktop?.onBackupProgress) {
    window.onebiteDesktop.onBackupProgress(progress => receiveBackupProgress(progress).catch(() => {}));
  }
  if (window.onebiteDesktop?.onStatusChanged) {
    // Legacy status notifications have no destination identity. Treat them as
    // invalidations, not authoritative state for whichever set is now selected.
    window.onebiteDesktop.onStatusChanged(event => refreshBackupCatalog({
      force: event?.driveChanged === true && isIncremental()
    }).catch(() => {}));
  }
  renderConfig({saved:true});
  renderStatus();
  refreshStorageAnalysis().catch(() => {
    state.storage = null;
    renderStorageAnalysis();
  });
  maybeShowDriveInsightPrompt(true);
  setTimeout(() => {
    maybeShowInitialAutomationPrompt();
  }, 0);

  startBackgroundUpdateChecks();
}

function buildAutomationPrompt(config) {
  const parts = [];
  if (config?.schedule?.enabled) {
    const cadence = config.schedule.frequency === "weekly"
      ? `weekly backups on ${normalizeDayOfWeek(config.schedule.dayOfWeek)}`
      : "daily backups";
    parts.push(cadence);
  }
  if (config?.reminders?.enabled) {
    parts.push(`backup reminders after ${config.reminders.staleDays} day${Number(config.reminders.staleDays) === 1 ? "" : "s"}`);
  }

  const summary = parts.length
    ? `Install Windows Tasks so this PC can run ${parts.join(" and ")} automatically.`
    : "Install Windows Tasks so this PC can run backups and reminders automatically.";

  return {
    title: "Install Windows Tasks And Notifications?",
    message: summary,
    list: [
      "Manual backups work without Windows Tasks.",
      "Windows Tasks are needed for scheduled backups and reminder notifications.",
      "DataSafe will also catch missed backups after the user signs in, and after the PC starts when Windows allows it."
    ],
    secondaryAction: {
      label: "Install Now",
      onClick: async () => {
        closeResultModal();
        await invokeAction("/api/install-automation", { skipSave: true });
      }
    },
    closeLabel: "Later"
  };
}

function shouldOfferAutomationInstall() {
  return Boolean(
    window.onebiteDesktop &&
    !isIncremental() &&
    state.config &&
    state.status &&
    !state.status.automation?.installedAt &&
    (state.config.schedule?.enabled || state.config.reminders?.enabled)
  );
}

function maybeShowInitialAutomationPrompt() {
  if (
    state.initialAutomationPromptShown ||
    !shouldOfferAutomationInstall() ||
    !el.termsGate.hidden ||
    !el.resultModal.hidden
  ) {
    return;
  }

  state.initialAutomationPromptShown = true;
  showResultModal(buildAutomationPrompt(state.config));
}

function maybeHandleAutomationSaveResult(payload, showAutomationPrompt = true) {
  const automation = payload.automation || null;
  if (!showAutomationPrompt || !automation) {
    return;
  }

  if (automation.type === "offer-install") {
    showResultModal(buildAutomationPrompt(state.config));
    return;
  }

  if (automation.type === "updated") {
    const hasTaskWarning = /would not allow|could not update|contact One Bite Technology/i.test(automation.message || "");
    showResultModal({
      title: hasTaskWarning ? "Windows Tasks Updated With Notes" : "Windows Tasks Updated",
      message: summarizeActionMessage(automation.message || "Windows Tasks were refreshed to match the new schedule settings.")
    });
    return;
  }

  if (automation.type === "failed") {
    showResultModal({
      title: "Windows Tasks Need Attention",
      message: summarizeActionMessage(automation.message || "The saved schedule changed, but Windows Tasks could not be updated automatically.")
    });
  }
}

async function saveConfig(showAutomationPrompt = true, options = {}) {
  state.config = collectConfig();
  const issues = validateBackupPlan(state.config, {
    requireDestination: false
  });
  if (issues.length) {
    showBackupPlanIssues(issues);
    throw new Error("Backup setup needs attention.");
  }

  const payload = await postConfigChange("/api/config", state.config);
  state.config = normalizeConfig(payload.config);
  state.status = normalizeStatus(payload.status);
  state.meta = payload.meta || state.meta;
  state.driveInsights = payload.driveInsights || null;
  applyBackupProjection(payload);
  renderConfig({saved:true});
  renderStatus();
  await refreshStorageAnalysis().catch(() => {
    state.storage = null;
    renderStorageAnalysis();
  });
  closeSettingsDrawer();
  maybeHandleAutomationSaveResult(payload, showAutomationPrompt);
  if (!options.suppressDriveInsightPrompt) {
    maybeShowDriveInsightPrompt();
  }
}

async function acceptTerms() {
  state.config = collectConfig();
  state.config.terms = {
    version: "2026-03-16",
    acceptedAt: null,
    acceptedVersion: null,
    ...(state.config.terms || {})
  };
  state.config.terms.acceptedAt = new Date().toISOString();
  state.config.terms.acceptedVersion = state.config.terms.version;
  const payload = await postConfigChange("/api/config", state.config);
    state.config = normalizeConfig(payload.config);
    state.status = normalizeStatus(payload.status);
    state.meta = payload.meta || state.meta;
    applyBackupProjection(payload);
    renderConfig({saved:true});
    renderStatus();
    setTimeout(() => {
      maybeShowInitialAutomationPrompt();
    }, 0);
  }

async function invokeAction(path, options = {}) {
  if (state.actionInFlight) {
    return;
  }
  if (isIncremental() && (path === "/api/install-automation" || path === "/api/run-backup" && (!window.onebiteDesktop || !backupView().canManualBackup))) {
    renderStatus();
    return;
  }
  const actionDestinationId = state.config.destination.id;

  let needsSave = !options.skipSave;
  if (path === "/api/run-backup" && !options.skipSave) {
    const nextConfig = collectConfig();
    const issues = validateBackupPlan(nextConfig, {
      requireDestination: true
    });
    if (issues.length) {
      state.config = nextConfig;
      renderConfig();
      renderStatus();
      showBackupPlanIssues(issues);
      return;
    }
    // An unchanged incremental plan already exists on disk. Dispatch still
    // checks the drive and catalog; avoid a redundant save and storage scan.
    if (isIncremental() && !savingSettings && JSON.stringify(nextConfig) === savedSettings) {
      needsSave = false;
    }
  }

  const originalTitle = el.protectionState.textContent;
  const originalMessage = el.protectionMessage.textContent;
  const pendingMessage = path === "/api/run-backup" ? "Running backup..." : "Checking...";

  setActionButtonsDisabled(true);
  el.protectionState.textContent = "Working";
  el.protectionMessage.textContent = pendingMessage;

  if (path === "/api/run-backup") {
    state.backupTiming = {
      startedAt: Date.now()
    };
    state.backupProgress = {
      phase: "starting",
      percent: 2,
      detail: "Starting the backup process."
    };
    ensureBackupProgressTimer();
    showResultModal({
      title: "Backup In Progress",
      message: isIncremental() ? "Preparing your backup…" : "Copying files to the selected backup drive. This may take a while for large folders.",
      hideClose: true,
      progress: getBackupProgressView()
    });
  }

  try {
    if (needsSave) {
      await saveConfig(false);
    }
    const payload = await request(path, {
      method: "POST",
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    if (state.config.destination.id !== actionDestinationId) return;

    if (path === "/api/run-backup" && payload.requiresConfirmation) {
      stopBackupProgressTimer();
      state.backupProgress = null;
      state.backupTiming = null;
      state.status = normalizeStatus({
        ...state.status,
        destinationStatus: "Destination Not Recognized",
        lastBackupMessage: payload.message
      });
      renderStatus();
      showResultModal({
        title: "Check Backup Drive",
        message: payload.message,
        list: [
          "If this is the correct backup drive and you intentionally want to start a new backup set, continue.",
          "If not, cancel and reconnect the original drive before backing up."
        ],
        secondaryAction: {
          label: "Continue Anyway",
          onClick: async () => {
            closeResultModal();
            await invokeAction("/api/run-backup", {
              skipSave: true,
              body: {
                forceNewDestination: true
              }
            });
          }
        },
        closeLabel: "Cancel"
      });
      return;
    }

    if (path === "/api/install-automation" && payload.ok === false) {
      throw new Error(payload.message || "The Windows tasks could not be installed.");
    }
    state.status = normalizeStatus(payload.status);
    state.meta = payload.meta || state.meta;
    state.driveInsights = payload.driveInsights || null;
    if (path === "/api/run-backup" || payload.catalog) applyBackupProjection(payload);
    if (!isIncremental() && payload.health) state.health = payload.health;
    renderStatus();
    renderMeta();

    if (path === "/api/check-cloud") {
      renderOneDriveSetup(true);
      return;
    }

    if (path === "/api/install-automation") {
      const automationMessage = summarizeActionMessage(state.status.automation?.message || "Windows scheduled tasks were installed successfully.");
      const hasTaskWarning = /would not allow|could not update|contact One Bite Technology/i.test(state.status.automation?.message || "");
      showResultModal({
        title: hasTaskWarning ? "Windows Tasks Installed With Notes" : "Windows Tasks Ready",
        message: automationMessage,
        list: [
          "Scheduled backups can now run automatically using the saved schedule.",
          hasTaskWarning
            ? "Some helper reminders or catch-up checks may need One Bite Technology to reset the Windows task."
            : "Backup reminder checks can notify the user when backups have not run recently."
        ]
      });
      maybeShowDriveInsightPrompt();
      return;
    }

    if (path === "/api/run-backup") {
      stopBackupProgressTimer();
      state.backupProgress = null;
      state.backupTiming = null;
      if (isIncremental()) {
        const view = backupView();
        showResultModal({ title: view.title, message: view.unchanged ? view.message + " " + view.backupTimeLabel : view.message });
        if (view.unchanged) {
          const attempt = state.lastAttempt;
          refreshDialogDate = () => {
            const current = backupView();
            if (attempt === state.lastAttempt && current.unchanged) el.resultModalMessage.textContent = current.message + " " + current.backupTimeLabel;
          };
        }
        return;
      }
      const success = state.status.lastBackupResult === "success";
      const warning = state.status.lastBackupResult === "warning";
      showResultModal({
        title: success ? "Backup Complete" : warning ? "Backup Completed With Warnings" : "Backup Needs Attention",
        message: summarizeActionMessage(state.status.lastBackupMessage || "Backup finished."),
        list: (state.status.recentSnapshots || []).slice(0, 5).map((snapshot) => `Snapshot: ${snapshot}`)
      });
      maybeShowDriveInsightPrompt();
      return;
    }

    maybeShowDriveInsightPrompt();
  } catch (error) {
    if (state.config.destination.id !== actionDestinationId) return;
    if (path === "/api/check-cloud") {
      const prior = state.status.cloud;
      state.status.cloud = { outcome: "failed", previous: prior?.outcome === "failed" ? prior.previous : prior };
      renderOneDriveSetup(true);
      return;
    }
    el.backupStatusCard.classList.remove("status-good", "status-warning");
    el.backupStatusCard.classList.add("status-error");
    el.protectionState.textContent = "Action Failed";
    const diagnostic = String(error?.message || error || "");
    el.protectionMessage.textContent = path === "/api/run-backup" ? backupErrorSummary(diagnostic) : diagnostic;


    if (path === "/api/install-automation") {
      showResultModal({
        title: "Windows Tasks Need Attention",
        message: summarizeActionMessage(error.message || "The Windows tasks could not be installed.")
      });
    }

    if (path === "/api/run-backup") {
      stopBackupProgressTimer();
      state.backupProgress = null;
      state.backupTiming = null;
      showResultModal({ title: "Backup Needs Attention", message: el.protectionMessage.textContent, diagnostic });
    }
  } finally {
    if (path !== "/api/run-backup") {
      stopBackupProgressTimer();
    }

    setActionButtonsDisabled(false);

    if (el.protectionState.textContent === "Working") {
      el.protectionState.textContent = originalTitle;
      el.protectionMessage.textContent = originalMessage;
    }

    if (state.pendingUpdateVersion) {
      maybeShowAutoUpdatePrompt();
    }
  }
}

async function checkForUpdates() {
  const desiredChannel = el.receiveBetaUpdates?.checked ? "beta" : "latest";
  state.updateChannelDraft = desiredChannel;
  el.updateStatus.textContent = "Checking for updates...";
  const payload = await request("/api/check-updates", {
    method: "POST",
    body: JSON.stringify({
      updates: {
        channel: desiredChannel
      }
    })
  });
  state.meta = payload.meta || state.meta;
  renderMeta();
}

async function downloadUpdate() {
  if (!window.onebiteDesktop?.downloadUpdate) {
    return;
  }

  el.updateStatus.textContent = "Downloading update...";
  const payload = await window.onebiteDesktop.downloadUpdate();
  state.meta = payload.meta || state.meta;
  renderMeta();
}

async function installUpdate() {
  if (!window.onebiteDesktop?.installUpdate) {
    return;
  }

  el.updateStatus.textContent = "Installing update and restarting...";
  const payload = await window.onebiteDesktop.installUpdate();
  state.meta = payload.meta || state.meta;
  renderMeta();
}

async function openLogsFolder() {
  if (!window.onebiteDesktop?.openLogsFolder) {
    showResultModal({
      title: "Logs Folder",
      message: "Log access is available in the installed desktop app."
    });
    return;
  }

  const payload = await window.onebiteDesktop.openLogsFolder();
  showResultModal({
    title: payload.ok ? "Logs Folder Opened" : "Logs Folder",
    message: payload.message || "The logs folder could not be opened."
  });
}

async function browseDestinationFolder() {
  if (!window.onebiteDesktop?.pickDestinationFolder) {
    el.destinationPickedSummary.textContent = "Destination browsing is available in the installed desktop app.";
    return;
  }

  const selected = await window.onebiteDesktop.pickDestinationFolder();
  if (!selected) {
    return;
  }

  state.config.destination.selectedPath = selected.displayPath;
  state.config.destination.mode = "driveLetter";
  state.config.destination.driveLetter = selected.driveLetter;
  state.config.destination.label = "";
  state.config.destination.folderMode = "managed";
  el.destinationMode.value = "driveLetter";
  el.destinationDriveLetter.value = selected.driveLetter;
  el.destinationLabel.value = "";
  state.config.destination.baseFolder = "DataSafe Backup";
  el.destinationBaseFolder.value = "DataSafe Backup";
  renderConfig();
}

async function chooseRestoreTargetFolder() {
  if (!window.onebiteDesktop?.pickDestinationFolder) {
    showResultModal({
      title: "Restore Folder",
      message: "Choosing a restore folder is available in the installed desktop app."
    });
    return;
  }

  const selected = await window.onebiteDesktop.pickDestinationFolder();
  if (!selected) {
    return;
  }

  state.restoreTargetPath = selected.displayPath || "";
  renderRestoreSection();
}

async function performRestore() {
  if (isIncremental()) return;
  const snapshotName = el.restoreSnapshotSelect?.value || "";
  const jobId = el.restoreJobSelect?.value || "";
  const mode = el.restoreModeSelect?.value || "alternate";

  if (!snapshotName || !jobId) {
    showResultModal({
      title: "Restore",
      message: "Choose both a snapshot and a backup item before restoring."
    });
    return;
  }

  if (mode === "alternate" && !state.restoreTargetPath) {
    showResultModal({
      title: "Restore Folder Needed",
      message: "Choose a restore folder before restoring to another location."
    });
    return;
  }

  showResultModal({
    title: "Restore In Progress",
    message: "Copying the selected snapshot back to the PC. This can take a little while for large browser or email data folders.",
    hideClose: true,
    progress: {
      percent: 10,
      detail: "Preparing the restore request...",
      indeterminate: true
    }
  });

  try {
    const payload = await request("/api/restore-snapshot", {
      method: "POST",
      body: JSON.stringify({
        snapshotName,
        jobId,
        mode,
        targetPath: mode === "alternate" ? state.restoreTargetPath : ""
      })
    });

    state.meta = payload.meta || state.meta;
    renderMeta();
    showResultModal({
      title: "Restore Complete",
      message: payload.message || "The selected snapshot was restored successfully.",
      list: payload.notes || []
    });
  } catch (error) {
    showResultModal({
      title: "Restore Needs Attention",
      message: summarizeActionMessage(error.message || "The selected snapshot could not be restored.")
    });
  }
}

async function runRestore() {
  if (isIncremental()) return;
  const selectedJob = getSelectedRestoreJob();
  const configuredJob = (state.config?.jobs || []).find((job) => job.id === selectedJob?.id) || null;
  const restoreMode = el.restoreModeSelect?.value || "alternate";
  const destinationCopy = restoreMode === "alternate"
    ? (state.restoreTargetPath || "the selected restore folder")
    : (configuredJob?.path || "the original location");

  const snapshotName = el.restoreSnapshotSelect?.value || "";
  const jobId = el.restoreJobSelect?.value || "";
  if (!snapshotName || !jobId) {
    showResultModal({
      title: "Restore",
      message: "Choose both a snapshot and a backup item before restoring."
    });
    return;
  }

  if (restoreMode === "alternate" && !state.restoreTargetPath) {
    showResultModal({
      title: "Restore Folder Needed",
      message: "Choose a restore folder before restoring to another location."
    });
    return;
  }

  showResultModal({
    title: "Checking Restore Safety",
    message: "DataSafe is verifying the snapshot and comparing it with the current files before anything is changed.",
    hideClose: true,
    progress: {
      percent: 10,
      detail: "Reading snapshot checksums and current file details...",
      indeterminate: true
    }
  });

  try {
    const payload = await request("/api/restore-plan", {
      method: "POST",
      body: JSON.stringify({
        snapshotName,
        jobId,
        mode: restoreMode,
        targetPath: restoreMode === "alternate" ? state.restoreTargetPath : ""
      })
    });
    const plan = payload.plan || {};
    state.meta = payload.meta || state.meta;
    renderMeta();

    if (restoreMode === "original") {
      const conflictCopy = Number(plan.conflictingFiles || 0) === 1 ? "file differs" : "files differ";
      const currentNewerCopy = Number(plan.newerCurrentFiles || 0) === 1 ? "current file is newer" : "current files are newer";
      const list = [
        `${Number(plan.sourceFiles || 0).toLocaleString()} files in the selected snapshot`,
        `${Number(plan.conflictingFiles || 0).toLocaleString()} ${conflictCopy} from the current copy`,
        `${Number(plan.newerCurrentFiles || 0).toLocaleString()} ${currentNewerCopy}`,
        plan.safetyCopyRequired
          ? `Safety copy size: ${formatBytes(Number(plan.safetyCopyBytes || 0))}`
          : "No current files were found, so no safety copy is needed.",
        "If the restore fails, DataSafe will automatically put the safety copy back."
      ];

      if (plan.safetyCopyRequired && !plan.enoughSpaceForSafetyCopy) {
        showResultModal({
          title: "More Backup Drive Space Needed",
          message: "DataSafe will not replace current files until there is enough room to make a verified safety copy first.",
          list,
          closeLabel: "Close"
        });
        return;
      }

      showResultModal({
        title: "Restore Plan Ready",
        message: `DataSafe can restore ${selectedJob?.name || "this backup item"} to ${destinationCopy} with rollback protection.`,
        list,
        secondaryAction: {
          label: plan.safetyCopyRequired ? "Create Safety Copy and Restore" : "Restore Now",
          onClick: performRestore
        },
        closeLabel: "Cancel"
      });
      return;
    }

    showResultModal({
      title: "Restore Plan Ready",
      message: `DataSafe will restore ${selectedJob?.name || "the selected backup item"} into a new folder without replacing files in ${destinationCopy}.`,
      list: [
        `${Number(plan.sourceFiles || 0).toLocaleString()} files will be restored`,
        `New folder: ${plan.targetPath || destinationCopy}`,
        "If the copy fails, DataSafe will remove the incomplete restore folder."
      ],
      secondaryAction: {
        label: "Restore Now",
        onClick: performRestore
      },
      closeLabel: "Cancel"
    });
  } catch (error) {
    showResultModal({
      title: "Restore Cannot Continue",
      message: summarizeActionMessage(error.message || "DataSafe could not verify a safe restore plan.")
    });
  }
}

async function uploadHeaderLogo() {
  if (!window.onebiteDesktop?.pickBrandingLogo) {
    showResultModal({
      title: "Logo Upload",
      message: "Logo upload is available in the installed desktop app."
    });
    return;
  }

  const result = await window.onebiteDesktop.pickBrandingLogo();
  if (!result) {
    return;
  }

  state.appearanceDraftLogoDataUrl = result.dataUrl || "";
  renderHeaderBranding();
  updateSaveButton();
}

function clearHeaderLogo() {
  state.appearanceDraftLogoDataUrl = "";
  renderHeaderBranding();
  updateSaveButton();
}

el.settingsDrawer.addEventListener("input", updateSaveButton);
el.settingsDrawer.addEventListener("change", updateSaveButton);
el.jobsList.addEventListener("input", updateSaveButton);
el.saveConfig.addEventListener("click", async () => {
  if (el.saveConfig.disabled) return;
  savingSettings = true;
  updateSaveButton();
  try {
    await saveConfig();
  } finally {
    savingSettings = false;
    updateSaveButton();
  }
});
automatic("frequency").addEventListener("change", renderBetaControls);
automatic("review").addEventListener("click", () => scheduleEdit ? decideSchedule("edit") : automaticAction(reviewAutomatic));
automatic("off").addEventListener("click", () => automaticAction(() => window.onebiteDesktop.disableAutomatic()));
document.getElementById("health-help").addEventListener("click", openHealthHelp);
window.onebiteDesktop?.onHealthGuide?.(() => {
  if (state.config) closeSettingsDrawer();
  el.backupStatusCard.tabIndex = -1;
  el.backupStatusCard.focus();
});
el.betaConfirmManual?.addEventListener("change", renderBetaControls);
el.betaConfirmLimitations?.addEventListener("change", renderBetaControls);
el.enrollIncremental?.addEventListener("click", () => enrollIncrementalTest().catch(error => {
  const diagnostic = String(error?.message || error || "");
  showResultModal({ title: "Incremental Setup Needs Attention", message: backupErrorSummary(diagnostic, true), diagnostic });
}));
el.refreshBackups?.addEventListener("click", () => refreshBackupCatalog().catch(error => showResultModal({ title: "History Needs Attention", message: error.message })));
el.knownDestinationSelect?.addEventListener("change", () => switchPrimaryDestination(el.knownDestinationSelect.value).catch(error => showResultModal({ title: "Destination Needs Attention", message: error.message })));
el.runBackup.addEventListener("click", () => {
  invokeAction("/api/run-backup").catch((error) => {
    el.protectionState.textContent = "Action Failed";
    el.protectionMessage.textContent = error.message;
  });
});
function checkOneDriveSetup() {
  return invokeAction("/api/check-cloud", { skipSave: true });
}

async function openOneDrive() {
  try {
    if ((await window.onebiteDesktop.openOneDrive())?.ok) return;
  } catch {
    // Shell failures may contain local paths. Do not display their details.
  }
  showResultModal({ title: "Could not open OneDrive", message: "Try the Windows Start menu or get help." });
}

function renderOneDriveSetup(dialog = false) {
  const cloud = state.status.cloud;
  const { title, message, checkedLabel, action, tone } = window.DataSafeBackupView.projectOneDriveSetup(cloud, Date.now(), state.displayOffsets);
  const canOpen = Boolean(checkedLabel && tone !== "error" && cloud.installation !== "absent" && window.onebiteDesktop?.openOneDrive);
  el.cloudHealthLabel.textContent = title;
  el.cloudSummary.textContent = message;
  el.cloudSummary.classList.toggle("warning-copy", tone === "warning");
  el.cloudSummary.classList.toggle("error-copy", tone === "error");
  el.cloudHealthIndicator.className = "health-indicator health-indicator-" + (tone === "warning" ? "error" : tone);
  el.cloudChecked.textContent = checkedLabel;
  el.cloudChecked.hidden = !checkedLabel;
  el.cloudAction.textContent = action;
  el.cloudOpen.hidden = !canOpen;
  if (dialog) {
    showResultModal({
      title, message, list: [checkedLabel, action].filter(Boolean),
      secondaryAction: tone === "error" || tone === "neutral"
        ? { label: "Retry", onClick: () => { closeResultModal(); return checkOneDriveSetup(); } }
        : canOpen ? { label: "Open OneDrive", onClick: openOneDrive } : null
    });
    if (checkedLabel) refreshDialogDate = () => {
      if (cloud === state.status.cloud) el.resultModalList.children[0].textContent = el.cloudChecked.textContent;
    };
  }
}

el.runCloudCheck.addEventListener("click", checkOneDriveSetup);
el.cloudOpen.addEventListener("click", openOneDrive);
document.getElementById("cloud-help").addEventListener("click", openHealthHelp);
el.installAutomation.addEventListener("click", () => {
  invokeAction("/api/install-automation").catch((error) => {
    el.protectionState.textContent = "Action Failed";
    el.protectionMessage.textContent = error.message;
  });
});
el.checkUpdates.addEventListener("click", () => {
    checkForUpdates().catch((error) => {
      el.updateStatus.textContent = error.message;
    });
  });
el.scheduleFrequency.addEventListener("change", () => {
  renderScheduleControls();
  state.config = collectConfig();
  renderSettingsSummary();
});
if (el.scheduleDayOfWeek) {
  el.scheduleDayOfWeek.addEventListener("change", () => {
    state.config = collectConfig();
    renderSettingsSummary();
  });
}
if (el.receiveBetaUpdates) {
  el.receiveBetaUpdates.addEventListener("change", () => {
    const desiredChannel = el.receiveBetaUpdates.checked ? "beta" : "latest";
    state.updateChannelDraft = desiredChannel;
    state.notifiedUpdateVersion = null;
    state.pendingUpdateVersion = null;
    state.meta = {
      ...(state.meta || {}),
      updateStatus: {
        ...(state.meta?.updateStatus || {}),
        supported: Boolean(window.onebiteDesktop && state.meta?.updateStatus?.supported),
        channel: desiredChannel,
        checkedAt: null,
        message: desiredChannel === "beta"
          ? "Check for updates to look for new beta and test releases."
          : "Check for updates to look for new stable releases.",
        updateAvailable: false,
        availableVersion: null,
        downloading: false,
        downloaded: false,
        downloadProgress: null
      }
    };
    renderMeta();
  });
}
el.openLogsFolder.addEventListener("click", () => {
  openLogsFolder().catch((error) => {
    showResultModal({
      title: "Logs Folder",
      message: error.message
    });
  });
});
if (el.appearanceUploadLogo) {
  el.appearanceUploadLogo.addEventListener("click", () => {
    uploadHeaderLogo().catch((error) => {
      showResultModal({
        title: "Logo Upload",
        message: error.message
      });
    });
  });
}
if (el.appearanceClearLogo) {
  el.appearanceClearLogo.addEventListener("click", clearHeaderLogo);
}
el.downloadUpdate.addEventListener("click", () => {
  downloadUpdate().catch((error) => {
    el.updateStatus.textContent = error.message;
  });
});
el.installUpdate.addEventListener("click", () => {
  installUpdate().catch((error) => {
    el.updateStatus.textContent = error.message;
  });
});
el.reportIssue.addEventListener("click", openHealthHelp);
el.resultModalClose.addEventListener("click", closeResultModal);
const handleBrowseDestination = () => {
  browseDestinationFolder().catch((error) => {
    el.protectionState.textContent = "Unavailable";
    el.protectionMessage.textContent = error.message;
  });
};
el.browseDestination.addEventListener("click", handleBrowseDestination);
if (el.manageDestination) {
  el.manageDestination.addEventListener("click", handleBrowseDestination);
}
el.openSettings.addEventListener("click", () => {
  openSettingsDrawer();
});
const applicationScan = window.ApplicationScanView?.mount({
  root: document, api: window.onebiteDesktop, onHelp: openHealthHelp
});
const recovery = window.onebiteDesktop?.chooseRecoveryDrive
  ? window.createRecoveryView({document, desktop: window.onebiteDesktop, getHelp: openHealthHelp})
  : null;
const settingsRecovery = document.getElementById("settings-recovery");
settingsRecovery.hidden = !recovery;
settingsRecovery.addEventListener("click", () => recovery?.open());
el.openRestore.addEventListener("click", () => recovery ? recovery.open() : openSettingsDrawer("restore-section"));
el.closeSettings.addEventListener("click", closeSettingsDrawer);
el.settingsDrawer.querySelector(".settings-backdrop")?.addEventListener("click", closeSettingsDrawer);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !supportDialog.open && !document.getElementById("recovery-dialog").open && !el.settingsDrawer.hidden) {
    closeSettingsDrawer();
  }
});
el.addJob.addEventListener("click", openAddItemModal);
el.detectUserFolders.addEventListener("click", () => {
  detectUserFolders().catch((error) => {
    showResultModal({
      title: "User Folder Detection",
      message: error.message
    });
  });
});
el.detectBrowsers.addEventListener("click", () => {
  detectBrowsers().catch((error) => {
    showResultModal({
      title: "Browser Detection",
      message: error.message
    });
  });
});
el.detectEmailData.addEventListener("click", () => {
  detectEmailData().catch((error) => {
    showResultModal({
      title: "Email Detection",
      message: error.message
    });
  });
});
el.browserModalClose.addEventListener("click", closeBrowserModal);
el.browserModalApply.addEventListener("click", addDetectedBrowserJobs);
el.emailModalClose.addEventListener("click", closeEmailModal);
el.emailModalApply.addEventListener("click", addDetectedEmailJobs);
el.userFolderModalClose.addEventListener("click", closeUserFolderModal);
el.userFolderModalApply.addEventListener("click", addDetectedUserFolderJobs);
el.addItemChooseFolder.addEventListener("click", () => {
  chooseItemForAdd("folder").catch((error) => {
    showResultModal({
      title: "Choose Folder",
      message: error.message
    });
  });
});
el.addItemChooseFile.addEventListener("click", () => {
  chooseItemForAdd("file").catch((error) => {
    showResultModal({
      title: "Choose File",
      message: error.message
    });
  });
});
el.addItemModalClose.addEventListener("click", closeAddItemModal);
el.addItemModalApply.addEventListener("click", addSelectedItemFromModal);
if (el.restoreSnapshotSelect) {
  el.restoreSnapshotSelect.addEventListener("change", renderRestoreSection);
}
if (el.restoreJobSelect) {
  el.restoreJobSelect.addEventListener("change", renderRestoreSection);
}
if (el.restoreModeSelect) {
  el.restoreModeSelect.addEventListener("change", renderRestoreSection);
}
if (el.restorePickTarget) {
  el.restorePickTarget.addEventListener("click", () => {
    chooseRestoreTargetFolder().catch((error) => {
      showResultModal({
        title: "Restore Folder",
        message: error.message
      });
    });
  });
}
if (el.runRestore) {
  el.runRestore.addEventListener("click", () => {
    runRestore().catch((error) => {
      showResultModal({
        title: "Restore Needs Attention",
        message: error.message
      });
    });
  });
}
el.termsConfirm.addEventListener("change", () => {
  el.termsAccept.disabled = !el.termsConfirm.checked;
});
el.termsAccept.addEventListener("click", () => {
  acceptTerms().catch((error) => {
    el.protectionState.textContent = "Unavailable";
    el.protectionMessage.textContent = error.message;
  });
});
el.termsSkip.addEventListener("click", () => {
  if (state.meta?.isPackaged !== false) {
    return;
  }
  state.termsBypassedForSession = true;
  renderTermsGate();
});

initializeSettingsPanels();

load().catch((error) => {
  el.protectionState.textContent = "Unavailable";
  el.protectionMessage.textContent = error.message;
});
