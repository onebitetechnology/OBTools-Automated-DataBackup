const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, shell, powerMonitor } = require("electron");
const { createBackupController } = require("./backup-controller");
const { assessHealth, legacyStatusMatches } = require("./backup-health");
const { automationStore, healthTasks, serializeReader, startHealthRuntime, createAlerts } = require("./health-runtime");
const crypto = require("crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const fs = require("fs");
const os = require("os");
const {createCustomerCare, contactsFor} = require('./customer-care');
const path = require("path");
const { spawn } = require("child_process");
const { inspectSnapshotsAtBaseRoot } = require("./backup-safety");
const { getBackupFormat, normalizeBackupDestination } = require("./backup-format");
const { createBackupCatalogReader } = require("./backup-catalog");
const { createBackupService } = require("./backup-service");

function mimeTypeForExtension(extension) {
  switch (String(extension || "").toLowerCase()) {
    case ".png":
      return "image/png";
    case ".svg":
      return "image/svg+xml";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

const APP_ROOT = __dirname;
const RESOURCE_ROOT = app.isPackaged ? process.resourcesPath : APP_ROOT;
const DEFAULT_DATA_DIR = path.join(RESOURCE_ROOT, "data");
const WINDOWS_DIR = path.join(RESOURCE_ROOT, "windows");
const SHELL_WORK_DIR = RESOURCE_ROOT;
const DESTINATION_MARKER_FILE = ".datasafe-backup.json";
let mainWindow = null;
let tray = null;
let isQuitting = false;
let lastTrayNotificationSignature = null;
let pendingTrayNotification = null;
let lastExternalStatusSignature = null;
let statusWatchTimer = null;
let currentUpdateChannel = null;
let updateStatus = {
  supported: app.isPackaged && process.platform === "win32",
  channel: "beta",
  checkedAt: null,
  message: app.isPackaged && process.platform === "win32"
    ? "Check for updates to look for new internal beta releases."
    : "Update checks are only available in the installed Windows app.",
  updateAvailable: false,
  availableVersion: null,
  downloading: false,
  downloaded: false,
  downloadProgress: null
};
let autoUpdater = null;
let autoUpdaterConfigured = false;

if (process.platform === "win32") {
  app.setAppUserModelId("ca.onebitetechnology.backupcompanion");
  if (app.isPackaged) {
    // Keep Action Center's activator identity stable across process exits.
    app.setToastActivatorCLSID?.("{1B15A55D-C65E-4D4A-8F1B-DB4D2122285C}");
  }
}

function publishUpdateStatus() {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send("updates:status", updateStatus);
    }
  }
}

function publishBackupProgress(progress) {
  if (!progress?.timing) {
    writeRuntimeLog(`Backup progress: phase=${progress?.phase || "unknown"} percent=${progress?.percent ?? "?"} job=${progress?.jobName || ""} detail=${progress?.detail || ""}`);
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send("backup:progress", progress);
    }
  }
}

function writeLauncherLog(message) {
  try {
    const logRoot = app.isReady() ? app.getPath("userData") : os.tmpdir();
    const logPath = path.join(logRoot, "obtools-launcher.log");
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`, "utf8");
  } catch (_error) {
    // Logging should never crash the app.
  }
}

function runtimeLogPath() {
  const logRoot = app.isReady() ? app.getPath("userData") : os.tmpdir();
  return path.join(logRoot, "obtools-runtime.log");
}

function launcherLogPath() {
  const logRoot = app.isReady() ? app.getPath("userData") : os.tmpdir();
  return path.join(logRoot, "obtools-launcher.log");
}

function writeRuntimeLog(message) {
  try {
    const logPath = runtimeLogPath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`, "utf8");
  } catch (_error) {
    // Logging should never crash the app.
  }
}

function appIconPath() {
  return path.join(APP_ROOT, "assets", "datasafe-mark.png");
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }

  mainWindow.show();
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();
}

app.disableHardwareAcceleration();
writeLauncherLog("Process starting. Hardware acceleration disabled.");

let readyLogged = false;

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  return JSON.parse(raw);
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  if (filePath === dataPaths().configPath) applicationScan.cancel();
}

function defaultUpdateChannelForVersion(version = app.getVersion()) {
  return /-beta/i.test(String(version || "")) ? "beta" : "latest";
}

function sanitizeUpdateChannel(value, fallbackVersion = app.getVersion()) {
  if (value === "latest") {
    return "latest";
  }

  if (value === "beta") {
    return "beta";
  }

  return defaultUpdateChannelForVersion(fallbackVersion);
}

function normalizeDestinationRecord(record = {}, fallbackBaseFolder = "DataSafe Backup", installId = "") {
  const normalizedBaseFolder = record.baseFolder === "One Bite Backups" || record.baseFolder === "OB Tools Backup" || !record.baseFolder
    ? fallbackBaseFolder
    : record.baseFolder;

  return normalizeBackupDestination({
    id: String(record.id || crypto.randomUUID()),
    installId: String(record.installId || installId || ""),
    mode: String(record.mode || "driveLetter"),
    driveLetter: String(record.driveLetter || "").trim(),
    baseFolder: String(normalizedBaseFolder || fallbackBaseFolder).trim(),
    folderMode: "managed",
    selectedPath: String(record.selectedPath || "").trim(),
    label: String(record.label || "").trim(),
    lastSeenAt: record.lastSeenAt || null,
    lastSnapshotAt: record.lastSnapshotAt || null,
    lastSnapshotName: record.lastSnapshotName || null,
    ...Object.fromEntries(['backupFormatVersion', 'volumeUniqueId', 'manualBetaConfirmedAt']
      .filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]))
  });
}

