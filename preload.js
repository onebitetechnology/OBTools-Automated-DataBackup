const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("onebiteDesktop", {
  getState: () => ipcRenderer.invoke("state:get"),
  displayOffsets: times => ipcRenderer.invoke("display:offsets", times),
  getHealth: () => ipcRenderer.invoke("health:get"),
  previewReplacement: letter => ipcRenderer.invoke("replacement:preview", letter),
  confirmReplacement: ({reviewId, confirmedDestination, confirmedLimitations}) =>
    ipcRenderer.invoke("replacement:confirm", {reviewId, confirmedDestination, confirmedLimitations}),
  selectKnownReplacement: ({knownId, letter}) => ipcRenderer.invoke("replacement:known", {knownId, letter}),
  reviewReplacementSchedule: () => ipcRenderer.invoke("replacement:schedule"),
  resolveReplacement: ({reviewId, choice, schedule}) => ipcRenderer.invoke("replacement:resolve", {reviewId, choice, schedule}),
  reviewAutomatic: () => ipcRenderer.invoke("health:review"),
  enableAutomatic: ({reviewId, schedule}) => ipcRenderer.invoke("health:enable", {reviewId, schedule}),
  disableAutomatic: () => ipcRenderer.invoke("health:disable"),
  onHealthGuide: callback => {
    const listener = () => callback();
    ipcRenderer.on("health:guide", listener);
    return () => ipcRenderer.removeListener("health:guide", listener);
  },
  saveConfig: (config) => ipcRenderer.invoke("config:save", config),
  runBackup: (options) => ipcRenderer.invoke("backup:run", options),
  enrollIncrementalTest: (request) => ipcRenderer.invoke("beta:enroll-incremental", request),
  refreshBackups: () => ipcRenderer.invoke("backups:refresh"),
  openBackupLocation: (request) => ipcRenderer.invoke("backups:open-location", request),
  checkCloud: () => ipcRenderer.invoke("cloud:check"),
  openOneDrive: () => ipcRenderer.invoke("cloud:open-onedrive"),
  installAutomation: () => ipcRenderer.invoke("automation:install"),
  checkForUpdates: (configOverride) => ipcRenderer.invoke("updates:check", configOverride),
  downloadUpdate: () => ipcRenderer.invoke("updates:download"),
  installUpdate: () => ipcRenderer.invoke("updates:install"),
  openReleasesPage: () => ipcRenderer.invoke("updates:open-releases"),
  prepareSupport: () => ipcRenderer.invoke("support:prepare"),
  openDraft: id => ipcRenderer.invoke("support:draft", id),
  openContact: id => ipcRenderer.invoke("support:contact", id),
  cancelSupport: id => ipcRenderer.invoke("support:cancel", id),
  onSupport: callback => {
    const listener = () => callback();
    ipcRenderer.on("support:show", listener);
    return () => ipcRenderer.removeListener("support:show", listener);
  },
  openLogsFolder: () => ipcRenderer.invoke("logs:open-folder"),
  onUpdateStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("updates:status", listener);
    return () => ipcRenderer.removeListener("updates:status", listener);
  },
  onBackupProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("backup:progress", listener);
    return () => ipcRenderer.removeListener("backup:progress", listener);
  },
  onStatusChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("status:changed", listener);
    return () => ipcRenderer.removeListener("status:changed", listener);
  },
  detectBrowsers: () => ipcRenderer.invoke("browsers:detect"),
  detectEmailData: () => ipcRenderer.invoke("email:detect"),
  detectUserFolders: () => ipcRenderer.invoke("folders:detect-user-folders"),
  analyzeStorage: () => ipcRenderer.invoke("storage:analyze"),
  pickPath: (type) => ipcRenderer.invoke("job:pick-path", type),
  inspectPath: (targetPath) => ipcRenderer.invoke("job:inspect-path", targetPath),
  pickDestinationFolder: () => ipcRenderer.invoke("destination:pick-folder"),
  pickBrandingLogo: () => ipcRenderer.invoke("branding:pick-logo"),
  scanApplications: (mode,runId) => ipcRenderer.invoke("application:scan", mode,runId),
  onApplicationProgress: callback => {
    const listener = (_event,progress) => {
      if (!progress || Array.isArray(progress) || !Object.hasOwn(progress,"runId") || !Object.hasOwn(progress,"phase") ||
          typeof progress.runId !== "string" ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(progress.runId) ||
          !["browsers","mail","folders","selections"].includes(progress.phase)) return;
      const counted = Object.hasOwn(progress,"foldersChecked");
      if (Object.keys(progress).length !== (counted ? 3 : 2)) return;
      if (counted && (progress.phase !== "folders" || !Number.isInteger(progress.foldersChecked) ||
          progress.foldersChecked < 0 || progress.foldersChecked > 250000)) return;
      callback(progress);
    };
    ipcRenderer.on("application:progress",listener);
    return () => ipcRenderer.removeListener("application:progress",listener);
  },
  cancelApplicationScan: () => ipcRenderer.invoke("application:cancel"),
  chooseRecoveryDrive: () => ipcRenderer.invoke("recovery:choose"),
  listRecovery: payload => ipcRenderer.invoke("recovery:list", payload),
  reviewRecovery: payload => ipcRenderer.invoke("recovery:review", payload),
  runRecovery: payload => ipcRenderer.invoke("recovery:run", payload),
  cancelRecovery: payload => ipcRenderer.invoke("recovery:cancel", payload),
  openRecoveredFolder: payload => ipcRenderer.invoke("recovery:open", payload),
  onRecoveryProgress: callback => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("recovery:progress", listener);
    return () => ipcRenderer.removeListener("recovery:progress", listener);
  },
  planRestore: (payload) => ipcRenderer.invoke("restore:plan", payload),
  restoreSnapshot: (payload) => ipcRenderer.invoke("restore:run", payload)
});
