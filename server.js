const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { inspectSnapshotsAtBaseRoot } = require("./backup-safety");

const ROOT = __dirname;
const ASSETS_DIR = path.join(ROOT, "assets");
const DATA_DIR = path.join(ROOT, "data");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");
const STATUS_PATH = path.join(DATA_DIR, "status.json");
const WINDOWS_DIR = path.join(ROOT, "windows");
const PORT = Number(process.env.PORT || 3200);
const PREVIEW_HOST = "127.0.0.1";
const SHELL_WORK_DIR = ROOT;
const APP_VERSION = require(path.join(ROOT, "package.json")).version;

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  return JSON.parse(raw);
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function defaultStatus() {
  return {
    lastBackupAt: null,
    lastBackupResult: null,
    lastBackupMessage: "No backups have been run yet.",
    destinationStatus: "Unknown",
    recentSnapshots: [],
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

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json"
  });
  response.end(JSON.stringify(payload));
}

function serveFile(response, filePath, type) {
  response.writeHead(200, { "Content-Type": type });
  response.end(fs.readFileSync(filePath));
}

function contentTypeFor(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".css") {
    return "text/css; charset=utf-8";
  }
  if (extension === ".js") {
    return "application/javascript; charset=utf-8";
  }
  if (extension === ".jpg" || extension === ".jpeg") {
    return "image/jpeg";
  }
  if (extension === ".png") {
    return "image/png";
  }
  if (extension === ".svg") {
    return "image/svg+xml";
  }
  return "application/octet-stream";
}

function resolvePreviewAssetPath(requestUrl) {
  try {
    const pathname = decodeURIComponent(new URL(requestUrl, "http://localhost").pathname);
    if (!pathname.startsWith("/assets/")) {
      return null;
    }

    const relativePath = pathname.slice("/assets/".length);
    if (!relativePath) {
      return null;
    }

    const assetPath = path.resolve(ASSETS_DIR, relativePath);
    return assetPath.startsWith(`${ASSETS_DIR}${path.sep}`) ? assetPath : null;
  } catch (_error) {
    return null;
  }
}

function mergeStatus(patch) {
  const next = {
    ...readJson(STATUS_PATH),
    ...patch
  };
  writeJson(STATUS_PATH, next);
  return next;
}

function appMeta() {
  return {
    version: APP_VERSION,
    isPackaged: false,
    updateStatus: {
      supported: false,
      checkedAt: null,
      message: "Update checks are available in the installed Windows app.",
      updateAvailable: false
    }
  };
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

  return "Issue Detected";
}

function resolveDestinationRoot(destination) {
  if (!destination) {
    return null;
  }

  if (destination.selectedPath) {
    return path.parse(destination.selectedPath).root || null;
  }

  if (destination.driveLetter) {
    return `${String(destination.driveLetter).replace(":", "")}:\\`;
  }

  return null;
}

function resolveDestinationBasePath(destination) {
  const destinationRoot = resolveDestinationRoot(destination);
  if (!destinationRoot) {
    return null;
  }

  const baseFolder = String(destination?.baseFolder || "").trim();
  return baseFolder ? path.join(destinationRoot, baseFolder) : destinationRoot;
}

function listRecentSnapshots(config) {
  const baseRoot = resolveDestinationBasePath(config?.destination);
  return inspectSnapshotsAtBaseRoot(baseRoot).snapshots.map((snapshot) => snapshot.name);
}

function simulateAction(scriptName) {
  const status = readJson(STATUS_PATH);
  const now = new Date();

  if (scriptName === "backup-engine.ps1") {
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
    writeJson(STATUS_PATH, status);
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
    writeJson(STATUS_PATH, status);
    return { ok: true, message: status.cloud.summary };
  }

  if (scriptName === "install-scheduled-backup.ps1") {
    status.automation = {
      installedAt: now.toISOString(),
      message: "Preview mode: Windows automation simulated."
    };
    writeJson(STATUS_PATH, status);
    return { ok: true, message: status.automation.message };
  }

  return { ok: true, message: `Preview mode: simulated ${scriptName}.` };
}