function normalizeKnownDestinations(entries = [], currentDestination = null, installId = "") {
  const fallbackBaseFolder = currentDestination?.baseFolder || "DataSafe Backup";
  const records = [];
  const seenKeys = new Set();
  const pushRecord = (value) => {
    const record = normalizeDestinationRecord(value, fallbackBaseFolder, installId);
    if (!record.driveLetter) {
      return;
    }

    const dedupeKey = `${record.id}::${record.driveLetter.toUpperCase()}::${record.baseFolder.toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) {
      return;
    }

    seenKeys.add(dedupeKey);
    records.push(record);
  };

  entries.forEach(pushRecord);
  if (currentDestination?.driveLetter) {
    pushRecord({
      ...currentDestination,
      installId: currentDestination.installId || installId
    });
  }

  return records;
}

function commonFolderNameForJob(job = {}) {
  const normalizedPath = String(job.path || "").trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const currentProfile = normalizePathKey(process.env.USERPROFILE || "");
  const isCurrentProfilePath = currentProfile && normalizedPath.startsWith(`${currentProfile}\\`);

  if (normalizedPath === "%userprofile%\\desktop" || (isCurrentProfilePath && normalizedPath.endsWith("\\desktop"))) {
    return "Desktop";
  }

  if (normalizedPath === "%userprofile%\\documents" || (isCurrentProfilePath && normalizedPath.endsWith("\\documents"))) {
    return "Documents";
  }

  if (normalizedPath === "%userprofile%\\pictures" || (isCurrentProfilePath && normalizedPath.endsWith("\\pictures"))) {
    return "Pictures";
  }

  return null;
}

function knownFolderNameForCommonFolder(folderName) {
  switch (folderName) {
    case "Desktop":
      return "Desktop";
    case "Documents":
      return "MyDocuments";
    case "Pictures":
      return "MyPictures";
    default:
      return null;
  }
}

function normalizeBackupJobs(jobs = []) {
  return jobs.map((job) => {
    const commonFolderName = commonFolderNameForJob(job);
    if (!commonFolderName) {
      return job;
    }

    const knownFolderName = knownFolderNameForCommonFolder(commonFolderName);
    const publicFolderName = job.includePublicFolder || commonFolderName;
    const includePublicFolder = fs.existsSync(publicFolderPath(publicFolderName));
    return {
      ...job,
      windowsKnownFolder: job.windowsKnownFolder || knownFolderName || undefined,
      includePublicFolder: includePublicFolder ? publicFolderName : undefined,
      includePublicDesktop: commonFolderName === "Desktop" && includePublicFolder ? true : undefined
    };
  });
}

function publicFolderPath(folderName) {
  const publicRoot = process.env.PUBLIC || path.join(process.env.SystemDrive || "C:", "Users", "Public");
  return path.join(publicRoot, folderName);
}

function normalizePathKey(value) {
  return String(value || "").trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function knownFolderPath(job = {}, fallbackPath = "") {
  const knownFolder = String(job.windowsKnownFolder || "").trim();
  if (!knownFolder) {
    return fallbackPath;
  }

  const electronPathName = {
    Desktop: "desktop",
    MyDocuments: "documents",
    MyPictures: "pictures"
  }[knownFolder];

  if (!electronPathName) {
    return fallbackPath;
  }

  try {
    const resolvedPath = app.getPath(electronPathName);
    // Some Windows profiles report the optional Public Desktop even when it does not exist.
    return resolvedPath && fs.existsSync(resolvedPath) ? resolvedPath : fallbackPath;
  } catch (_error) {
    return fallbackPath;
  }
}

function additionalBackupJobPaths(job = {}, primaryPath = "") {
  const publicFolderName = job.includePublicFolder || (job.includePublicDesktop ? "Desktop" : "");
  if (!publicFolderName) {
    return [];
  }

  const publicPath = publicFolderPath(publicFolderName);
  const primaryKey = normalizePathKey(primaryPath || job.path);
  const publicKey = normalizePathKey(publicPath);
  return publicKey && publicKey !== primaryKey ? [publicPath] : [];
}

function normalizeConfigForMain(config) {
  const existingDestination = config?.destination || {};
  const normalizedBaseFolder = existingDestination.baseFolder === "One Bite Backups" || existingDestination.baseFolder === "OB Tools Backup" || !existingDestination.baseFolder
    ? "DataSafe Backup"
    : existingDestination.baseFolder;
  const installId = config?.installId || crypto.randomUUID();
  const retentionSource = config?.retention || {};
  const legacyCount = Number(config?.retentionCount || 0);
  const normalizedRetention = {
    days: Math.max(Number(retentionSource.days ?? legacyCount ?? 3) || 0, 0),
    months: Math.max(Number(retentionSource.months ?? 0) || 0, 0),
    years: Math.max(Number(retentionSource.years ?? 0) || 0, 0)
  };

  if ((normalizedRetention.days + normalizedRetention.months + normalizedRetention.years) <= 0) {
    normalizedRetention.days = 1;
  }

  const normalizedSupport = contactsFor(config?.support);

  const normalizedLicensing = {
    enabled: false,
    planName: String(config?.licensing?.planName || "Annual License").trim(),
    serviceUrl: String(config?.licensing?.serviceUrl || "").trim(),
    customerReference: String(config?.licensing?.customerReference || "").trim(),
    renewalWarningDays: Math.max(Number(config?.licensing?.renewalWarningDays ?? 30) || 30, 1),
    graceDays: Math.max(Number(config?.licensing?.graceDays ?? 14) || 14, 1)
  };

  return {
    ...config,
    installId,
    businessName: config?.businessName || "One Bite Technology",
    destination: normalizeDestinationRecord({
      ...existingDestination,
      id: existingDestination.id || crypto.randomUUID(),
      folderMode: "managed",
      baseFolder: normalizedBaseFolder
    }, normalizedBaseFolder, installId),
    schedule: {
      enabled: true,
      frequency: "weekly",
      time: "18:30",
      ...(config?.schedule || {}),
      dayOfWeek: normalizeDayOfWeek(config?.schedule?.dayOfWeek)
    },
    reminders: {
      enabled: true,
      staleDays: 7,
      ...(config?.reminders || {})
    },
    cloudCheck: {
      enabled: true,
      ...(config?.cloudCheck || {})
    },
    retention: normalizedRetention,
    support: normalizedSupport,
    appearance: {
      headerLogoDataUrl: String(config?.appearance?.headerLogoDataUrl || "").trim()
    },
    licensing: normalizedLicensing,
    retentionCount: undefined,
    updates: {
      channel: sanitizeUpdateChannel(config?.updates?.channel)
    },
    jobs: getBackupFormat(config) === 2 ? (config?.jobs || []) : normalizeBackupJobs(config?.jobs || []),
    knownDestinations: normalizeKnownDestinations(config?.knownDestinations || [], {
      ...existingDestination,
      id: existingDestination.id || crypto.randomUUID(),
      baseFolder: normalizedBaseFolder
    }, installId)
  };
}

function retentionSummary(retention = { days: 1, months: 0, years: 0 }) {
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

function normalizeDayOfWeek(value) {
  const validDays = new Set(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);
  return validDays.has(value) ? value : "Monday";
}

function summarizeUpdateError(error, channel = currentUpdateChannel || "beta") {
  const raw = String(error?.message || error || "").trim();

  if (/unable to find latest version on github/i.test(raw) || /cannot parse releases feed/i.test(raw)) {
    return channel === "beta"
      ? "No published beta release could be found right now. Try again after the next beta build is published."
      : "No public release is available yet. Turn beta updates back on if you want to receive internal test builds.";
  }

  if (/net::|network|timed out|econn|enotfound/i.test(raw)) {
    return "The app could not reach the update server. Check the internet connection and try again.";
  }

  return `Update check failed: ${raw}`;
}

function defaultStatus() {
  return {
    lastBackupAt: null,
    lastBackupResult: null,
    lastBackupMessage: "No backups have been run yet.",
    destinationStatus: "Unknown",
    recentSnapshots: [],
    snapshotCatalog: [],
    integrity: {
      checkedAt: null,
      level: "info",
      summary: "Backup integrity has not been verified yet.",
      snapshotName: null,
      filesChecked: 0
    },
    cloud: {
      checkedAt: null,
      summary: "Cloud check has not been run yet.",
      level: "info",
      recommendations: []
    },
    automation: {
      installedAt: null,
      message: "Windows automation has not been installed yet."
    },
    licensing: {
      enabled: false,
      state: "disabled",
      message: "Licensing is disabled while backup testing continues.",
      renewalDate: null,
      lastCheckedAt: null
    }
  };
}

function dataPaths() {
  const userDataDir = app.getPath("userData");
  return {
    userDataDir,
    configPath: path.join(userDataDir, "config.json"),
    statusPath: path.join(userDataDir, "status.json")
  };
}

function ensureDataFiles() {
  const { userDataDir, configPath, statusPath } = dataPaths();
  fs.mkdirSync(userDataDir, { recursive: true });

  if (!fs.existsSync(configPath)) {
    fs.copyFileSync(path.join(DEFAULT_DATA_DIR, "config.json"), configPath);
  }

  if (!fs.existsSync(statusPath)) {
    fs.copyFileSync(path.join(DEFAULT_DATA_DIR, "status.json"), statusPath);
  }

  const status = readJson(statusPath);
  if (
    (typeof status.lastBackupMessage === "string" && status.lastBackupMessage.startsWith("Preview mode:")) ||
    status.destinationStatus === "Preview Mode" ||
    (typeof status.cloud?.summary === "string" && status.cloud.summary.startsWith("Preview mode:")) ||
    (typeof status.automation?.message === "string" && status.automation.message.startsWith("Preview mode:"))
  ) {
    writeJson(statusPath, defaultStatus());
  }
}

function mergeStatus(patch) {
  const { statusPath } = dataPaths();
  const next = {
    ...readJson(statusPath),
    ...patch
  };
  writeJson(statusPath, next);
  lastExternalStatusSignature = statusSignature(next);
  return next;
}

function statusSignature(status) {
  try {
    return JSON.stringify(status || {});
  } catch (_error) {
    return "";
  }
}

function publicStatus({appBackups, baseline, legacyCleanAt, legacyDestinationId, ...status}) {
  const rememberedBackups = Object.entries(appBackups || {}).flatMap(([id, entry]) => {
    const clean = entry?.lastClean;
    if (clean?.destinationId !== id) return [];
    const { folderName, computerId, verifiedAt } = clean;
    return [{id, folderName, computerId, verifiedAt}];
  });
  return {...status, rememberedBackups};
}

function publishStatusChanged(status) {
  const payload = {
    status: publicStatus(status),
    meta: appMeta()
  };

  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send("status:changed", payload);
    }
  }
}

function readReconciledState({ writeChanges = false } = {}) {
  const { configPath, statusPath } = dataPaths();
  const rawConfig = readJson(configPath);
  let config = normalizeConfigForMain(rawConfig);
  const syncedDestinations = getBackupFormat(config) === 2
    ? { config, inspected: [] } : syncKnownDestinationsInConfig(config);
  config = syncedDestinations.config;

  if (writeChanges && JSON.stringify(rawConfig) !== JSON.stringify(config)) {
    writeJson(configPath, config);
  }

  const rawStatus = readJson(statusPath);
  const status = reconcileStatusWithDisk(config, rawStatus);
  if (writeChanges && JSON.stringify(rawStatus) !== JSON.stringify(status)) {
    writeJson(statusPath, status);
  }

  return {
    config,
    status,
    inspectedDestinations: syncedDestinations.inspected
  };
}

function syncExternalStatus({ notify = false, publish = false } = {}) {
  if (!app.isReady()) {
    return null;
  }

  try {
    const { status } = readReconciledState();
    const signature = statusSignature(status);
    if (signature === lastExternalStatusSignature) {
      return status;
    }

    lastExternalStatusSignature = signature;
    updateTrayStatus({ notify });
    if (publish) {
      publishStatusChanged(status);
    }
    return status;
  } catch (error) {
    writeLauncherLog(`Status watcher failed: ${error.message}`);
    return null;
  }
}

function startStatusWatcher() {
  if (statusWatchTimer || process.platform !== "win32") {
    return;
  }

  statusWatchTimer = setInterval(() => {
    syncExternalStatus({ notify: true, publish: true });
  }, 30000);

  if (typeof statusWatchTimer.unref === "function") {
    statusWatchTimer.unref();
  }
}

function appMeta() {
  return {
    computerName: process.env.COMPUTERNAME || os.hostname(),
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    updateStatus
  };
}

function automationSettingsChanged(previousConfig, nextConfig) {
  return Boolean(
    previousConfig?.schedule?.enabled !== nextConfig?.schedule?.enabled ||
    previousConfig?.schedule?.frequency !== nextConfig?.schedule?.frequency ||
    previousConfig?.schedule?.dayOfWeek !== nextConfig?.schedule?.dayOfWeek ||
    previousConfig?.schedule?.time !== nextConfig?.schedule?.time ||
    previousConfig?.reminders?.enabled !== nextConfig?.reminders?.enabled ||
    previousConfig?.reminders?.staleDays !== nextConfig?.reminders?.staleDays
  );
}

let trayHealth;
function traySelection(config) {
  return JSON.stringify([config.destination.id, config.destination.volumeUniqueId, config.jobs]);
}
function summarizeProtectionForTray(config, status) {
  if (getBackupFormat(config) === 2) {
    const attempt = status.appBackups?.[config.destination.id]?.lastAttempt;
    if (trayHealth?.selection === traySelection(config)) {
      const { summary, checked } = trayHealth;
      if (!checked) return summary;
      if (attempt?.operationId && attempt.operationId === checked.lastAttempt.operationId && attempt.outcome === 'verified-unchanged') {
        const view = require('./backup-view').projectBackupView({...checked, config, health:summary});
        if (view.unchanged) return {...summary, message:view.message + ' ' + view.backupTimeLabel};
        return summary;
      }
    }
    if (attempt && !['committed','verified-unchanged'].includes(attempt.outcome)) {
      return { level: 'warning', title: 'Backup needs attention', message: 'Cleanup or backup may be incomplete. Check incremental history in DataSafe.' };
    }
    return { level: 'info', title: 'Checking backup health', message: 'Refresh the incremental catalog in DataSafe.' };
  }
  const {title,action,issues,lastSuccessAt,level} = assessHealth({config, status, now:Date.now()});
  const staleDays = Math.max(Number(config?.reminders?.staleDays || 7) || 7, 1);
  if (level === 'info' && lastSuccessAt && Date.now() - Date.parse(lastSuccessAt) > staleDays * 86400000) {
    const advice = 'Check the backup drive and run a backup.';
    return {title:'Last backup is over ' + staleDays + ' days old', action:advice, message:advice,
      level:'warning', issues, lastSuccessAt};
  }
  return {title, action, message:action, issues, lastSuccessAt, level: level === 'info' ? 'good' : level};
}

function contactSupportFromTray() {
  openGuidance('support:show');
}

function updateTrayStatus({ notify = false } = {}) {
  if (!tray || !app.isReady()) {
    return;
  }

  let config = null;
  let status = null;
  let summary = {
    level: "warning",
    title: "DataSafe Needs Setup",
    message: "Open DataSafe to finish backup setup."
  };

  try {
    const { configPath, statusPath } = dataPaths();
    config = normalizeConfigForMain(readJson(configPath));
    status = readJson(statusPath);
    summary = summarizeProtectionForTray(config, status);
  } catch (error) {
    writeLauncherLog(`Tray status update failed: ${error.message}`);
  }

  tray.setToolTip(`DataSafe - ${summary.title}\n${summary.message}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: `${summary.title}: ${summary.message}`,
      enabled: false
    },
    { type: "separator" },
    {
      label: "Open DataSafe",
      click: showMainWindow
    },
    {
      label: "Open to Run Backup",
      click: showMainWindow
    },
    {
      label: "Contact One Bite",
      click: contactSupportFromTray
    },
    {
      label: "View Logs",
      click: async () => {
        try {
          const { userDataDir } = dataPaths();
          await shell.openPath(userDataDir);
        } catch (error) {
          writeLauncherLog(`Tray logs action failed: ${error.message}`);
        }
      }
    },
    { type: "separator" },
    {
      label: "Quit DataSafe",
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]));

  if (!config || getBackupFormat(config) !== 1 || process.platform !== "win32") return;
  if (summary.level === "good") {
    pendingTrayNotification = null;
    lastTrayNotificationSignature = null;
    return;
  }
  const signature = JSON.stringify([config.destination.id, summary.level, summary.title, summary.message]);
  if (!notify || signature === lastTrayNotificationSignature || signature === pendingTrayNotification?.signature) return;
  const pending = {signature};
  pendingTrayNotification = pending;
  alerts.notify({title:summary.title, message:summary.message + ' Get help in DataSafe.'}).then(accepted => {
    // Recovery or a newer alert supersedes even a late acceptance.
    if (pendingTrayNotification !== pending) return;
    pendingTrayNotification = null;
    if (accepted) lastTrayNotificationSignature = signature;
  });
}

function ensureTray() {
  if (tray || process.platform !== "win32") {
    return;
  }

  try {
    tray = new Tray(appIconPath());
    if (typeof tray.setTitle === "function") {
      tray.setTitle("DataSafe");
    }
    tray.on("click", showMainWindow);
    updateTrayStatus({ notify: true });
  } catch (error) {
    writeLauncherLog(`Tray initialization failed: ${error.message}`);
  }
}

function deriveDestinationStatus(message, ok) {
  if (ok) {
    return "Connected";
  }

  if (!message) {
    return "Unknown";
  }

  if (/destination drive is not available/i.test(message) || /no destination drive could be resolved/i.test(message)) {
    return "Drive Not Connected";
  }

  if (/does not match this DataSafe installation/i.test(message) || /identity marker/i.test(message)) {
    return "Destination Not Recognized";
  }

  return "Issue Detected";
}

function envValue(name) {
  const exact = process.env[name];
  if (exact) {
    return exact;
  }

  const foundKey = Object.keys(process.env).find((key) => key.toLowerCase() === String(name).toLowerCase());
  return foundKey ? process.env[foundKey] : undefined;
}

function expandEnvironmentVariables(value) {
  return String(value || "").replace(/%([^%]+)%/g, (_match, name) => envValue(name) || `%${name}%`);
}

function destinationFromInput(input) {
  return input?.destination ? input.destination : input;
}

function resolveDestinationRoot(destination) {
  const normalized = destinationFromInput(destination);
  if (!destination) {
    return null;
  }

  if (normalized.selectedPath) {
    return path.parse(normalized.selectedPath).root || null;
  }

  if (normalized.driveLetter) {
    return `${String(normalized.driveLetter).replace(":", "")}:\\`;
  }

  return null;
}

function resolveDestinationBasePath(destination) {
  const destinationRoot = resolveDestinationRoot(destination);
  if (!destinationRoot) {
    return null;
  }

  const normalized = destinationFromInput(destination);
  const baseFolder = String(normalized?.baseFolder || "").trim();
  return baseFolder ? path.join(destinationRoot, baseFolder) : destinationRoot;
}

function inspectSnapshots(config) {
  const baseRoot = resolveDestinationBasePath(config);
  return inspectSnapshotsAtBaseRoot(baseRoot);
}

function destinationDisplayLabel(destination) {
  const normalized = destinationFromInput(destination);
  if (!normalized?.driveLetter) {
    return "Unknown drive";
  }

  const drive = `${String(normalized.driveLetter).replace(":", "")}:`;
  const folder = normalized.baseFolder ? `\\${normalized.baseFolder}` : "";
  return `${drive}${folder}`;
}

function destinationMarkerPath(config) {
  const baseRoot = resolveDestinationBasePath(config?.destination || config);
  return baseRoot ? path.join(baseRoot, DESTINATION_MARKER_FILE) : null;
}

function readDestinationMarker(config) {
  const markerPath = destinationMarkerPath(config);
  if (!markerPath || !fs.existsSync(markerPath)) {
    return null;
  }

  try {
    return readJson(markerPath);
  } catch (_error) {
    return null;
  }
}

function hasPreviousBackupHistory(status = {}) {
  return Boolean(status?.priorBackupHistory || status?.lastBackupAt || (status?.recentSnapshots || []).length);
}

function checkDestinationContinuity(config, status, forceNewDestination = false) {
  if (forceNewDestination) {
    return { ok: true };
  }

  const baseRoot = resolveDestinationBasePath(config?.destination);
  if (!baseRoot) {
    return { ok: true };
  }

  if (!hasPreviousBackupHistory(status)) {
    return { ok: true };
  }

  const marker = readDestinationMarker(config);
  const snapshotInfo = inspectSnapshots(config);

  if (
    marker?.installId &&
    config?.installId &&
    marker.installId === config.installId &&
    (!marker?.destinationId || !config?.destination?.id || marker.destinationId === config.destination.id)
  ) {
    return { ok: true };
  }

  const knownDestinationMatch = (config?.knownDestinations || []).find((entry) => entry.id && entry.id === marker?.destinationId);
  if (marker?.installId && config?.installId && marker.installId === config.installId && knownDestinationMatch) {
    return { ok: true };
  }

  if (marker?.installId && config?.installId && marker.installId !== config.installId) {
    return {
      ok: false,
      requiresConfirmation: true,
      message: "The selected drive already contains a DataSafe backup set, but it appears to belong to a different install. Double-check that the correct backup drive is connected before continuing."
    };
  }

  if ((snapshotInfo.snapshots || []).length > 0) {
    return { ok: true };
  }

  if (fs.existsSync(baseRoot)) {
    return {
      ok: false,
      requiresConfirmation: true,
      message: "DataSafe could not find the backup history it expected on the selected drive. This may be the wrong USB drive, or the DataSafe Backup folder may have been erased. If you continue, the app will create a new backup set on this drive."
    };
  }

  return {
    ok: false,
    requiresConfirmation: true,
    message: "The selected drive is connected, but the previous DataSafe Backup folder was not found. This may be a different drive using the same letter. If you continue, the app will create a new backup set on this drive."
  };
}

