const { app, BrowserWindow, dialog, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

const appRoot = path.join(__dirname, "..");
let serverProcess = null;
let mainWindow = null;
let serverPort = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function waitForServer(port, timeoutMs = 25000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const request = http.get({ host: "127.0.0.1", port, path: "/api/state", timeout: 1500 }, (response) => {
        response.resume();
        resolve();
      });
      request.on("timeout", () => request.destroy());
      request.on("error", () => {
        if (Date.now() - startedAt > timeoutMs) reject(new Error("本地服务启动超时"));
        else setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

function databaseIsEmpty(dbPath) {
  try {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("SELECT COUNT(*) AS count FROM meta").get();
    db.close();
    return !row || Number(row.count) === 0;
  } catch (error) {
    // Never overwrite a database we cannot inspect.
    return false;
  }
}

// First launch of a packaged build copies the bundled demo workspace (database
// and, for private builds, .env.local) into the writable userData directory.
// An existing but empty database (created by an older build) is replaced too,
// so upgrading from a build without demo data still shows the demo.
function seedWorkspace(dataDir) {
  const dbPath = path.join(dataDir, "workbench.db");
  const hasDatabase = fs.existsSync(dbPath);
  if (hasDatabase && !databaseIsEmpty(dbPath)) {
    console.log("[seed] existing database kept");
    return false;
  }
  const seedDir = path.join(appRoot, "seed");
  if (!fs.existsSync(seedDir)) return false;
  fs.mkdirSync(dataDir, { recursive: true });
  if (hasDatabase) {
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        fs.rmSync(`${dbPath}${suffix}`, { force: true });
      } catch (error) {
        // Ignore: the copy below will fail loudly if the file is still locked.
      }
    }
  }
  for (const entry of fs.readdirSync(seedDir)) {
    fs.cpSync(path.join(seedDir, entry), path.join(dataDir, entry), { recursive: true, force: false });
  }
  console.log(`[seed] copied demo workspace to ${dataDir}`);
  return true;
}

async function startServer() {
  const port = await freePort();
  // Packaged builds keep their database and uploads in userData; development
  // runs against the repository's data directory so both share the same state.
  const dataDir = app.isPackaged ? path.join(app.getPath("userData"), "data") : path.join(appRoot, "data");
  if (app.isPackaged) seedWorkspace(dataDir);
  serverProcess = spawn(process.execPath, [path.join(appRoot, "server.mjs")], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PORT: String(port), INVITE_DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"]
  });
  serverProcess.stdout.on("data", (chunk) => console.log(`[server] ${String(chunk).trim()}`));
  serverProcess.stderr.on("data", (chunk) => console.error(`[server] ${String(chunk).trim()}`));
  serverProcess.on("exit", (code) => {
    console.log(`[server] exited with ${code}`);
    serverProcess = null;
  });
  await waitForServer(port);
  serverPort = port;
  return port;
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    title: "邀请函工作台",
    backgroundColor: "#15243b",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`http://127.0.0.1:${port}`)) {
      event.preventDefault();
      shell.openExternal(url).catch(() => {});
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function stopServer() {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const port = await startServer();
      createWindow(port);
    } catch (error) {
      dialog.showErrorBox("启动失败", String(error?.message || error));
      stopServer();
      app.quit();
    }

    app.on("activate", () => {
      if (!mainWindow && serverPort) createWindow(serverPort);
    });
  });

  app.on("window-all-closed", () => {
    stopServer();
    app.quit();
  });

  app.on("before-quit", stopServer);
}