function runPowerShell(scriptName) {
  return new Promise((resolve) => {
    if (process.platform !== "win32") {
      resolve({
        ...simulateAction(scriptName),
        code: 0
      });
      return;
    }

    const scriptPath = path.join(WINDOWS_DIR, scriptName);
    const args = [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptPath,
      "-ConfigPath",
      CONFIG_PATH,
      "-StatusPath",
      STATUS_PATH
    ];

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

    const tryShell = (index) => {
      if (index >= resolvedShellCandidates.length) {
        const cmdCandidates = [
          process.env.ComSpec,
          path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe")
        ].filter(Boolean);
        const cmdPath = cmdCandidates.find((candidate) => fs.existsSync(candidate)) || "cmd.exe";
        const commandLine = `"powershell.exe" ${args.map((value) => `"${value}"`).join(" ")}`;
        const child = spawn(cmdPath, ["/d", "/s", "/c", commandLine], {
          cwd: SHELL_WORK_DIR,
          windowsHide: true
        });

        let stdout = "";
        let stderr = "";
        let settled = false;

        child.on("error", (error) => {
          if (settled) {
            return;
          }

          settled = true;
          resolve({
            ok: false,
            code: -1,
            message: `PowerShell could not be found on this Windows system. ${error.message}`
          });
        });

        child.stdout.on("data", (chunk) => {
          stdout += chunk.toString();
        });

        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString();
        });

        child.on("close", (code) => {
          if (settled) {
            return;
          }

          settled = true;
          resolve({
            ok: code === 0,
            code,
            message: stderr.trim() || stdout.trim() || `Exited with code ${code}.`
          });
        });
        return;
      }

      const child = spawn(resolvedShellCandidates[index], args, {
        cwd: SHELL_WORK_DIR,
        windowsHide: true
      });

      let stdout = "";
      let stderr = "";
      let settled = false;

      child.on("error", (error) => {
        if (settled) {
          return;
        }

        settled = true;
        if (error.code === "ENOENT") {
          tryShell(index + 1);
          return;
        }

        resolve({
          ok: false,
          code: -1,
          message: `Failed to launch PowerShell: ${error.message}`
        });
      });

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      child.on("close", (code) => {
        if (settled) {
          return;
        }

        settled = true;
        resolve({
          ok: code === 0,
          code,
          message: stderr.trim() || stdout.trim() || `Exited with code ${code}.`
        });
      });
    };

    tryShell(0);
  });
}

function parseRequestBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";

    request.on("data", (chunk) => {
      body += chunk.toString();
    });

    request.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });

    request.on("error", reject);
  });
}