function inspectKnownDestinations(config) {
  const known = normalizeKnownDestinations(config?.knownDestinations || [], config?.destination, config?.installId);
  return known.map((destination) => {
    if (getBackupFormat({ destination }) === 2) {
      return { ...destination, connected: false, snapshotCount: 0, displayLabel: destinationDisplayLabel(destination) };
    }
    const rootPath = resolveDestinationRoot(destination);
    const baseRoot = resolveDestinationBasePath(destination);
    const connected = Boolean(rootPath && fs.existsSync(rootPath));
    const marker = readDestinationMarker(destination);
    const snapshotInfo = inspectSnapshots(destination);
    const newestSnapshot = snapshotInfo.snapshots[0] || null;

    return {
      ...destination,
      rootPath,
      baseRoot,
      connected,
      markerInstallId: marker?.installId || null,
      markerDestinationId: marker?.destinationId || null,
      snapshotCount: snapshotInfo.snapshots.length,
      lastSnapshotAt: newestSnapshot?.createdAt ? new Date(newestSnapshot.createdAt).toISOString() : (destination.lastSnapshotAt || null),
      lastSnapshotName: newestSnapshot?.name || destination.lastSnapshotName || null,
      displayLabel: destinationDisplayLabel(destination)
    };
  });
}

function syncKnownDestinationsInConfig(config) {
  const inspected = inspectKnownDestinations(config);
  const synced = inspected.map((entry) => ({
    id: entry.id,
    installId: entry.installId || config?.installId || "",
    mode: "driveLetter",
    driveLetter: entry.driveLetter,
    label: entry.label || "",
    baseFolder: entry.baseFolder || "DataSafe Backup",
    folderMode: "managed",
    selectedPath: entry.selectedPath || "",
    lastSeenAt: entry.connected ? new Date().toISOString() : entry.lastSeenAt || null,
    lastSnapshotAt: entry.lastSnapshotAt || null,
    lastSnapshotName: entry.lastSnapshotName || null,
    ...Object.fromEntries(['backupFormatVersion', 'volumeUniqueId', 'manualBetaConfirmedAt']
      .filter(key => Object.hasOwn(entry, key)).map(key => [key, entry[key]]))
  }));

  return {
    config: {
      ...config,
      knownDestinations: synced
    },
    inspected
  };
}

function buildDriveInsights(config, inspectedDestinations = []) {
  const connected = inspectedDestinations.filter((entry) => entry.connected);
  if (connected.length < 2) {
    return null;
  }

  const byFreshness = [...connected].sort((left, right) => {
    const leftTime = left.lastSnapshotAt ? new Date(left.lastSnapshotAt).getTime() : 0;
    const rightTime = right.lastSnapshotAt ? new Date(right.lastSnapshotAt).getTime() : 0;
    return rightTime - leftTime;
  });

  const newest = byFreshness[0];
  const current = connected.find((entry) => entry.id === config?.destination?.id) || null;
  const staleAlternates = byFreshness.filter((entry) => entry.id !== newest.id);

  if (!newest || !staleAlternates.length || !newest.lastSnapshotAt) {
    return null;
  }

  const target = staleAlternates[0];
  const newestLabel = newest.displayLabel;
  const targetLabel = target.displayLabel;

  if (current && current.id === newest.id) {
    return {
      type: "alternate-stale-connected",
      signature: `stale:${newest.id}:${target.id}:${newest.lastSnapshotAt}:${target.lastSnapshotAt || "never"}`,
      message: `${targetLabel} is connected, but it is older than your current backup drive ${newestLabel}. If you want to bring it up to date, switch to that drive and run a new backup.`,
      targetDestinationId: target.id,
      currentDestinationId: newest.id
    };
  }

  if (current && current.id === target.id) {
    return {
      type: "newer-drive-available",
      signature: `newer:${current.id}:${newest.id}:${newest.lastSnapshotAt}:${current.lastSnapshotAt || "never"}`,
      message: `${newestLabel} is connected and has newer snapshots than the currently selected backup drive ${targetLabel}. You can switch to the newer drive to keep using the freshest backup history.`,
      targetDestinationId: newest.id,
      currentDestinationId: current.id
    };
  }

  return {
    type: "multiple-known-drives",
    signature: `multi:${newest.id}:${target.id}:${newest.lastSnapshotAt}:${target.lastSnapshotAt || "never"}`,
    message: `Multiple known DataSafe backup drives are connected. ${newestLabel} has the newest snapshots, while ${targetLabel} is older. You can switch the primary drive if needed before the next backup.`,
    targetDestinationId: newest.id,
    currentDestinationId: current?.id || null
  };
}

function listRecentSnapshots(config) {
  return inspectSnapshots(config).snapshots.map((entry) => entry.name);
}

function snapshotCatalogEntry(snapshot) {
  const jobs = Array.isArray(snapshot?.manifest?.jobs) ? snapshot.manifest.jobs : [];
  return {
    name: snapshot.name,
    completedAt: snapshot.completedAt || null,
    jobs: jobs.map((job) => ({
      id: String(job?.id || ""),
      name: String(job?.name || "Backup item"),
      type: String(job?.type || "folder"),
      sourcePath: String(job?.sourcePath || ""),
      sourceKind: String(job?.sourceKind || ""),
      emailApp: String(job?.emailApp || ""),
      processNames: Array.isArray(job?.processNames) ? job.processNames : [],
      relativeDestination: Array.isArray(job?.relativeDestination) ? job.relativeDestination : []
    })).filter((job) => job.id)
  };
}

function reconcileStatusWithDisk(config, status) {
  // Clearing another drive's dates must not waive new-drive confirmation.
  if (hasPreviousBackupHistory(status)) status = {...status, priorBackupHistory:true};
  if (getBackupFormat(config) === 2) {
    // Legacy snapshot paths/status can never stand in for v2 commit evidence.
    const saved = status.appBackups?.[config.destination.id];
    return { ...defaultStatus(), ...status, recentSnapshots: [], snapshotCatalog: [],
      legacyDestinationId: null,
      lastBackupAt: saved?.lastClean?.verifiedAt ?? null,
      lastBackupResult: ['committed','verified-unchanged'].includes(saved?.lastAttempt?.outcome)
        ? (saved.lastClean?.operationId && saved.lastClean.operationId === saved.lastAttempt.operationId ? 'success' : 'warning')
        : saved?.lastAttempt?.outcome === 'committed-with-warning' ? 'warning'
        : saved?.lastAttempt ? 'error' : null,
      lastBackupMessage: saved?.lastAttempt?.message || 'Incremental beta: refresh the catalog to inspect this destination.' };
  }
  const baseStatus = defaultStatus();
  const id = config.destination.id;
  if (!legacyStatusMatches(status, id)) {
    status = {...status, lastBackupAt:null, lastBackupAttemptAt:null, lastBackupResult:null,
      lastBackupMessage:baseStatus.lastBackupMessage, recentSnapshots:[],
      destinationStatus:baseStatus.destinationStatus, integrity:baseStatus.integrity};
  }
  const legacyCleanAt = {...status.legacyCleanAt};
  if (status.lastBackupResult === 'success' && status.lastBackupAt) legacyCleanAt[id] = status.lastBackupAt;
  const snapshotInfo = inspectSnapshots(config);
  const snapshotNames = snapshotInfo.snapshots.map((entry) => entry.name);
  const nextStatus = {
    ...baseStatus,
    ...status,
    legacyDestinationId:id, legacyCleanAt,
    cloud: {
      ...baseStatus.cloud,
      ...(status?.cloud || {})
    },
    integrity: {
      ...baseStatus.integrity,
      ...(status?.integrity || {})
    },
    automation: {
      ...baseStatus.automation,
      ...(status?.automation || {})
    },
    licensing: {
      ...baseStatus.licensing,
      ...(status?.licensing || {})
    }
  };

  if (snapshotNames.length) {
    nextStatus.recentSnapshots = snapshotNames;

    if (
      !nextStatus.lastBackupMessage ||
      nextStatus.lastBackupMessage === "No backups have been run yet."
    ) {
      nextStatus.lastBackupMessage = snapshotInfo.baseRoot
        ? `Backup snapshots were found on ${snapshotInfo.baseRoot}`
        : "Backup snapshots were found on the selected drive.";
    }
  }

  nextStatus.snapshotCatalog = snapshotInfo.snapshots.map(snapshotCatalogEntry);

  if ((snapshotInfo.unverifiedCount || snapshotInfo.incompleteCount) && nextStatus.integrity.level !== "error") {
    const details = [];
    if (snapshotInfo.unverifiedCount) {
      details.push(`${snapshotInfo.unverifiedCount} snapshot folder${snapshotInfo.unverifiedCount === 1 ? "" : "s"} without a valid completion record`);
    }
    if (snapshotInfo.incompleteCount) {
      details.push(`${snapshotInfo.incompleteCount} incomplete staging folder${snapshotInfo.incompleteCount === 1 ? "" : "s"}`);
    }
    nextStatus.integrity = {
      ...nextStatus.integrity,
      level: "warning",
      summary: `DataSafe excluded ${details.join(" and ")} from backup and restore lists. Contact support before removing older backup folders.`
    };
  }

  return nextStatus;
}

function calculatePathSize(targetPath) {
  if (!targetPath || !fs.existsSync(targetPath)) {
    return 0;
  }

  const stack = [targetPath];
  let total = 0;

  while (stack.length) {
    const current = stack.pop();
    let stats;

    try {
      stats = fs.lstatSync(current);
    } catch (_error) {
      continue;
    }

    if (stats.isSymbolicLink()) {
      continue;
    }

    if (stats.isFile()) {
      total += stats.size;
      continue;
    }

    if (!stats.isDirectory()) {
      continue;
    }

    let entries = [];
    try {
      entries = fs.readdirSync(current);
    } catch (_error) {
      continue;
    }

    for (const entry of entries) {
      stack.push(path.join(current, entry));
    }
  }

  return total;
}

function analyzeStorage(config) {
  const destinationRoot = resolveDestinationRoot(config?.destination);
  const enabledJobs = (config?.jobs || []).filter((job) => job.enabled);
  const missingPaths = [];
  let estimatedBytes = 0;

  for (const job of enabledJobs) {
    const fallbackPath = expandEnvironmentVariables(job.path);
    const resolvedPath = knownFolderPath(job, fallbackPath);
    if (!resolvedPath || !fs.existsSync(resolvedPath)) {
      missingPaths.push(resolvedPath || fallbackPath || job.path || "(empty path)");
      continue;
    }
    estimatedBytes += calculatePathSize(resolvedPath);
    for (const additionalPath of additionalBackupJobPaths(job, resolvedPath)) {
      if (additionalPath && fs.existsSync(additionalPath)) {
        estimatedBytes += calculatePathSize(additionalPath);
      }
    }
  }

  let freeBytes = null;
  if (destinationRoot && fs.existsSync(destinationRoot) && typeof fs.statfsSync === "function") {
    try {
      const stats = fs.statfsSync(destinationRoot);
      freeBytes = Number(stats.bavail) * Number(stats.bsize);
    } catch (_error) {
      freeBytes = null;
    }
  }

  const reserveBytes = Math.max(Math.ceil(estimatedBytes * 0.10), 256 * 1024 * 1024);
  return {
    estimatedBytes,
    reserveBytes,
    requiredBytes: estimatedBytes + reserveBytes,
    freeBytes,
    destinationRoot,
    missingPaths,
    retention: config?.retention || { days: 1, months: 0, years: 0 }
  };
}

function detectInstalledBrowsers() {
  if (process.platform !== "win32") {
    return [];
  }

  const localAppData = process.env.LOCALAPPDATA || "";
  const roamingAppData = process.env.APPDATA || "";
  const checks = [
    {
      id: "chrome-user-data",
      name: "Google Chrome",
      path: path.join(localAppData, "Google", "Chrome", "User Data"),
      detail: "Chrome profiles, bookmarks, extensions, and browser settings",
      processNames: ["chrome"]
    },
    {
      id: "edge-user-data",
      name: "Microsoft Edge",
      path: path.join(localAppData, "Microsoft", "Edge", "User Data"),
      detail: "Edge profiles, bookmarks, extensions, and browser settings",
      processNames: ["msedge"]
    },
    {
      id: "brave-user-data",
      name: "Brave",
      path: path.join(localAppData, "BraveSoftware", "Brave-Browser", "User Data"),
      detail: "Brave profiles, bookmarks, extensions, and browser settings",
      processNames: ["brave"]
    },
    {
      id: "firefox-profiles",
      name: "Mozilla Firefox",
      path: path.join(roamingAppData, "Mozilla", "Firefox"),
      detail: "Firefox profiles, bookmarks, and browser settings",
      processNames: ["firefox"]
    },
    {
      id: "opera-stable",
      name: "Opera",
      path: path.join(roamingAppData, "Opera Software"),
      detail: "Opera profiles and browser settings",
      processNames: ["opera"]
    }
  ];

  return checks
    .filter((entry) => entry.path && fs.existsSync(entry.path))
    .map((entry) => ({
      ...entry,
      type: "folder",
      sourceKind: "browser",
      restoreSupport: "good"
    }));
}

function detectUserFolders() {
  const systemDrive = process.env.SystemDrive || "C:";
  const usersRoot = path.join(`${systemDrive}\\`, "Users");
  if (!fs.existsSync(usersRoot)) {
    return [];
  }

  const ignoredUsers = new Set([
    "All Users",
    "Default",
    "Default User",
    "Public",
    "defaultuser0"
  ]);

  const folderChecks = [
    ["desktop", "Desktop", "Files and shortcuts currently shown on the desktop, including shared app shortcuts"],
    ["documents", "Documents", "Documents, saved work files, and common exported files"],
    ["downloads", "Downloads", "Items downloaded from browsers, email, and other apps"],
    ["pictures", "Pictures", "Photos, screenshots, and saved images"],
    ["music", "Music", "Music and audio stored in the user profile"],
    ["videos", "Videos", "Video files stored in the user profile"]
  ];

  let userDirectories = [];
  try {
    userDirectories = fs.readdirSync(usersRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !ignoredUsers.has(entry.name));
  } catch (_error) {
    return [];
  }

  userDirectories.sort((left, right) => left.name.localeCompare(right.name));

  return userDirectories.flatMap((userDir) => {
    const userRoot = path.join(usersRoot, userDir.name);
    const isCurrentUser = normalizePathKey(userRoot) === normalizePathKey(process.env.USERPROFILE || "");
    return folderChecks
      .map(([id, name, detail]) => ({
        id: `${userDir.name.toLowerCase()}-${id}`,
        name,
        userName: userDir.name,
        path: path.join(userRoot, name),
        detail,
        isCurrentUser,
        type: "folder"
      }))
      .filter((entry) => entry.path && fs.existsSync(entry.path));
  });
}

