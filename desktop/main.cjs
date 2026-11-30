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
let quitting = false;
let restartTimer = null;
let restarting = false;

// Packaged builds keep their database and uploads in userData; development
// runs against the repository's data directory so both share the same state.
function dataDir() {
  return app.isPackaged ? path.join(app.getPath("userData"), "data") : path.join(appRoot, "data");
}

// Keep a small crash/restart trail next to the database. Window console output
// is invisible in a packaged build, so this file is the only postmortem.
function logServer(message) {
  try {
    const dir = dataDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "server.log"), `[${new Date().toISOString()}] ${message}\n`);
  } catch (error) {
    // Logging is best effort.
  }
}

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
  const dir = dataDir();
  if (app.isPackaged) seedWorkspace(dir);
  serverProcess = spawn(process.execPath, [path.join(appRoot, "server.mjs")], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PORT: String(port), INVITE_DATA_DIR: dir },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const child = serverProcess;
  child.stdout.on("data", (chunk) => {
    const line = String(chunk).trim();
    console.log(`[server] ${line}`);
    logServer(`[stdout] ${line}`);
  });
  child.stderr.on("data", (chunk) => {
    const line = String(chunk).trim();
    console.error(`[server] ${line}`);
    logServer(`[stderr] ${line}`);
  });
  child.on("exit", (code, signal) => {
    console.log(`[server] exited with ${code} (${signal})`);
    logServer(`server exited code=${code} signal=${signal}`);
    if (serverProcess === child) serverProcess = null;
    if (!quitting) scheduleRestart();
  });
  try {
    await waitForServer(port);
  } catch (error) {
    logServer(`server did not become ready: ${error.message}`);
    if (serverProcess === child) {
      child.kill();
      serverProcess = null;
    }
    throw error;
  }
  serverPort = port;
  logServer(`server ready on 127.0.0.1:${port}`);
  return port;
}

// The UI holds its own copy of the state, so a dead server is invisible until
// the next save or publish. Restart it, then reload the page onto the new port.
function scheduleRestart() {
  if (quitting || restartTimer || restarting) return;
  restartTimer = setTimeout(async () => {
    restartTimer = null;
    restarting = true;
    let port;
    try {
      port = await startServer();
    } catch (error) {
      logServer(`server restart failed: ${error.message}`);
      restarting = false;
      scheduleRestart();
      return;
    }
    restarting = false;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(`http://127.0.0.1:${port}/`).catch((error) => {
        logServer(`window reload after restart failed: ${error.message}`);
      });
    }
  }, 800);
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
      quitting = true;
      dialog.showErrorBox("启动失败", String(error?.message || error));
      stopServer();
      app.quit();
    }

    app.on("activate", () => {
      if (!mainWindow && serverPort) createWindow(serverPort);
    });
  });

  app.on("window-all-closed", () => {
    quitting = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    stopServer();
    app.quit();
  });

  app.on("before-quit", () => {
    quitting = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    stopServer();
  });
}