async function handleApi(request, response) {
  // Web preview has no volume identity, confirmed task pause or v2 worker lane.
  // Never let preview configuration or simulation impersonate enrollment.
  const unsupportedBetaRoute = ["/api/enroll-incremental", "/api/open-backup-location"].includes(request.url);
  const previewConfig = readJson(CONFIG_PATH);
  const selectedFormat = previewConfig.destination?.backupFormatVersion ?? previewConfig.incrementalFormatVersion ?? 1;
  if (unsupportedBetaRoute || (selectedFormat !== 1 && request.method === "POST")) {
    sendJson(response, 409, { error: "Incremental actions are unavailable in web preview. Use the installed Windows app." });
    return;
  }
  if (request.method === "GET" && request.url === "/api/state") {
    sendJson(response, 200, {
      config: readJson(CONFIG_PATH),
      status: readJson(STATUS_PATH),
      meta: appMeta()
    });
    return;
  }

  if (request.method === "POST" && request.url === "/api/config") {
    const config = await parseRequestBody(request);
    if ((config.destination?.backupFormatVersion ?? config.incrementalFormatVersion ?? 1) !== 1 || config.betaTest ||
        (config.knownDestinations || []).some(destination => (destination.backupFormatVersion ?? 1) !== 1 || destination.volumeUniqueId || destination.manualBetaConfirmedAt)) {
      sendJson(response, 409, { error: "Incremental enrollment cannot be saved in preview. Use the installed Windows app." });
      return;
    }
    writeJson(CONFIG_PATH, config);
    sendJson(response, 200, {
      config,
      status: readJson(STATUS_PATH),
      meta: appMeta()
    });
    return;
  }

  if (request.method === "POST" && request.url === "/api/run-backup") {
    const config = readJson(CONFIG_PATH);
    const result = await runPowerShell("backup-engine.ps1");
    const simulatedSnapshots = readJson(STATUS_PATH).recentSnapshots || [];
    const status = mergeStatus({
      destinationStatus: deriveDestinationStatus(result.message, result.ok),
      lastBackupResult: result.ok ? "success" : "error",
      lastBackupMessage: result.message,
      recentSnapshots: process.platform === "win32" ? listRecentSnapshots(config) : simulatedSnapshots
    });
    sendJson(response, 200, { status, meta: appMeta() });
    return;
  }

  if (request.method === "POST" && request.url === "/api/check-cloud") {
    const result = await runPowerShell("check-cloud-health.ps1");
    const previousCloud = readJson(STATUS_PATH).cloud || {};
    const status = mergeStatus({
      cloud: {
        ...previousCloud,
        checkedAt: new Date().toISOString(),
        level: result.ok ? (previousCloud.level || "info") : "error",
        summary: result.message || (result.ok ? "Cloud configuration check completed." : "Cloud configuration check could not run."),
        verificationScope: result.ok ? (previousCloud.verificationScope || "local-configuration") : "local-configuration"
      }
    });
    sendJson(response, 200, { status, meta: appMeta() });
    return;
  }

  if (request.method === "POST" && request.url === "/api/install-automation") {
    const result = await runPowerShell("install-scheduled-backup.ps1");
    const status = mergeStatus({
      lastBackupMessage: result.message
    });
    sendJson(response, 200, { status, meta: appMeta() });
    return;
  }

  if (request.method === "POST" && request.url === "/api/restore-plan") {
    const restore = await parseRequestBody(request);
    const mode = restore.mode === "original" ? "original" : "alternate";
    sendJson(response, 200, {
      ok: true,
      message: "Preview mode: restore plan prepared.",
      plan: {
        mode,
        targetPath: mode === "original" ? "Original location" : "Preview restore folder",
        sourceFiles: 24,
        sourceBytes: 1024 * 1024 * 48,
        newFiles: 18,
        identicalFiles: 2,
        conflictingFiles: 4,
        newerCurrentFiles: 1,
        safetyCopyRequired: mode === "original",
        safetyCopyBytes: 1024 * 1024 * 32,
        freeBytes: 1024 * 1024 * 1024 * 100,
        enoughSpaceForSafetyCopy: true
      },
      meta: appMeta()
    });
    return;
  }

  if (request.method === "POST" && request.url === "/api/restore-snapshot") {
    sendJson(response, 200, {
      ok: true,
      message: "Preview mode: snapshot restore simulated.",
      notes: ["No files were changed in the Mac web preview."],
      meta: appMeta()
    });
    return;
  }

  if (request.method === "POST" && request.url === "/api/check-updates") {
    sendJson(response, 200, {
      meta: appMeta()
    });
    return;
  }

  sendJson(response, 404, { error: "Not found" });
}

const server = http.createServer(async (request, response) => {
  try {
    if (request.url === "/" || request.url === "/index.html") {
      serveFile(response, path.join(ROOT, "index.html"), "text/html; charset=utf-8");
      return;
    }

    if (request.url === "/styles.css") {
      serveFile(response, path.join(ROOT, "styles.css"), "text/css; charset=utf-8");
      return;
    }

    if (request.url === "/professional.css") {
      serveFile(response, path.join(ROOT, "professional.css"), "text/css; charset=utf-8");
      return;
    }

    if (request.url === "/app.js" || request.url === "/backup-view.js" || request.url === "/recovery-view.js" ||
        request.url === "/application-scan-view.js") {
      serveFile(response, path.join(ROOT, request.url.slice(1)), "application/javascript; charset=utf-8");
      return;
    }

    if (request.url.startsWith("/assets/")) {
      const assetPath = resolvePreviewAssetPath(request.url);
      if (!assetPath || !fs.existsSync(assetPath) || !fs.statSync(assetPath).isFile()) {
        sendJson(response, 404, { error: "Not found" });
        return;
      }

      serveFile(response, assetPath, contentTypeFor(assetPath));
      return;
    }

    if (request.url.startsWith("/api/")) {
      await handleApi(request, response);
      return;
    }

    sendJson(response, 404, { error: "Not found" });
  } catch (error) {
    sendJson(response, 500, { error: error.message });
  }
});

server.listen(PORT, PREVIEW_HOST, () => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const status = readJson(STATUS_PATH);
  if (
    (typeof status.lastBackupMessage === "string" && status.lastBackupMessage.startsWith("Preview mode:")) ||
    status.destinationStatus === "Preview Mode" ||
    (typeof status.cloud?.summary === "string" && status.cloud.summary.startsWith("Preview mode:")) ||
    (typeof status.automation?.message === "string" && status.automation.message.startsWith("Preview mode:"))
  ) {
    writeJson(STATUS_PATH, defaultStatus());
  }
  console.log(`One Bite Technology Backup Companion running at http://localhost:${PORT}`);
});