function sanitizePathSegment(value) {
  return String(value || "")
    .replace(/\.[^./\\]+$/, "")
    .replace(/[^a-zA-Z0-9 _-]/g, "-")
    .trim() || "Item";
}

function detectInstalledEmailData() {
  if (process.platform !== "win32") {
    return [];
  }

  const systemDrive = process.env.SystemDrive || "C:";
  const usersRoot = path.join(`${systemDrive}\\`, "Users");
  if (!fs.existsSync(usersRoot)) {
    return [];
  }

  const ignoredUsers = new Set([
    "All Users",
    "Default",
    "Default User",
    "Public",
    "defaultuser0"
  ]);

  let userDirectories = [];
  try {
    userDirectories = fs.readdirSync(usersRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !ignoredUsers.has(entry.name));
  } catch (_error) {
    return [];
  }

  const detected = [];
  const seenPaths = new Set();

  const addItem = (item) => {
    const normalizedPath = String(item.path || "").toLowerCase();
    if (!normalizedPath || seenPaths.has(normalizedPath) || !fs.existsSync(item.path)) {
      return;
    }

    seenPaths.add(normalizedPath);
    detected.push(item);
  };

  userDirectories.sort((left, right) => left.name.localeCompare(right.name));

  for (const userDir of userDirectories) {
    const userName = userDir.name;
    const userRoot = path.join(usersRoot, userName);
    const roamingAppData = path.join(userRoot, "AppData", "Roaming");
    const localAppData = path.join(userRoot, "AppData", "Local");
    const documentsDir = path.join(userRoot, "Documents");

    const thunderbirdPath = path.join(roamingAppData, "Thunderbird");
    addItem({
      id: `${userName.toLowerCase()}-thunderbird-profile`,
      name: `${userName} Thunderbird Profile`,
      userName,
      emailApp: "thunderbird",
      path: thunderbirdPath,
      detail: "Mail, account settings, address books, and local Thunderbird profile data",
      type: "folder",
      sourceKind: "email",
      restoreSupport: "good",
      processNames: ["thunderbird"],
      relativeDestination: ["Users", userName, "Email Data", "Thunderbird"]
    });

    const signaturesPath = path.join(roamingAppData, "Microsoft", "Signatures");
    addItem({
      id: `${userName.toLowerCase()}-outlook-signatures`,
      name: `${userName} Outlook Signatures`,
      userName,
      emailApp: "outlook-classic",
      path: signaturesPath,
      detail: "Classic Outlook signatures and signature assets",
      type: "folder",
      sourceKind: "email",
      restoreSupport: "partial",
      processNames: ["outlook"],
      relativeDestination: ["Users", userName, "Email Data", "Outlook Signatures"]
    });

    const templatesPath = path.join(roamingAppData, "Microsoft", "Templates");
    addItem({
      id: `${userName.toLowerCase()}-outlook-templates`,
      name: `${userName} Outlook Templates`,
      userName,
      emailApp: "outlook-classic",
      path: templatesPath,
      detail: "Classic Outlook templates and reusable email forms",
      type: "folder",
      sourceKind: "email",
      restoreSupport: "partial",
      processNames: ["outlook"],
      relativeDestination: ["Users", userName, "Email Data", "Outlook Templates"]
    });

    const pstRoots = [
      path.join(documentsDir, "Outlook Files"),
      path.join(localAppData, "Microsoft", "Outlook")
    ];

    for (const pstRoot of pstRoots) {
      if (!fs.existsSync(pstRoot)) {
        continue;
      }

      let pstFiles = [];
      try {
        pstFiles = fs.readdirSync(pstRoot, { withFileTypes: true })
          .filter((entry) => entry.isFile() && /\.pst$/i.test(entry.name));
      } catch (_error) {
        pstFiles = [];
      }

      for (const pstFile of pstFiles) {
        addItem({
          id: `${userName.toLowerCase()}-${sanitizePathSegment(pstFile.name).toLowerCase()}-pst`,
          name: `${userName} Outlook Data File (${pstFile.name})`,
          userName,
          emailApp: "outlook-pst",
          path: path.join(pstRoot, pstFile.name),
          detail: "Classic Outlook PST archive/data file. Restore support is good, but Outlook may still need to reconnect accounts afterward.",
          type: "file",
          sourceKind: "email",
          restoreSupport: "good",
          processNames: ["outlook"],
          relativeDestination: ["Users", userName, "Email Data", "Outlook Data Files", sanitizePathSegment(pstFile.name)]
        });
      }
    }
  }

  return detected;
}

function simulateAction(scriptName, extraScriptArgs = []) {
  const { statusPath } = dataPaths();
  const status = readJson(statusPath);
  const now = new Date();

  if (scriptName === "backup-engine.ps1") {
    publishBackupProgress({
      phase: "preparing",
      jobName: "",
      step: 1,
      totalSteps: 3,
      percent: 20,
      detail: "Preparing the backup destination."
    });
    publishBackupProgress({
      phase: "copying-snapshot",
      jobName: "Preview Files",
      step: 2,
      totalSteps: 3,
      percent: 65,
      detail: "Copying into a protected staging snapshot."
    });
    const timestamp = now.toISOString().replace(/[:.]/g, "-");
    status.lastBackupAt = now.toISOString();
    status.lastBackupResult = "success";
    status.lastBackupMessage = "Preview mode: simulated backup completed on this device.";
    status.destinationStatus = "Preview Mode";
    status.recentSnapshots = [timestamp, ...(status.recentSnapshots || [])].slice(0, 5);
    status.integrity = {
      checkedAt: now.toISOString(),
      level: "success",
      summary: "Preview mode: copied files passed simulated SHA-256 verification.",
      snapshotName: timestamp,
      filesChecked: 24
    };
    writeJson(statusPath, status);
    publishBackupProgress({
      phase: "complete",
      jobName: "",
      step: 3,
      totalSteps: 3,
      percent: 100,
      detail: "Backup completed successfully."
    });
    return { ok: true, message: status.lastBackupMessage };
  }

  if (scriptName === "check-cloud-health.ps1") {
    status.cloud = {
      checkedAt: now.toISOString(),
      summary: "Preview mode: local OneDrive configuration review completed. This does not verify cloud uploads, quota, or provider errors.",
      level: "info",
      provider: "OneDrive",
      verificationScope: "local-configuration",
      recommendations: [
        "Confirm OneDrive or another cloud sync tool is signed in on the customer PC.",
        "Keep local USB backups enabled even when OneDrive configuration looks ready."
      ]
    };
    writeJson(statusPath, status);
    return { ok: true, message: status.cloud.summary };
  }

  if (scriptName === "install-scheduled-backup.ps1") {
    status.automation = {
      installedAt: now.toISOString(),
      message: "Preview mode: Windows automation simulated."
    };
    writeJson(statusPath, status);
    return { ok: true, message: status.automation.message };
  }

  if (scriptName === "restore-snapshot.ps1") {
    const actionIndex = extraScriptArgs.indexOf("-Action");
    const action = actionIndex >= 0 ? extraScriptArgs[actionIndex + 1] : "restore";
    if (action === "plan") {
      return {
        ok: true,
        message: "Preview mode: restore plan prepared.",
        data: {
          mode: extraScriptArgs.includes("original") ? "original" : "alternate",
          targetPath: "Preview restore location",
          sourceFiles: 24,
          sourceBytes: 1024 * 1024 * 48,
          newFiles: 18,
          identicalFiles: 2,
          conflictingFiles: 4,
          newerCurrentFiles: 1,
          safetyCopyRequired: extraScriptArgs.includes("original"),
          safetyCopyBytes: 1024 * 1024 * 32,
          safetyCopyPath: "Preview safety copy location",
          freeBytes: 1024 * 1024 * 1024 * 100,
          enoughSpaceForSafetyCopy: true
        }
      };
    }
    return {
      ok: true,
      message: "Preview mode: snapshot restore simulated.",
      data: {
        targetPath: "Preview restore location",
        safetyCopyPath: extraScriptArgs.includes("original") ? "Preview safety copy location" : null
      }
    };
  }

  return { ok: true, message: `Preview mode: simulated ${scriptName}.` };
}

// Keep parallel dashboard reads out of the backup's ordered inspections.
// Each record is a single operation, without any customer or device IDs.
const backupMetrics = new AsyncLocalStorage();
async function measureOperation(action) {
  const record = { inspections: [] };
  try { return await backupMetrics.run(record, action); }
  finally { writeLauncherLog('Backup metrics: ' + JSON.stringify(record)); }
}

function recordBackupMetrics(values, target = backupMetrics.getStore()) {
  if (!target) return;
  const fields = ['launchMs','inspectionMs','catalogMs','sourceScanMs','planningMs','verificationMs',
    'verificationBytes','verificationReads','verificationReadMs','verificationHashMs','verificationOtherMs',
    'applyMs','journalValidationMs','journalValidationCount','journalWriteMs','journalWriteCount',
    'hashMs','hashCount','commitCheckMs','commitCheckCount',
    'filesChecked','bytesScanned','confirmationMs','operationMs','uiCompletionMs'];
  const metrics = Object.fromEntries(fields.filter(k => Number.isSafeInteger(values?.[k]) && values[k] >= 0)
    .map(k => [k,values[k]]));
  Object.assign(target, metrics);
}

function runPowerShell(scriptName, extraScriptArgs = [], options = {}) {
  if (['restore-snapshot.ps1', 'verify-backup-integrity.ps1', 'install-scheduled-backup.ps1'].includes(scriptName)) assertLegacyAction();
  return new Promise((resolve) => {
    if (process.platform !== "win32") {
      resolve({
        ...simulateAction(scriptName, extraScriptArgs),
        code: 0
      });
      return;
    }

    const { configPath: persistedConfigPath, statusPath } = dataPaths();
    const configPath = options.configPath || persistedConfigPath;
    const scriptPath = path.join(WINDOWS_DIR, scriptName);
    writeLauncherLog(`Running ${scriptName} with script path ${scriptPath}`);
    const args = [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptPath,
      "-ConfigPath",
      configPath,
      "-StatusPath",
      statusPath
    ];

    if (Array.isArray(extraScriptArgs) && extraScriptArgs.length) {
      args.push(...extraScriptArgs);
    }

    if (scriptName === "install-scheduled-backup.ps1") {
      args.push("-ScriptRoot", WINDOWS_DIR);
    }

    const shellCandidates = [
      path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      path.join(process.env.SystemRoot || "C:\\Windows", "SysWOW64", "WindowsPowerShell", "v1.0", "powershell.exe"),
      path.join(process.env.ProgramFiles || "C:\\Program Files", "PowerShell", "7", "pwsh.exe"),
      "powershell.exe",
      "pwsh.exe"
    ];

    const resolvedShellCandidates = shellCandidates.filter((candidate) => {
      if (!candidate.includes("\\") && !candidate.includes("/")) {
        return true;
      }

      return fs.existsSync(candidate);
    });

    const progressPrefix = "__OB_PROGRESS__:";
    const resultPrefix = "__OB_RESULT__:";
    const metricsPrefix = "__OB_METRICS__:";
    const measurement = options.measurement || backupMetrics.getStore();
    let launched;

    const handleOutputChunk = (chunk, state, scriptForLog) => {
      state.buffer += chunk.toString();
      const lines = state.buffer.split(/\r?\n/);
      state.buffer = lines.pop() || "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          continue;
        }

        if (line.startsWith(metricsPrefix)) {
          try {
            const metrics = JSON.parse(line.slice(metricsPrefix.length));
            recordBackupMetrics(metrics.ready === true ? { launchMs: Date.now() - launched } : metrics, measurement);
          } catch { /* Optional diagnostics never enter worker messages. */ }
          continue;
        }
        if (line.startsWith(progressPrefix)) {
          const rawPayload = line.slice(progressPrefix.length);
          try {
            const progress = JSON.parse(rawPayload);
            (options.onProgress || publishBackupProgress)(progress);
            if (!progress.work) writeLauncherLog(`Backup progress from ${scriptForLog}: ${rawPayload}`);
          } catch (error) {
            writeLauncherLog(`Failed to parse backup progress from ${scriptForLog}: ${error.message}`);
          }
          continue;
        }

        if (line.startsWith(resultPrefix)) {
          const rawPayload = line.slice(resultPrefix.length);
          try {
            state.data = JSON.parse(rawPayload);
          } catch (error) {
            writeLauncherLog(`Failed to parse result data from ${scriptForLog}: ${error.message}`);
          }
          continue;
        }

        state.stdout += `${line}\n`;
      }
    };

    const flushOutputBuffer = (state) => {
      const line = state.buffer.trim();
      if (line.startsWith(metricsPrefix)) return;
      if (!line) {
        return;
      }

      if (line.startsWith(progressPrefix)) {
        const rawPayload = line.slice(progressPrefix.length);
        try {
          (options.onProgress || publishBackupProgress)(JSON.parse(rawPayload));
        } catch (_error) {
          // Ignore malformed trailing progress lines.
        }
        return;
      }

      if (line.startsWith(resultPrefix)) {
        try {
          state.data = JSON.parse(line.slice(resultPrefix.length));
        } catch (_error) {
          // Ignore malformed trailing result lines.
        }
        return;
      }

      state.stdout += `${line}\n`;
    };

    const tryShell = (index) => {
      if (index >= resolvedShellCandidates.length) {
        if (scriptName === 'manage-health-task.ps1' || extraScriptArgs.includes('-ScheduledAppRun')) {
          resolve({ ok: false, code: -1, message: 'Windows PowerShell unavailable.' });
          return;
        }
        const cmdCandidates = [
          process.env.ComSpec,
          path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe")
        ].filter(Boolean);
        const cmdPath = cmdCandidates.find((candidate) => fs.existsSync(candidate)) || "cmd.exe";
        writeLauncherLog(`No direct PowerShell candidate succeeded for ${scriptName}. Falling back to ${cmdPath}.`);
        const commandLine = `"powershell.exe" ${args.map((value) => `"${value}"`).join(" ")}`;
        launched = Date.now();
        const child = spawn(cmdPath, ["/d", "/s", "/c", commandLine], {
          cwd: SHELL_WORK_DIR,
          windowsHide: true
        });

        const outputState = {
          stdout: "",
          buffer: "",
          data: null
        };
        let stderr = "";
        let settled = false;

        child.on("error", (error) => {
          if (settled) {
            return;
          }

          settled = true;
          writeLauncherLog(`Fallback shell launch failed for ${scriptName}: ${error.message}`);
          resolve({
            ok: false,
            code: -1,
            message: `PowerShell could not be found on this Windows system. ${error.message}`
          });
        });

        child.stdout.on("data", (chunk) => {
          handleOutputChunk(chunk, outputState, scriptName);
        });

        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString();
        });

        child.on("close", (code) => {
          if (settled) {
            return;
          }

          settled = true;
          flushOutputBuffer(outputState);
          writeLauncherLog(`Fallback shell exited for ${scriptName} with code ${code}. stderr=${stderr.trim()} stdout=${outputState.stdout.trim()}`);
          resolve({
            ok: code === 0,
            code,
            message: stderr.trim() || outputState.stdout.trim() || `Exited with code ${code}.`,
            data: outputState.data
          });
        });
        return;
      }

      const shellPath = resolvedShellCandidates[index];
      writeLauncherLog(`Trying shell ${shellPath} for ${scriptName}`);
      launched = Date.now();
      const child = spawn(shellPath, args, {
        cwd: SHELL_WORK_DIR,
        timeout: options.timeout,
        windowsHide: true
      });

      const outputState = {
        stdout: "",
        buffer: "",
        data: null
      };
      let stderr = "";
      let settled = false;

      child.on("error", (error) => {
        if (settled) {
          return;
        }

        settled = true;
        if (error.code === "ENOENT") {
          writeLauncherLog(`Shell not found for ${scriptName}: ${shellPath}`);
          tryShell(index + 1);
          return;
        }

        writeLauncherLog(`Shell launch error for ${scriptName}: ${error.message}`);
        resolve({
          ok: false,
          code: -1,
          message: `Failed to launch PowerShell: ${error.message}`
        });
      });

      child.stdout.on("data", (chunk) => {
        handleOutputChunk(chunk, outputState, scriptName);
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      child.on("close", (code) => {
        if (settled) {
          return;
        }

        settled = true;
        flushOutputBuffer(outputState);
        writeLauncherLog(`Shell exited for ${scriptName} with code ${code}. stderr=${stderr.trim()} stdout=${outputState.stdout.trim()}`);
        resolve({
          ok: code === 0,
          code,
          message: stderr.trim() || outputState.stdout.trim() || `Exited with code ${code}.`,
          data: outputState.data
        });
      });
    };

    tryShell(0);
  });
}

