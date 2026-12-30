const packageJson = require("./package.json");

const inferredChannel = /-beta/i.test(packageJson.version) ? "beta" : "latest";
const releaseChannel = process.env.OBTOOLS_RELEASE_CHANNEL || inferredChannel;
const releaseType = process.env.OBTOOLS_RELEASE_TYPE || (releaseChannel === "beta" ? "prerelease" : "release");
if (inferredChannel === "beta" && (releaseChannel !== "beta" || releaseType !== "prerelease")) {
  throw new Error("Beta versions must use the beta channel and prerelease publication.");
}

module.exports = {
  appId: "ca.onebitetechnology.backupcompanion",
  productName: "DataSafe",
  generateUpdatesFilesForAllChannels: releaseChannel !== "beta",
  files: [
    "app.js",
    "assets/**/*",
    "backup-safety.js",
    "backup-format.js",
    "backup-catalog.js",
    "backup-service.js",
    "application-scan.js",
    "application-scan-view.js",
    "recovery-service.js",
    "backup-health.js",
    "backup-controller.js",
    "health-runtime.js",
    "customer-care.js",
    "backup-view.js",
    "recovery-view.js",
    "index.html",
    "main.js",
    "preload.js",
    "server.js",
    "styles.css",
    "professional.css"
  ],
  extraResources: [
    {
      from: "data",
      to: "data"
    },
    {
      from: "windows",
      to: "windows"
    }
  ],
  asar: true,
  win: {
    icon: "assets/datasafe-mark.png",
    target: [
      {
        target: "nsis",
        arch: ["x64"]
      }
    ],
    artifactName: "OBTools-Automated-Backups-Setup-${version}.${ext}",
    publish: [
      {
        provider: "github",
        owner: "onebitetechnology",
        repo: "OBTools-Automated-DataBackup",
        channel: releaseChannel,
        releaseType
      }
    ]
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    deleteAppDataOnUninstall: false,
    shortcutName: "DataSafe"
  }
};