// The inspector and worker resolve local identity beside ConfigPath. Adjacent,
// exclusively-created shadows freeze proposed inputs without relocating that
// identity or rewriting the persisted settings. Task ownership uses the real
// ConfigPath instead (its exact command line is part of the fingerprint).
async function withConfigSnapshot(config, action) {
  const shadow = path.join(dataPaths().userDataDir, `.app-config-${crypto.randomUUID()}.json`);
  fs.writeFileSync(shadow, JSON.stringify(config), { encoding: 'utf8', flag: 'wx' });
  try { return await action(shadow); }
  finally { fs.unlinkSync(shadow); }
}

async function inspectAppCatalog(action, config, identifiers = {}) {
  return withConfigSnapshot(config, async configPath => {
    const args = ['-Action', action, '-MeasureBackup'];
    if (identifiers.computerId) args.push('-ComputerId', identifiers.computerId);
    if (identifiers.locationId) args.push('-LocationId', identifiers.locationId);
    const start = Date.now();
    const measurement = {};
    const record = backupMetrics.getStore();
    record?.inspections.push(measurement);
    const result = await runPowerShell('inspect-backup-catalog.ps1', args, { configPath, measurement, onProgress: () => {} });
    recordBackupMetrics({ inspectionMs: Date.now() - start }, measurement);
    if (!record) writeLauncherLog('Backup metrics: ' + JSON.stringify({ inspections:[measurement] }));
    if (!result.ok || !result.data || result.data.error) throw new Error('Read-only catalog request could not be validated.');
    return result.data;
  });
}

const backupCatalogReader = createBackupCatalogReader({
  runReadOnly: inspectAppCatalog,
  inspectLegacy: async config => {
    const info = inspectSnapshots(config);
    const root = resolveDestinationRoot(config);
    const connected = Boolean(root && fs.existsSync(root));
    return { schema: 'datasafe.app-catalog', formatVersion: 1, destinationId: config.destination.id,
      backupFormatVersion: 1, connection: connected ? 'connected' : 'disconnected', volumeMatch: null,
      state: !connected ? 'disconnected' : info.snapshots.length ? 'committed' : 'empty',
      checkedAtUtc: new Date().toISOString(), lastKnown: false, currentComputerId: null,
      latestCommittedAt: info.snapshots[0]?.completedAt || null, repositories: [],
      legacySnapshots: info.snapshots.map(snapshotCatalogEntry), warnings: [] };
  }
});

const backupService = createBackupService({
  verifyUnchanged: true,
  recordMetrics: recordBackupMetrics,
  readConfig: async () => readJson(dataPaths().configPath),
  writeConfig: async config => writeJson(dataPaths().configPath, config),
  readStatus: async () => readJson(dataPaths().statusPath),
  writeStatus: async status => writeJson(dataPaths().statusPath, status),
  catalogReader: serializeReader(backupCatalogReader),
  authorizeScheduled: (...args) => backupController.authorizeScheduled(...args),
  inspectReplacement: config => inspectAppCatalog('InspectReplacement', config),
  normalizeReplacement: (record, config) => normalizeDestinationRecord(record, record.baseFolder, config.installId),
  getVolumeIdentity: config => inspectAppCatalog('InspectVolume', config),
  taskControl: async (action, _config, confirmed) => {
    const args = ['-Action', action, '-ScriptRoot', WINDOWS_DIR];
    if (confirmed) args.push('-Confirmed');
    const result = await runPowerShell('manage-beta-test-tasks.ps1', args, { onProgress: () => {} });
    if (!result.ok || !result.data) throw new Error('Automation state could not be confirmed.');
    return result.data;
  },
  runWorker: ({ config, operationId, manualBetaRun, allowNewDestination, scheduledAppRun, scheduledIntentHash, verifyBaseline, onProgress }) => withConfigSnapshot(config, configPath => {
    const args = ['-MeasureBackup', '-AppOperationId', operationId];
    if (verifyBaseline) args.push('-VerifyBaseline', Buffer.from(JSON.stringify(verifyBaseline), 'utf8').toString('base64'));
    if (scheduledAppRun) {
      args.push('-ScheduledAppRun', '-ScheduledIntentHash', scheduledIntentHash);
    } else {
      if (manualBetaRun) args.push('-ManualBetaRun');
      if (allowNewDestination) args.push('-AllowNewDestination');
    }
    return runPowerShell('backup-engine.ps1', args, { configPath, onProgress });
  }),
  openPath: target => shell.openPath(target), publish: publishBackupProgress,
  now: () => new Date(), newId: () => crypto.randomUUID()
});

function openGuidance(channel) {
  healthRuntime.open();
  const contents = mainWindow?.webContents;
  if (!contents) return;
  const guide = () => { if (!contents.isDestroyed()) contents.send(channel); };
  // A cold activation can arrive before loadFile starts navigating.
  const url = contents.getURL?.();
  if (contents.isLoadingMainFrame() || url === '' || url === 'about:blank') contents.once('did-finish-load', guide);
  else guide();
}
const alerts = createAlerts(Notification, openGuidance);
const backupController = createBackupController({
  service: {
    ...backupService,
    runScheduled: (...args) => measureOperation(() => backupService.runScheduled(...args))
  },
  now: () => new Date(),
  readConfig: () => readJson(dataPaths().configPath),
  readStatus: () => readJson(dataPaths().statusPath),
  store: automationStore(() => dataPaths().userDataDir),
  tasks: healthTasks(app.isPackaged && process.platform === 'win32', process.execPath, runPowerShell),
  notify: alerts.notify
});

function assertLegacyAction() {
  if (getBackupFormat(readJson(dataPaths().configPath)) !== 1) {
    throw new Error('This action is unsupported for the incremental beta.');
  }
}

// Include legacy worker/settings side effects in the same main-process lane as
// beta enrollment; otherwise an in-flight legacy installer could recreate
// tasks after the beta pause had positively confirmed their absence.
let mainBackupQueue = Promise.resolve();
let mainBackupBusy = false;
function withMainBackupOperation(action) {
  const operation = mainBackupQueue.then(async () => {
    mainBackupBusy = true;
    try { return await action(); }
    finally { mainBackupBusy = false; }
  });
  mainBackupQueue = operation.catch(() => {});
  return operation;
}

const scanExe = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const applicationScan = require('./application-scan').createApplicationScanService({
  spawn,
  exe: scanExe,
  worker: path.join(WINDOWS_DIR,'scan-applications.ps1'),
  configPath: dataPaths().configPath
});

function watchApplicationOwner(window) {
  const owner = window.webContents;
  window.on('close', applicationScan.cancel);
  owner.on('did-start-navigation', applicationScan.cancel);
  owner.on('render-process-gone', applicationScan.cancel);
  owner.once('destroyed', applicationScan.cancel);
}

function applicationFrame({sender,senderFrame}) {
  return process.platform === 'win32' && sender && sender === mainWindow?.webContents &&
    !sender.isDestroyed() && senderFrame && senderFrame === sender.mainFrame &&
    senderFrame.url === require('url').pathToFileURL(path.join(APP_ROOT,'index.html')).href;
}

ipcMain.handle('application:scan', async (event,...args) => {
  const [mode,runId] = args;
  if (!applicationFrame(event) || args.length !== 2 || typeof runId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(runId))
    return {ok:false,code:'invalid'};
  if (isQuitting || !/^[a-z]:[\\/]/i.test(scanExe)) return {ok:false,code:'unavailable'};
  const {sender,senderFrame} = event;
  return applicationScan.scan(mode, (phase,foldersChecked) => {
    try {
      const progress = {runId,phase};
      if (foldersChecked !== undefined) progress.foldersChecked = foldersChecked;
      if (applicationFrame({sender,senderFrame})) senderFrame.send('application:progress',progress);
    } catch { /* Frame detached during navigation. */ }
  });
});
ipcMain.handle('application:cancel', (event,...args) =>
  applicationFrame(event) && !args.length ? applicationScan.cancel() : false);

// Only original-location recovery needs the local config and computer identity.
async function recoveryWorker(request, progress) {
  const dir = await fs.promises.mkdtemp(path.join(app.getPath('userData'), '.recovery-'));
  const file = path.join(dir, 'request.json');
  try {
    await fs.promises.writeFile(file, JSON.stringify(request), {flag:'wx',mode:0o600});
    return await new Promise((resolve,reject)=>{
      const exe = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      const child = spawn(exe,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
        path.join(WINDOWS_DIR,'guided-restore.ps1'),'-RequestPath',file],
        {windowsHide:true,stdio:['ignore','pipe','ignore']});
      const decoder = new (require('string_decoder').StringDecoder)('utf8');
      let pending = '', result, broken = false;
      function line(value) {
        if (value.startsWith('__OB_PROGRESS__:')) progress?.(JSON.parse(value.slice('__OB_PROGRESS__:'.length)));
        if (value.startsWith('__OB_RESULT__:')) {
          if (result) broken = true;
          result = JSON.parse(value.slice('__OB_RESULT__:'.length));
        }
      }
      child.stdout.on('data',chunk=>{
        if (broken) return;
        try {
          pending += decoder.write(chunk);
          if (pending.length > 8*1024*1024) { broken = true; return; }
          const lines = pending.split('\n');
          pending = lines.pop();
          lines.forEach(line);
        } catch { broken = true; }
      });
      child.stdout.on('error',()=>{ broken = true; });
      child.on('error',()=>{ broken = true; });
      // Wait for close even on protocol failure: the worker may still be writing.
      child.on('close',code=>{
        try { if (!broken) line(pending + decoder.end()); } catch { broken = true; }
        if (code !== 0 || broken || !result) reject(new Error('Recovery worker unavailable'));
        else resolve(result);
      });
    });
  } finally {
    await fs.promises.unlink(file).catch(()=>{});
    await fs.promises.rmdir(dir).catch(()=>{});
  }
}

async function identifyRecoveryDirectory(folder) {
  // Reopen each component without following links, using the same native
  // identity representation as the handles held during recovery.
  const result = await recoveryWorker({action:'identify',folder});
  return result.error ? null : result.identity;
}

// This is a picker hint only. Never resolve a saved path or require setup to recover.
async function recoveryDriveHint() {
  try {
    const config = readJson(dataPaths().configPath);
    if (getBackupFormat(config) !== 2) return;
    const {driveLetter,volumeUniqueId,selectedPath} = normalizeBackupDestination(config.destination);
    if (!volumeUniqueId || typeof driveLetter !== 'string' || !/^[a-z]:?$/i.test(driveLetter)) return;
    const driveRoot = driveLetter[0].toUpperCase() + ':\\';
    if (selectedPath && path.win32.parse(selectedPath).root.toUpperCase() !== driveRoot) return;
    const volume = await recoveryWorker({action:'volume',driveRoot});
    if (!volume.error && volume.volumeId?.toLowerCase() === volumeUniqueId.toLowerCase()) return driveRoot;
  } catch { /* No readable matching volume; let the customer choose without a hint. */ }
}

const recovery = require('./recovery-service').createRecoveryService({
  originalContext: () => {
    const {configPath,userDataDir} = dataPaths();
    return {configPath,identityPath:path.join(userDataDir,'incremental-computer-id.json')};
  },
  worker: recoveryWorker,
  queue: action => withMainBackupOperation(()=>isQuitting ? {ok:false,code:'busy'} : action()),
  identify: identifyRecoveryDirectory,
  open: async folder => {
    if (await shell.openPath(folder)) throw new Error('Cannot open folder');
  },
  pick: async drive => {
    const options = {properties:['openDirectory'],title:drive ?
      'Select the backup drive itself (for example E:\\)' : 'Choose a local folder for Recovered files'};
    const hint = drive && await recoveryDriveHint();
    if (hint) options.defaultPath = hint;
    const selection = await dialog.showOpenDialog(mainWindow,options);
    return selection.canceled ? null : selection.filePaths[0];
  },
  progress: (sender,payload)=>{
    if (!sender.isDestroyed()) sender.send('recovery:progress',payload);
  }
});

for (const method of ['choose','list','review','run','cancel','open']) {
  ipcMain.handle('recovery:'+method, (event,...args)=>{
    const sender = event.sender;
    if (process.platform !== 'win32' || !sender || sender !== mainWindow?.webContents ||
        sender.isDestroyed() || !event.senderFrame || event.senderFrame !== sender.mainFrame ||
        event.senderFrame.url !== require('url').pathToFileURL(path.join(APP_ROOT,'index.html')).href ||
        args.length !== (method === 'choose' ? 0 : 1)) return {ok:false,code:'invalid'};
    return recovery.invoke(sender,method,args[0]);
  });
}

let healthRevision = 0;
function displayHealth(config, summary, projection) {
  healthRevision++;
  const checked = projection?.lastAttempt?.outcome === 'verified-unchanged' ? publicProjection(projection) : null;
  trayHealth = {selection:traySelection(config), summary, checked};
  updateTrayStatus();
  return summary;
}

async function dashboardHealth(config, status, projection) {
  if (getBackupFormat(config) !== 2) return summarizeProtectionForTray(config, status);
  const revision = ++healthRevision;
  const summary = await backupController.getHealth(projection);
  if (revision === healthRevision) displayHealth(config, summary, projection);
  return summary;
}

function publicProjection({lastClean, lastAttempt, timingHistory, verificationHistory, ...projection}) {
  if (!lastAttempt) return { ...projection, lastAttempt };
  const { baseline, scheduledBinding, ...attempt } = lastAttempt;
  if (attempt.outcome === 'verified-unchanged') {
    attempt.currentManifestId = baseline?.currentManifestId;
    attempt.computerId = baseline?.computerId;
  }
  return { ...projection, lastAttempt:attempt };
}

async function appStateWithBackup(projection) {
  const { config, status, inspectedDestinations } = readReconciledState();
  if (projection?.catalog && projection.catalog.destinationId !== config.destination.id) {
    return appStateWithBackup(await backupService.getState());
  }
  const health = await dashboardHealth(config, status, projection);
  return { config, status:publicStatus(status), health, meta: appMeta(), driveInsights: buildDriveInsights(config, inspectedDestinations), ...publicProjection(projection) };
}

function watchDriveChanges(window) {
  if (process.platform !== "win32") return;
  let pending;
  // WM_DEVICECHANGE: arrival, completed removal, or device tree change.
  // Coalesce bursts and wait for any active backup to release its catalog.
  window.hookWindowMessage(0x0219, param => {
    if (![0x8000, 0x8004, 0x0007].includes(param.readUInt32LE(0))) return;
    clearTimeout(pending);
    pending = setTimeout(() => mainBackupQueue.then(() => {
      if (!window.isDestroyed()) window.webContents.send("status:changed", { driveChanged: true });
    }), 800);
  });
}

function createWindow() {
  writeLauncherLog("Creating main window.");
  const window = new BrowserWindow({
    width: 1360,
    height: 920,
    minWidth: 1080,
    minHeight: 760,
    backgroundColor: "#0b0f13",
    title: "DataSafe",
    icon: appIconPath(),
    show: true,
    webPreferences: {
      preload: path.join(APP_ROOT, "preload.js")
    }
  });
  mainWindow = window;
  const owner = window.webContents;
  watchApplicationOwner(window);
  owner.on('did-start-navigation',()=>recovery.invalidate(owner));
  owner.on('render-process-gone',()=>recovery.invalidate(owner));
  owner.once('destroyed',()=>recovery.invalidate(owner));
  watchDriveChanges(window);

  const indexPath = path.join(APP_ROOT, "index.html");
  writeLauncherLog(`Window preload path: ${path.join(APP_ROOT, "preload.js")}`);
  writeLauncherLog(`Window index path: ${indexPath}`);

  window.once("ready-to-show", () => {
    writeLauncherLog("Main window ready-to-show.");
    window.show();
    window.focus();
  });

  window.on("show", () => {
    writeLauncherLog("Main window shown.");
  });

  window.on("closed", () => {
    writeLauncherLog("Main window closed.");
    if (mainWindow === window) {
      mainWindow = null;
    }
  });

  window.on("close", (event) => {
    if (process.platform === "win32" && tray && !isQuitting) {
      event.preventDefault();
      window.hide();
      updateTrayStatus({ notify: false });
    }
  });

  window.on("unresponsive", () => {
    writeLauncherLog("Main window became unresponsive.");
  });

  window.webContents.on("did-start-loading", () => {
    writeLauncherLog("Renderer started loading.");
  });

  window.webContents.on("did-finish-load", () => {
    writeLauncherLog("Renderer finished loading.");
  });

  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    writeLauncherLog(`Renderer failed to load. code=${errorCode} description=${errorDescription} url=${validatedURL}`);
    dialog.showErrorBox(
      "DataSafe",
      `The app window failed to load.\n\n${errorDescription} (${errorCode})`
    );
  });

  window.webContents.on("render-process-gone", (_event, details) => {
    writeLauncherLog(`Renderer process gone. reason=${details.reason} exitCode=${details.exitCode}`);
  });

  window.webContents.on("preload-error", (_event, preloadPath, error) => {
    writeLauncherLog(`Preload error at ${preloadPath}: ${error.message}`);
    dialog.showErrorBox("DataSafe", `Preload failed: ${error.message}`);
  });

  window.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    if (level >= 2) {
      writeLauncherLog(`Renderer console level=${level} ${sourceId}:${line} ${message}`);
    }
  });

  setTimeout(() => {
    if (!window.isDestroyed() && !window.isVisible()) {
      writeLauncherLog("Window was not visible after startup timeout. Forcing show.");
      window.show();
      window.focus();
    }
  }, 2500);

  window.loadFile(indexPath).catch((error) => {
    writeLauncherLog(`loadFile failed: ${error.stack || error.message}`);
    dialog.showErrorBox("DataSafe", error.message);
  });

  ensureTray();
}

function configureAutoUpdates(configOverride = null) {
  if (!app.isPackaged || process.platform !== "win32") {
    updateStatus = {
      supported: false,
      channel: "latest",
      checkedAt: null,
      message: "Update checks are only available in the installed Windows app.",
      updateAvailable: false,
      availableVersion: null,
      downloading: false,
      downloaded: false,
      downloadProgress: null
    };
    publishUpdateStatus();
    return;
  }

  const desiredChannel = sanitizeUpdateChannel(
    configOverride?.updates?.channel || (() => {
      try {
        const { configPath } = dataPaths();
        const config = readJson(configPath);
        return config?.updates?.channel;
      } catch (_error) {
        return null;
      }
    })()
  );

  try {
    if (!autoUpdaterConfigured) {
      ({ autoUpdater } = require("electron-updater"));
    }
  } catch (error) {
    writeLauncherLog(`electron-updater could not be loaded: ${error.message}`);
    updateStatus = {
      supported: false,
      channel: desiredChannel,
      checkedAt: null,
      message: `Update checks are unavailable: ${error.message}`,
      updateAvailable: false,
      availableVersion: null,
      downloading: false,
      downloaded: false,
      downloadProgress: null
    };
    publishUpdateStatus();
    return;
  }

  if (!autoUpdaterConfigured) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdaterConfigured = true;
  }

  const channelChanged = currentUpdateChannel !== desiredChannel;
  currentUpdateChannel = desiredChannel;
  autoUpdater.channel = desiredChannel;
  // electron-updater re-enables downgrades whenever channel is assigned.
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = desiredChannel === "beta";

  if (channelChanged || !updateStatus.supported) {
    updateStatus = {
      supported: true,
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
    };
    publishUpdateStatus();
  }

  writeLauncherLog(`Auto updater configured for ${desiredChannel} channel.`);

  if (autoUpdater.__obtoolsListenersBound) {
    return;
  }

  autoUpdater.__obtoolsListenersBound = true;

  autoUpdater.on("checking-for-update", () => {
    updateStatus = {
      ...updateStatus,
      channel: currentUpdateChannel,
      checkedAt: new Date().toISOString(),
      message: "Checking for updates...",
      updateAvailable: false,
      availableVersion: null,
      downloading: false,
      downloaded: false,
      downloadProgress: null
    };
    publishUpdateStatus();
  });

  autoUpdater.on("update-available", (info) => {
    updateStatus = {
      ...updateStatus,
      channel: currentUpdateChannel,
      checkedAt: new Date().toISOString(),
      message: `Update ${info?.version || "available"} is available to download.`,
      updateAvailable: true,
      availableVersion: info?.version || null,
      downloading: false,
      downloaded: false,
      downloadProgress: null
    };
    publishUpdateStatus();
  });

  autoUpdater.on("update-not-available", () => {
    updateStatus = {
      ...updateStatus,
      channel: currentUpdateChannel,
      checkedAt: new Date().toISOString(),
      message: currentUpdateChannel === "beta"
        ? "This machine is already on the latest published beta build."
        : "This machine is already on the latest published stable build.",
      updateAvailable: false,
      availableVersion: app.getVersion(),
      downloading: false,
      downloaded: false,
      downloadProgress: null
    };
    publishUpdateStatus();
  });

  autoUpdater.on("download-progress", (progress) => {
    const percent = Math.round(progress?.percent || 0);
    updateStatus = {
      ...updateStatus,
      channel: currentUpdateChannel,
      checkedAt: new Date().toISOString(),
      message: `Downloading update${updateStatus.availableVersion ? ` ${updateStatus.availableVersion}` : ""}... ${percent}%`,
      downloading: true,
      downloaded: false,
      downloadProgress: percent
    };
    publishUpdateStatus();
  });

  autoUpdater.on("update-downloaded", (info) => {
    updateStatus = {
      ...updateStatus,
      channel: currentUpdateChannel,
      checkedAt: new Date().toISOString(),
      message: `Update ${info?.version || updateStatus.availableVersion || ""} downloaded and ready to install.`.trim(),
      updateAvailable: true,
      availableVersion: info?.version || updateStatus.availableVersion || null,
      downloading: false,
      downloaded: true,
      downloadProgress: 100
    };
    publishUpdateStatus();
  });

  autoUpdater.on("error", (error) => {
    updateStatus = {
      ...updateStatus,
      channel: currentUpdateChannel,
      checkedAt: new Date().toISOString(),
      message: summarizeUpdateError(error, currentUpdateChannel),
      downloading: false
    };
    publishUpdateStatus();
  });
}

app.on("will-finish-launching", () => {
  writeLauncherLog("App will-finish-launching fired.");
});

app.on("ready", () => {
  readyLogged = true;
  writeLauncherLog("App ready event fired.");
});

app.on("browser-window-created", () => {
  writeLauncherLog("Browser window created event fired.");
});

app.on("child-process-gone", (_event, details) => {
  writeLauncherLog(`Child process gone. type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`);
});

app.on("before-quit", event => {
  applicationScan.cancel();
  if (recovery.isCopying()) {
    event.preventDefault();
    isQuitting = false;
    return;
  }
  isQuitting = true;
});

const healthRuntime = startHealthRuntime({
  app, powerMonitor, argv: process.argv,
  deferExit: alerts.deferExit,
  registerActivation: alerts.registerActivation,
  open() {
    if (!mainWindow) ensureDataFiles();
    showMainWindow();
    startStatusWatcher();
  },
  tick(reason) {
    if (app.isPackaged && process.platform === 'win32') {
      return withMainBackupOperation(async () => {
        if (isQuitting) return;
        const summary = await backupController.tick(reason);
        if (summary.enabled || summary.checkFailed) {
          writeLauncherLog(`Backup check (${reason}): ${summary.checkFailed ? 'unavailable' : summary.missed ? 'missed' : 'checked'}; due=${summary.dueAt}; last verified=${summary.lastSuccessAt}; issues=${summary.issues.join(',')}`);
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          displayHealth(readJson(dataPaths().configPath), summary);
          mainWindow.webContents.send('status:changed', {healthChanged:true});
        }
        return summary;
      });
    }
  },
  onError: error => writeLauncherLog(`Health check unavailable: ${error.message}`)
});

setTimeout(() => {
  if (!readyLogged) {
    writeLauncherLog("Startup watchdog: app ready was not reached within 10 seconds.");
  }
}, 10000);

process.on("uncaughtException", (error) => {
  writeLauncherLog(`Uncaught exception: ${error.stack || error.message}`);
  if (app.isReady() && healthRuntime.interactive) {
    dialog.showErrorBox("DataSafe", error.message);
  }
});

process.on("unhandledRejection", (error) => {
  const message = error && typeof error === "object" && "stack" in error ? error.stack : String(error);
  writeLauncherLog(`Unhandled rejection: ${message}`);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !(process.platform === "win32" && tray)) {
    app.quit();
  }
});

function replacementHandler(channel, action, failure) {
  ipcMain.handle("replacement:" + channel, (_event, request) => withMainBackupOperation(async () => {
    try {
      const config = readJson(dataPaths().configPath);
      if (getBackupFormat(config) !== 2) throw Error();
      return await action(request, config);
    } catch {
      throw Error(failure);
    }
  }));
}

replacementHandler("preview", letter => {
  if (typeof letter !== "string" || !/^[a-z]$/i.test(letter)) throw Error();
  return backupService.previewReplacement(letter);
}, "Check the drive and try again.");
replacementHandler("confirm", async ({reviewId, confirmedDestination, confirmedLimitations}) => {
  if (typeof reviewId !== "string" || !reviewId || confirmedDestination !== true || confirmedLimitations !== true) throw Error();
  return appStateWithBackup(await backupController.confirmReplacement(reviewId));
}, "Check the drive and review your choices again.");
replacementHandler("known", async ({knownId, letter}) => {
  if (typeof knownId !== "string" || !knownId || typeof letter !== "string" || !/^[a-z]$/i.test(letter)) throw Error();
  return appStateWithBackup(await backupService.selectKnownReplacement(knownId, letter));
}, "Check the drive and review the remembered backup again.");
replacementHandler("schedule", () => backupController.reviewReplacementSchedule(),
  "Review your drive and complete a verified manual backup.");
replacementHandler("resolve", async ({reviewId, choice, schedule}, config) => {
  if (typeof reviewId !== "string" || !reviewId || !["reuse","edit","off"].includes(choice) ||
      (choice === "edit" ? typeof schedule?.reminders !== "boolean" : schedule !== undefined)) throw Error();
  return displayHealth(config, await backupController.resolveReplacement(reviewId, choice, schedule));
}, "Review your schedule again. If the Windows task cannot be verified, get help.");

function healthHandler(channel, action, failure) {
  ipcMain.handle(channel, (_event, request) => withMainBackupOperation(async () => {
    try {
      const config = readJson(dataPaths().configPath);
      if (getBackupFormat(config) !== 2) throw Error();
      const result = await action(request);
      return channel === 'health:review' ? result : displayHealth(config, result);
    } catch {
      throw Error(failure);
    }
  }));
}

healthHandler('health:get', () => backupController.getHealth(), 'Could not check backup health.');
healthHandler('health:review', async () => {
  const {reviewId, jobs, destination} = await backupController.review();
  return {reviewId, drive: `${destination.driveLetter || '?'}: ${destination.label || ''}`.trim(),
    sources:jobs.map(job => String(job.path || job.name || 'Unnamed item'))};
}, 'Connect your selected drive and complete a verified manual backup before setup.');
healthHandler('health:enable', ({reviewId, schedule}) => {
  if (typeof reviewId !== 'string' || typeof schedule?.reminders !== 'boolean') throw Error();
  return backupController.enable(reviewId, schedule);
}, 'Could not confirm setup. Review your choices and check the Windows task.');
healthHandler('health:disable', () => backupController.disable(),
  'Could not verify removal of the Windows task. Check Settings and get help.');

ipcMain.handle("display:offsets", async (_event, times) => {
  if (process.platform !== "win32" || !Array.isArray(times) || !times.length || times.length > 128) return {};
  const batch = [...new Set(times)];
  if (!batch.every(ms => Number.isSafeInteger(ms) && ms >= -62135596800000 && ms <= 253402300799999)) return {};
  const result = await runPowerShell("manage-health-task.ps1",
    ["-Action", "DisplayOffsets", "-EpochMs", batch.join(",")], { timeout: 5000, onProgress: () => {} });
  if (!result.ok || !result.data || typeof result.data !== "object" || Array.isArray(result.data)) return {};
  const offsets = {};
  for (const ms of batch) {
    const minutes = result.data[ms];
    if (Number.isInteger(minutes) && Math.abs(minutes) <= 840) offsets[ms] = minutes;
  }
  return offsets;
});

ipcMain.handle("state:get", async () => {
  // Reopening mid-backup must neither wait for the worker nor rewrite its inputs.
  const { config, status } = readReconciledState({ writeChanges: !mainBackupBusy });
  configureAutoUpdates(config);
  lastExternalStatusSignature = statusSignature(status);
  updateTrayStatus({ notify: true });
  return appStateWithBackup(await backupService.getState());
});

ipcMain.handle("config:save", (_event, config) => withMainBackupOperation(async () => {
  const { configPath, statusPath } = dataPaths();
  const previousConfig = normalizeConfigForMain(readJson(configPath));
  const previousStatus = readJson(statusPath);
  if (!Object.hasOwn(previousStatus,'legacyDestinationId')) {
    writeJson(statusPath, reconcileStatusWithDisk(previousConfig, previousStatus));
  }
  const projection = await backupService.saveConfig(config);
  let normalizedConfig = normalizeConfigForMain(readJson(configPath));
  const syncedDestinations = syncKnownDestinationsInConfig(normalizedConfig);
  normalizedConfig = syncedDestinations.config;
  writeJson(configPath, normalizedConfig);
  configureAutoUpdates(normalizedConfig);
  let automation = null;

  if (getBackupFormat(previousConfig) === 1 && getBackupFormat(normalizedConfig) === 1 && automationSettingsChanged(previousConfig, normalizedConfig)) {
    const automationEnabled = Boolean(normalizedConfig?.schedule?.enabled || normalizedConfig?.reminders?.enabled);
    const result = await runPowerShell("install-scheduled-backup.ps1");
    mergeStatus({
      automation: {
        installedAt: result.ok
          ? (automationEnabled ? new Date().toISOString() : null)
          : previousStatus?.automation?.installedAt || null,
        message: result.message
      }
    });
    automation = {
      type: result.ok ? "updated" : "failed",
      message: result.message
    };
  }

  const savedStatus = readJson(statusPath);
  const status = reconcileStatusWithDisk(normalizedConfig, savedStatus);
  if (statusSignature(savedStatus) !== statusSignature(status)) writeJson(statusPath, status);
  updateTrayStatus({ notify: true });
  return {
    config: normalizedConfig,
    status: publicStatus(status),
    meta: appMeta(),
    automation,
    driveInsights: buildDriveInsights(normalizedConfig, syncedDestinations.inspected),
    health: await dashboardHealth(normalizedConfig, status, projection),
    ...publicProjection(projection)
  };
}));

ipcMain.handle('beta:enroll-incremental', (_event, request) => withMainBackupOperation(async () => appStateWithBackup(await backupService.enrollIncrementalTest(request))));
ipcMain.handle('backups:refresh', async () => appStateWithBackup(await backupService.getState({ refresh: true })));
ipcMain.handle('backups:open-location', (_event, request) => backupService.openLocation(request));

ipcMain.handle("job:pick-path", async (_event, type) => {
  const properties = type === "file" ? ["openFile"] : ["openDirectory"];
  const result = await dialog.showOpenDialog({
    properties
  });

  if (result.canceled || !result.filePaths.length) {
    return null;
  }

  return {
    path: result.filePaths[0],
    type: type === "file" ? "file" : "folder"
  };
});

ipcMain.handle("job:inspect-path", async (_event, targetPath) => {
  if (!targetPath) {
    return { type: null };
  }

  const expandedPath = expandEnvironmentVariables(targetPath);
  if (!expandedPath || !fs.existsSync(expandedPath)) {
    return { type: null };
  }

  try {
    const stats = fs.statSync(expandedPath);
    if (stats.isFile()) {
      return { type: "file" };
    }

    if (stats.isDirectory()) {
      return { type: "folder" };
    }
  } catch (_error) {
    return { type: null };
  }

  return { type: null };
});

ipcMain.handle("destination:pick-folder", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openDirectory"]
  });

  if (result.canceled || !result.filePaths.length) {
    return null;
  }

  const selectedPath = result.filePaths[0];
  const rootPath = path.parse(selectedPath).root;
  const driveLetter = rootPath.replace(/\\+$/, "").replace(":", "");
  const relativeFolder = path.relative(rootPath, selectedPath);

  return {
    driveLetter,
    baseFolder: relativeFolder === "" ? "" : relativeFolder,
    displayPath: selectedPath
  };
});

ipcMain.handle("branding:pick-logo", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openFile"],
    filters: [
      {
        name: "Images",
        extensions: ["png", "jpg", "jpeg", "svg", "webp"]
      }
    ]
  });

  if (result.canceled || !result.filePaths.length) {
    return null;
  }

  const selectedPath = result.filePaths[0];
  const mimeType = mimeTypeForExtension(path.extname(selectedPath));
  const buffer = fs.readFileSync(selectedPath);

  return {
    name: path.basename(selectedPath),
    dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`
  };
});

ipcMain.handle("browsers:detect", async () => {
  return {
    browsers: detectInstalledBrowsers()
  };
});

ipcMain.handle("email:detect", async () => {
  return {
    items: detectInstalledEmailData()
  };
});

ipcMain.handle("folders:detect-user-folders", async () => {
  return {
    folders: detectUserFolders()
  };
});

ipcMain.handle("storage:analyze", async () => {
  const { configPath } = dataPaths();
  const config = readJson(configPath);
  return {
    storage: analyzeStorage(config)
  };
});

function restoreArguments(payload = {}, action = "restore") {
  assertLegacyAction();
  const config = readJson(dataPaths().configPath);
  if ((payload.destinationId && payload.destinationId !== config.destination.id) ||
      (Object.hasOwn(payload, 'backupFormatVersion') && payload.backupFormatVersion !== 1) || payload.locationId || payload.computerId) {
    throw new Error('Restore destination must be the selected legacy catalog.');
  }
  const snapshotName = String(payload.snapshotName || "").trim();
  const jobId = String(payload.jobId || "").trim();
  const mode = payload.mode === "alternate" ? "alternate" : "original";
  const targetPath = String(payload.targetPath || "").trim();

  if (!snapshotName || !jobId) {
    throw new Error("Choose both a snapshot and a backup item before restoring.");
  }
  const snapshot = inspectSnapshots(config).snapshots.find(entry => entry.name === snapshotName);
  if (!snapshot || !(snapshot.manifest?.jobs || []).some(job => job.id === jobId)) {
    throw new Error('Choose a backup item from the current validated legacy snapshot catalog.');
  }

  if (mode === "alternate" && !targetPath) {
    throw new Error("Choose a restore folder before restoring to another location.");
  }

  const args = [
    "-SnapshotName",
    snapshotName,
    "-JobId",
    jobId,
    "-RestoreMode",
    mode,
    "-Action",
    action
  ];
  if (targetPath) {
    args.push("-TargetPath", targetPath);
  }

  return {
    args,
    jobId,
    mode,
    snapshotName,
    targetPath
  };
}

ipcMain.handle("restore:plan", (_event, payload = {}) => withMainBackupOperation(async () => {
  assertLegacyAction();
  const request = restoreArguments(payload, "plan");
  writeLauncherLog(`IPC restore:plan received. snapshot=${request.snapshotName} job=${request.jobId} mode=${request.mode}`);
  writeRuntimeLog(`Restore plan requested. snapshot=${request.snapshotName} job=${request.jobId} mode=${request.mode}`);
  const result = await runPowerShell("restore-snapshot.ps1", request.args);
  if (!result.ok) {
    throw new Error(result.message || "DataSafe could not prepare a safe restore plan.");
  }

  return {
    ok: true,
    message: result.message || "Restore plan prepared.",
    plan: result.data || null,
    meta: appMeta()
  };
}));

ipcMain.handle("restore:run", (_event, payload = {}) => withMainBackupOperation(async () => {
  assertLegacyAction();
  const request = restoreArguments(payload, "restore");

  writeLauncherLog(`IPC restore:run received. snapshot=${request.snapshotName} job=${request.jobId} mode=${request.mode}`);
  writeRuntimeLog(`Restore requested. snapshot=${request.snapshotName} job=${request.jobId} mode=${request.mode}`);
  const result = await runPowerShell("restore-snapshot.ps1", request.args);
  writeLauncherLog(`IPC restore:run completed. ok=${result.ok} message=${result.message}`);
  writeRuntimeLog(`Restore completed. ok=${result.ok} message=${result.message}`);

  if (!result.ok) {
    throw new Error(result.message || "The selected snapshot could not be restored.");
  }

  const { configPath } = dataPaths();
  const config = readJson(configPath);
  const selectedJob = (config.jobs || []).find((job) => job.id === request.jobId);
  const notes = [];

  if (result.data?.targetPath) {
    notes.push(`Restored to: ${result.data.targetPath}`);
  }
  if (result.data?.safetyCopyPath) {
    notes.push(`Verified safety copy kept at: ${result.data.safetyCopyPath}`);
    notes.push("DataSafe recorded a restore journal beside the safety copy.");
  }
  if (selectedJob?.sourceKind === "browser") {
    notes.push("Reopen the browser after the restore finishes. If this is a fresh install, launching the browser once before restore is safest.");
  } else if (selectedJob?.sourceKind === "email") {
    notes.push("Reopen the email app after the restore finishes. Some email apps may still need sign-in or profile reconnect steps afterward.");
  } else {
    notes.push("Review the restored files before deleting or changing the current live copy.");
  }

  return {
    ok: true,
    message: result.message || "The selected snapshot was restored successfully.",
    notes,
    restore: result.data || null,
    meta: appMeta()
  };
}));

ipcMain.handle("backup:run", (_event, options = {}) => withMainBackupOperation(async () => {
  if (getBackupFormat(readJson(dataPaths().configPath)) === 2) {
    return measureOperation(async () => {
      const projection = await backupService.runBackup({ allowNewDestination: options?.allowNewDestination === true || options?.forceNewDestination === true });
      const start = Date.now();
      const response = await appStateWithBackup(projection);
      recordBackupMetrics({ uiCompletionMs:Date.now() - start });
      return response;
    });
  }
  writeLauncherLog("IPC backup:run received.");
  writeRuntimeLog("Backup run requested.");
  const { configPath, statusPath } = dataPaths();
  const config = readJson(configPath);
  const currentStatus = readJson(statusPath);
  const continuityCheck = checkDestinationContinuity(config, currentStatus, Boolean(options?.forceNewDestination));

  if (!continuityCheck.ok && continuityCheck.requiresConfirmation) {
    writeRuntimeLog(`Backup run paused for destination confirmation. ${continuityCheck.message}`);
    return {
      requiresConfirmation: true,
      message: continuityCheck.message,
      meta: appMeta()
    };
  }

  publishBackupProgress({
    phase: "starting",
    jobName: "",
    step: 0,
    totalSteps: 1,
    percent: 2,
    detail: "Starting the backup process."
  });
  const allowNewDestination = Boolean(options?.forceNewDestination) || !hasPreviousBackupHistory(currentStatus);
  const backupArgs = allowNewDestination ? ["-AllowNewDestination"] : [];
  const result = await runPowerShell("backup-engine.ps1", backupArgs);
  const snapshotInfo = inspectSnapshots(config);
  let engineStatus = {};
  try {
    engineStatus = readJson(statusPath);
  } catch (_error) {
    engineStatus = {};
  }
  const recentSnapshots = process.platform === "win32"
    ? snapshotInfo.snapshots.map((entry) => entry.name)
    : (engineStatus.recentSnapshots || []);
  const newestSnapshot = snapshotInfo.snapshots[0] || (
    recentSnapshots[0]
      ? { name: recentSnapshots[0], createdAt: Date.now() }
      : null
  );
  let updatedConfig = config;
  writeLauncherLog(`IPC backup:run completed. ok=${result.ok} message=${result.message}`);
  writeRuntimeLog(`Backup run completed. ok=${result.ok} message=${result.message}`);
  publishBackupProgress({
    phase: result.ok ? "complete" : "finished-with-issue",
    jobName: "",
    step: 1,
    totalSteps: 1,
    percent: result.ok ? 100 : 100,
    detail: result.ok ? "Backup completed." : "Backup finished with an issue."
  });
  const statusPatch = {
    destinationStatus: result.ok
      ? (engineStatus.destinationStatus || "Connected")
      : deriveDestinationStatus(engineStatus.lastBackupMessage || result.message, false),
    lastBackupResult: result.ok
      ? (engineStatus.lastBackupResult === "warning" ? "warning" : "success")
      : "error",
    lastBackupMessage: engineStatus.lastBackupMessage || result.message,
    integrity: {
      ...defaultStatus().integrity,
      ...(engineStatus.integrity || {})
    },
    recentSnapshots
  };

  if (result.ok && newestSnapshot) {
    statusPatch.lastBackupAt = engineStatus.lastBackupAt || new Date(newestSnapshot.createdAt).toISOString();
    const synced = syncKnownDestinationsInConfig(config);
    updatedConfig = {
      ...synced.config,
      knownDestinations: synced.config.knownDestinations.map((entry) => (
        entry.id === config.destination.id
          ? {
              ...entry,
              lastSeenAt: new Date().toISOString(),
              lastSnapshotAt: statusPatch.lastBackupAt,
              lastSnapshotName: newestSnapshot?.name || entry.lastSnapshotName || null
            }
          : entry
      ))
    };
    writeJson(configPath, updatedConfig);
  }

  const status = mergeStatus(statusPatch);
  updateTrayStatus({ notify: true });
  return {
    status: publicStatus(status),
    health: summarizeProtectionForTray(updatedConfig, status),
    meta: appMeta(),
    driveInsights: buildDriveInsights(updatedConfig, inspectKnownDestinations(updatedConfig))
  };
}));

function checkedOneDrive(data, requestId, startedAt = 0) {
  if (typeof data?.checkedAt !== "string" || typeof requestId !== "string") return null;
  const time = Date.parse(data?.checkedAt);
  const locations = ["inside", "outside", "unknown"];
  if (data?.outcome !== "checked" || data.requestId !== requestId ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId) ||
      data.provider !== "OneDrive" || data.verificationScope !== "local-configuration" ||
      !Number.isFinite(time) || new Date(time).toISOString() !== data.checkedAt ||
      time < startedAt || time > Date.now() ||
      !["machine", "user", "absent"].includes(data.installation) ||
      typeof data.accountConfigured !== "boolean" || typeof data.running !== "boolean" ||
      !locations.includes(data.desktop) || !locations.includes(data.documents)) return null;

  const { outcome, provider, verificationScope, checkedAt, installation,
    accountConfigured, running, desktop, documents } = data;
  const ready = installation !== "absent" && accountConfigured && running &&
    desktop === "inside" && documents === "inside";
  return {
    outcome, requestId, provider, verificationScope, checkedAt, installation,
    accountConfigured, running, desktop, documents,
    level: ready ? "info" : "warning",
    summary: ready ? "OneDrive is running. Desktop and Documents are in OneDrive." : "Check OneDrive setup on this PC.",
    recommendations: ["Select the OneDrive cloud icon near the Windows clock to check upload progress."]
  };
}

// Keep this read-only protocol out of the generic launcher's diagnostic logs,
// progress channel, preview simulation and last-result-wins parsing.
function probeOneDrive() {
  if (process.platform !== "win32") return null;
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  const { configPath, statusPath } = dataPaths();
  const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise(resolve => {
    const child = spawn(exe, [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", path.join(WINDOWS_DIR, "check-cloud-health.ps1"),
      "-ConfigPath", configPath, "-StatusPath", statusPath, "-InteractiveCheck", "-RequestId", requestId
    ], { cwd: SHELL_WORK_DIR, windowsHide: true, timeout: 30000 });
    let stdout = "";
    let invalid = false;
    child.on("error", () => resolve(null));
    child.stderr.on("data", chunk => { if (chunk.length) invalid = true; });
    child.stdout.on("data", chunk => {
      if (stdout.length + chunk.length > 4096) invalid = true;
      if (!invalid) stdout += chunk.toString();
    });
    child.on("close", code => {
      const match = /^__OB_RESULT__:(.+)$/.exec(stdout.trim());
      if (invalid || code !== 0 || !match) return resolve(null);
      try {
        const data = JSON.parse(match[1]);
        resolve(Object.keys(data).length === 10 ? checkedOneDrive(data, requestId, startedAt) : null);
      } catch {
        resolve(null);
      }
    });
  });
}

ipcMain.handle("cloud:check", () => withMainBackupOperation(async () => {
  let cloud;
  try { cloud = await probeOneDrive(); } catch { cloud = null; }
  if (!cloud) {
    const prior = readJson(dataPaths().statusPath).cloud;
    const previous = prior?.outcome === "failed" ? prior.previous : prior;
    cloud = {
      outcome: "failed",
      previous: checkedOneDrive(previous, previous?.requestId),
      level: "error",
      summary: "OneDrive setup could not be checked.",
      recommendations: ["Try again or get help."]
    };
  }
  const status = mergeStatus({ cloud });
  updateTrayStatus({ notify: true });
  return { status: publicStatus(status), meta: appMeta() };
}));

ipcMain.handle("automation:install", () => withMainBackupOperation(async () => {
  assertLegacyAction();
  writeLauncherLog("IPC automation:install received.");
  writeRuntimeLog("Automation install requested.");
  const result = await runPowerShell("install-scheduled-backup.ps1");
  writeLauncherLog(`IPC automation:install completed. ok=${result.ok} message=${result.message}`);
  writeRuntimeLog(`Automation install completed. ok=${result.ok} message=${result.message}`);
  const status = mergeStatus({
    automation: {
      installedAt: result.ok ? new Date().toISOString() : null,
      message: result.message
    }
  });
  updateTrayStatus({ notify: true });
  return {
    ok: result.ok,
    message: result.message,
    status: publicStatus(status),
    meta: appMeta()
  };
}));

ipcMain.handle("updates:check", async (_event, configOverride = null) => {
  configureAutoUpdates(configOverride);

  if (!updateStatus.supported || !autoUpdater) {
    return {
      meta: appMeta()
    };
  }

  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    updateStatus = {
      ...updateStatus,
      checkedAt: new Date().toISOString(),
      message: summarizeUpdateError(error, currentUpdateChannel),
      updateAvailable: false,
      availableVersion: null,
      downloaded: false,
      downloadProgress: null
    };
    publishUpdateStatus();
  }

  return {
    meta: appMeta()
  };
});

ipcMain.handle("updates:download", async () => {
  configureAutoUpdates();

  if (!updateStatus.supported || !autoUpdater) {
    return {
      meta: appMeta()
    };
  }

  if (updateStatus.downloaded) {
    return {
      meta: appMeta()
    };
  }

  try {
    updateStatus = {
      ...updateStatus,
      checkedAt: new Date().toISOString(),
      message: `Downloading update${updateStatus.availableVersion ? ` ${updateStatus.availableVersion}` : ""}...`,
      downloading: true,
      downloaded: false,
      downloadProgress: updateStatus.downloadProgress || 0
    };
    publishUpdateStatus();
    await autoUpdater.downloadUpdate();
  } catch (error) {
    updateStatus = {
      ...updateStatus,
      checkedAt: new Date().toISOString(),
      message: `Update download failed: ${error.message}`,
      downloading: false,
      downloaded: false
    };
    publishUpdateStatus();
  }

  return {
    meta: appMeta()
  };
});

ipcMain.handle("updates:install", async () => {
  if (recovery.isCopying()) return {ok:false,message:'Wait for recovery to finish.'};
  configureAutoUpdates();

  if (!updateStatus.supported || !autoUpdater || !updateStatus.downloaded) {
    return {
      ok: false,
      meta: appMeta(),
      message: "No downloaded update is ready to install yet."
    };
  }

  updateStatus = {
    ...updateStatus,
    checkedAt: new Date().toISOString(),
    message: "Installing update and restarting the app..."
  };
  publishUpdateStatus();

  setTimeout(() => {
    if (!recovery.isCopying()) autoUpdater.quitAndInstall(false, true);
  }, 200);

  return {
    ok: true,
    meta: appMeta(),
    message: "Installing update and restarting the app..."
  };
});

ipcMain.handle("updates:open-releases", async () => {
  try {
    await shell.openExternal("https://github.com/onebitetechnology/OBTools-Automated-DataBackup/releases");
    return {
      ok: true,
      message: "Opened the GitHub releases page."
    };
  } catch (error) {
    return {
      ok: false,
      message: error.message
    };
  }
});

const customerCare = createCustomerCare({
  readSupport: () => readJson(dataPaths().configPath).support,
  hasMail: () => Boolean(app.getApplicationNameForProtocol('mailto:')),
  openExternal: url => shell.openExternal(url)
});

async function supportState() {
  const config = readJson(dataPaths().configPath);
  const status = readJson(dataPaths().statusPath);
  const incremental = getBackupFormat(config) === 2;
  const projection = incremental ? await backupService.getState() : {};
  const catalog = projection.catalog;
  if (catalog && catalog.destinationId !== config.destination.id) return {};
  const health = incremental ? await backupController.getHealth(projection) : {
    ...summarizeProtectionForTray(config, status), enabled:config.schedule?.enabled === true, schedule:config.schedule
  };
  const attempt = incremental ? projection.lastAttempt : {outcome:status.lastBackupResult};
  const connected = incremental
    ? catalog?.connection === 'connected' && catalog.volumeMatch === true && !catalog.lastKnown
    : status.destinationStatus === 'Connected';
  const drive = health.issues.find(issue => ['offline','wrong-drive'].includes(issue)) || (connected ? 'connected' : 'unknown');
  let freeBytes;
  const root = resolveDestinationRoot(config.destination);
  if (drive === 'connected' && /^[a-z]:\\$/i.test(root)) {
    try {
      const stats = await fs.promises.statfs(root);
      freeBytes = stats.bavail * stats.bsize;
    } catch { /* Show unknown rather than guessing. */ }
  }
  return {health, attempt, drive, freeBytes};
}

let supportRevision = 0;
ipcMain.handle('support:prepare', async () => {
  const revision = ++supportRevision;
  try {
    const state = await supportState().catch(() => ({}));
    if (revision !== supportRevision) throw Error();
    return customerCare.prepareSupport({...state, version:app.getVersion(), windows:os.release()});
  } catch {
    throw Error('Could not prepare support details.');
  }
});
ipcMain.handle('support:cancel', (_event,id) => customerCare.cancelSupport(id));
ipcMain.handle('support:draft', (_event,id) => customerCare.openDraft(id));
ipcMain.handle('support:contact', (_event,id) => customerCare.openContact(id));

ipcMain.handle("logs:open-folder", async () => {
  const { userDataDir } = dataPaths();

  if (!fs.existsSync(runtimeLogPath())) {
    writeRuntimeLog("Runtime log initialized.");
  }

  const result = await shell.openPath(userDataDir);
  if (result) {
    return {
      ok: false,
      message: `Could not open the logs folder. ${result}`
    };
  }

  return {
    ok: true,
    message: `Opened the logs folder: ${userDataDir}`
  };
});

ipcMain.handle("cloud:open-onedrive", async () => {
  const unavailable = { ok: false, message: "Could not open OneDrive. Try the Windows Start menu or get help." };
  if (process.platform !== "win32") return unavailable;
  for (const key of ["LOCALAPPDATA", "ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]) {
    const base = process.env[key];
    if (!base || !/^[a-z]:[\\/]/i.test(base)) continue;
    const folder = key === "LOCALAPPDATA" ? path.join("Microsoft", "OneDrive") : "Microsoft OneDrive";
    const exe = path.join(base, folder, "OneDrive.exe");
    try {
      if (!fs.statSync(exe, { throwIfNoEntry: false })?.isFile()) continue;
      return await shell.openPath(exe) === "" ? { ok: true, message: "OneDrive opened." } : unavailable;
    } catch {
      return unavailable;
    }
  }
  return unavailable;
});
