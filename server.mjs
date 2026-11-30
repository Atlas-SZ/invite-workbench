import http from "node:http";
import crypto from "node:crypto";
import { chmod, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { appendFileSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import COS from "cos-nodejs-sdk-v5";
import QRCode from "qrcode";
import { escapeAttr, injectShareMeta } from "./share.mjs";
import { deleteRecord, insertRecord, latestRecord, listRecords, openDatabase, readState, recordCount, removeRecordByHash, writeState } from "./db.mjs";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4173);
// The desktop shell points this at its userData directory, which is writable
// even when the app itself is packaged read-only.
const dataDir = process.env.INVITE_DATA_DIR ? path.resolve(process.env.INVITE_DATA_DIR) : path.join(rootDir, "data");
const envDir = process.env.INVITE_DATA_DIR ? dataDir : rootDir;
const uploadsDir = path.join(dataDir, "uploads");
let database = await openDatabase(path.join(dataDir, "workbench.db"));

function logStartup(message) {
  try {
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(path.join(dataDir, "startup.log"), `[${new Date().toISOString()}] ${message}\n`);
  } catch (error) {
    // Logging is best effort.
  }
}

// A local file that disappears or becomes unreadable (Windows file locks,
// antivirus, permissions) must never take the whole server down: a crash here
// used to leave the open UI pointing at a dead service, which surfaced as a
// bare "Failed to fetch" on the next action.
process.on("uncaughtException", (error) => {
  console.error("[uncaught]", error);
  logStartup(`uncaughtException: ${error?.stack || error}`);
});

process.on("unhandledRejection", (reason) => {
  console.error("[unhandled]", reason);
  logStartup(`unhandledRejection: ${reason?.stack || reason}`);
});

// A packaged build ships a demo workspace under seed/. Import it whenever the
// local database is missing or empty, so a fresh install always opens with data.
async function seedWorkspaceIfEmpty() {
  const seedDatabase = path.join(rootDir, "seed", "workbench.db");
  if (!existsSync(seedDatabase)) {
    logStartup("no seed database bundled");
    return;
  }
  let isEmpty = false;
  try {
    const row = database.prepare("SELECT COUNT(*) AS count FROM meta").get();
    isEmpty = !row || Number(row.count) === 0;
  } catch (error) {
    isEmpty = false;
  }
  if (!isEmpty) {
    logStartup("database already has data, seed skipped");
    return;
  }
  try {
    database.close();
  } catch (error) {
    // Ignore close errors; the files are removed below.
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      rmSync(path.join(dataDir, `workbench.db${suffix}`), { force: true });
    } catch (error) {
      // Ignore; the copy below will fail loudly if the file is still locked.
    }
  }
  mkdirSync(dataDir, { recursive: true });
  copyFileSync(seedDatabase, path.join(dataDir, "workbench.db"));
  const seedEnv = path.join(rootDir, "seed", ".env.local");
  const targetEnv = path.join(dataDir, ".env.local");
  if (existsSync(seedEnv) && !existsSync(targetEnv)) copyFileSync(seedEnv, targetEnv);
  database = await openDatabase(path.join(dataDir, "workbench.db"));
  console.log("[seed] imported demo workspace into", dataDir);
  logStartup(`seeded demo workspace from ${seedDatabase}`);
}

// Tests and clean demos set INVITE_SKIP_SEED=1 so the bundled demo workspace
// never leaks into a throwaway data directory.
if (process.env.INVITE_SKIP_SEED !== "1") await seedWorkspaceIfEmpty();
logStartup(`server starting: dataDir=${dataDir} port=${port}`);

loadEnvFile(path.join(envDir, ".env"));
loadEnvFile(path.join(envDir, ".env.local"));

// No bucket or domain is baked in: each deployment supplies its own through
// .env / .env.local or the workbench settings.
const defaultConfig = {
  bucket: process.env.COS_BUCKET || "",
  region: process.env.COS_REGION || "ap-shanghai",
  publicBaseUrl: process.env.COS_PUBLIC_BASE_URL || "",
  prefix: process.env.COS_PREFIX || "invitations",
  expiryMonths: Number(process.env.COS_EXPIRY_MONTHS || 6)
};

function loadEnvFile(filePath, override = false) {
  if (!existsSync(filePath)) return;
  const source = readFileSync(filePath, "utf8");
  source.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const separator = trimmed.indexOf("=");
    if (separator < 1) return;
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim().replace(/^['"]|['"]$/g, "");
    if (override && value) {
      process.env[key] = value;
    } else if (process.env[key] === undefined || process.env[key] === "") {
      process.env[key] = value;
    }
  });
}

function getCredentials() {
  loadEnvFile(path.join(envDir, ".env"));
  loadEnvFile(path.join(envDir, ".env.local"), true);
  return {
    SecretId: process.env.TENCENT_SECRET_ID || process.env.COS_SECRET_ID || "",
    SecretKey: process.env.TENCENT_SECRET_KEY || process.env.COS_SECRET_KEY || "",
    XCosSecurityToken: process.env.TENCENT_SESSION_TOKEN || process.env.COS_SESSION_TOKEN || ""
  };
}

function getConfig(body = {}) {
  const expiryMonths = Number(body.expiryMonths || defaultConfig.expiryMonths);
  return {
    bucket: String(body.bucket || defaultConfig.bucket).trim(),
    region: String(body.region || defaultConfig.region).trim(),
    publicBaseUrl: String(body.publicBaseUrl || defaultConfig.publicBaseUrl).replace(/\/$/, ""),
    prefix: normalizePrefix(body.prefix || defaultConfig.prefix),
    expiryMonths: Number.isFinite(expiryMonths) && expiryMonths > 0 ? expiryMonths : 6
  };
}

function normalizePrefix(value) {
  return String(value || "invitations").trim().replace(/^\/+|\/+$/g, "") || "invitations";
}

function createCosClient() {
  const credentials = getCredentials();
  if (!credentials.SecretId || !credentials.SecretKey) return null;
  return new COS(credentials);
}

const COS_ERROR_HINTS = {
  NoSuchBucket: "存储桶不存在，请检查桶名和地域",
  AccessDenied: "COS 拒绝访问，请检查密钥权限和桶策略",
  SignatureDoesNotMatch: "密钥与存储桶不匹配，请检查 SecretId / SecretKey",
  InvalidAccessKeyId: "SecretId 不存在或已失效",
  SecretIdNotFound: "SecretId 不存在",
  RequestTimeTooSkewed: "本机时间与 COS 服务器偏差过大，请校准系统时间"
};

function cosErrorMessage(error) {
  const hint = COS_ERROR_HINTS[error?.code];
  const detail = error?.message || "COS 请求失败";
  return hint ? `${hint}（${error.code}）` : detail;
}

function cosCall(client, method, params) {
  return new Promise((resolve, reject) => {
    client[method](params, (error, data) => {
      if (error) reject(error);
      else resolve(data || {});
    });
  });
}

async function directorySize(dir) {
  let total = 0;
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    return 0;
  }
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await directorySize(entryPath);
    else if (entry.isFile()) total += (await stat(entryPath)).size;
  }
  return total;
}

async function dataSize() {
  let size = await directorySize(uploadsDir);
  try {
    size += (await stat(path.join(dataDir, "workbench.db"))).size;
  } catch (error) {
    // Database file is created on first write.
  }
  return size;
}

// Images picked in the browser arrive as data URLs. Store them as files and
// keep only the path in SQLite, so the database stays small and backups simple.
async function materializeImage(value) {
  if (typeof value !== "string" || !value.startsWith("data:image/")) return value;
  const match = /^data:image\/([a-z0-9.+-]+);base64,(.+)$/i.exec(value);
  if (!match) return value;
  const extension = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
  const buffer = Buffer.from(match[2], "base64");
  const name = `${crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 20)}.${extension}`;
  await mkdir(uploadsDir, { recursive: true });
  await writeFile(path.join(uploadsDir, name), buffer);
  return `/uploads/${name}`;
}

async function materializeStateImages(state) {
  if (!state || typeof state !== "object") return state;
  const restaurant = state.restaurant && typeof state.restaurant === "object" ? state.restaurant : {};
  restaurant.logo = await materializeImage(restaurant.logo);
  restaurant.heroImage = await materializeImage(restaurant.heroImage);
  restaurant.backgroundImage = await materializeImage(restaurant.backgroundImage);
  restaurant.environmentImages = await Promise.all((Array.isArray(restaurant.environmentImages) ? restaurant.environmentImages : []).map(materializeImage));
  state.restaurant = restaurant;
  state.dishes = await Promise.all((Array.isArray(state.dishes) ? state.dishes : []).map(async (dish) => ({ ...dish, image: await materializeImage(dish.image) })));
  return state;
}

function safeUploadName(value) {
  const name = path.basename(String(value || ""));
  return name && name !== "." && name !== ".." ? name : "";
}

async function handleQrCode(res, requestUrl) {
  const data = requestUrl.searchParams.get("data") || "";
  if (!data || data.length > 900) {
    json(res, 400, { ok: false, message: "二维码内容无效" });
    return;
  }
  const size = Math.min(640, Math.max(120, Number(requestUrl.searchParams.get("size")) || 360));
  const buffer = await QRCode.toBuffer(data, { type: "png", width: size, margin: 1, color: { dark: "#15243bff", light: "#ffffffff" } });
  res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
  res.end(buffer);
}

async function handleState(res) {
  const state = readState(database);
  json(res, 200, {
    state,
    sizeBytes: await dataSize(),
    recordCount: recordCount(database),
    latestRecord: latestRecord(database)
  });
}

async function handleSaveState(req, res) {
  const body = await readJson(req);
  if (!body || typeof body.state !== "object" || !body.state) {
    json(res, 400, { ok: false, message: "缺少 state 数据" });
    return;
  }
  const state = await materializeStateImages(body.state);
  writeState(database, state);
  json(res, 200, { ok: true, sizeBytes: await dataSize() });
}

async function handleDeleteRecord(res, id) {
  const removed = deleteRecord(database, Number(id));
  json(res, removed ? 200 : 404, { ok: removed, message: removed ? "" : "记录不存在" });
}

async function handleRecords(res, requestUrl) {
  const page = Number(requestUrl.searchParams.get("page") || 1);
  const pageSize = Number(requestUrl.searchParams.get("pageSize") || 8);
  json(res, 200, listRecords(database, page, pageSize));
}

async function handleUpload(req, res) {
  const body = await readJson(req);
  const materialized = await materializeImage(String(body.data || ""));
  if (!materialized.startsWith("/uploads/")) {
    json(res, 400, { ok: false, message: "只支持图片 data URL" });
    return;
  }
  json(res, 200, { ok: true, path: materialized });
}

// Streams a file only after it opened successfully. Attaching an error handler
// and destroying the stream when the response goes away keeps a locked or
// deleted file from crashing the process.
function sendFile(res, filePath, headers) {
  const stream = createReadStream(filePath);
  let settled = false;
  stream.once("open", () => {
    if (res.writableEnded || res.destroyed) {
      stream.destroy();
      return;
    }
    settled = true;
    res.writeHead(200, headers);
    stream.pipe(res);
  });
  stream.on("error", (error) => {
    logStartup(`file read failed: ${filePath} (${error.code || error.message})`);
    if (settled || res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });
  res.on("close", () => {
    if (!stream.destroyed) stream.destroy();
  });
}

async function serveUpload(req, res, pathname) {
  const name = safeUploadName(decodeURIComponent(pathname.slice("/uploads/".length)));
  if (!name) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  const filePath = path.join(uploadsDir, name);
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) throw new Error("Not a file");
    sendFile(res, filePath, {
      "content-type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable"
    });
  } catch (error) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

function json(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*"
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024) throw new Error("请求内容超过 32 MB 限制");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function safeKey(value) {
  const key = String(value || "").trim().replace(/^\/+/, "");
  if (!key || key.includes("..") || key.includes("\\") || key.startsWith("http:")) {
    throw new Error("上传路径无效");
  }
  return key;
}

function publicUrl(baseUrl, key) {
  return `${baseUrl.replace(/\/$/, "")}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

function expiresAt(months) {
  const date = new Date();
  date.setMonth(date.getMonth() + months);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

async function ensureLifecycleRule(client, config) {
  const ruleId = `invite-expiry-${config.prefix.replace(/[^a-zA-Z0-9-]/g, "-")}`;
  const expiryDate = new Date();
  expiryDate.setMonth(expiryDate.getMonth() + config.expiryMonths);
  const days = Math.max(1, Math.ceil((Date.UTC(expiryDate.getFullYear(), expiryDate.getMonth(), expiryDate.getDate()) - Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate())) / 86_400_000));
  let existing = [];
  try {
    const current = await cosCall(client, "getBucketLifecycle", {
      Bucket: config.bucket,
      Region: config.region
    });
    existing = Array.isArray(current.Rules) ? current.Rules : [];
  } catch (error) {
    if (error.code !== "NoSuchLifecycleConfiguration") throw error;
  }
  const nextRule = {
    ID: ruleId,
    Status: "Enabled",
    Filter: { Prefix: `${config.prefix}/` },
    Expiration: { Days: days }
  };
  const rules = existing.filter((rule) => rule.ID !== ruleId);
  rules.push(nextRule);
  await cosCall(client, "putBucketLifecycle", {
    Bucket: config.bucket,
    Region: config.region,
    Rules: rules
  });
  return { ruleId, days };
}

async function handleStatus(res) {
  const credentials = getCredentials();
  const config = getConfig();
  const missing = [];
  if (!credentials.SecretId) missing.push("TENCENT_SECRET_ID");
  if (!credentials.SecretKey) missing.push("TENCENT_SECRET_KEY");
  json(res, 200, {
    configured: missing.length === 0,
    missing,
    bucket: config.bucket,
    region: config.region,
    publicBaseUrl: config.publicBaseUrl,
    prefix: config.prefix,
    credentialSource: credentials.XCosSecurityToken ? "temporary-sts" : "secret-id-key"
  });
}

async function handleSaveCredentials(req, res) {
  const body = await readJson(req);
  const secretId = String(body.secretId || "").trim();
  const secretKey = String(body.secretKey || "").trim();
  if (/[\r\n]/.test(secretId) || /[\r\n]/.test(secretKey)) {
    json(res, 400, { ok: false, message: "密钥格式无效" });
    return;
  }
  if (!secretId && !secretKey) {
    json(res, 400, { ok: false, message: "请至少填写一个 COS 密钥字段" });
    return;
  }

  await mkdir(envDir, { recursive: true });
  const envPath = path.join(envDir, ".env.local");
  let lines = [];
  try {
    lines = (await readFile(envPath, "utf8")).split(/\r?\n/);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const updates = new Map();
  if (secretId) updates.set("TENCENT_SECRET_ID", secretId);
  if (secretKey) updates.set("TENCENT_SECRET_KEY", secretKey);
  const found = new Set();
  const nextLines = lines.map((line) => {
    const separator = line.indexOf("=");
    if (separator < 1) return line;
    const key = line.slice(0, separator).trim();
    if (!updates.has(key)) return line;
    found.add(key);
    return `${key}=${updates.get(key)}`;
  });
  updates.forEach((value, key) => {
    if (!found.has(key)) nextLines.push(`${key}=${value}`);
  });
  const contents = `${nextLines.filter((line, index) => line || index < nextLines.length - 1).join("\n")}\n`;
  await writeFile(envPath, contents, { encoding: "utf8", mode: 0o600 });
  await chmod(envPath, 0o600);
  if (secretId) process.env.TENCENT_SECRET_ID = secretId;
  if (secretKey) process.env.TENCENT_SECRET_KEY = secretKey;
  json(res, 200, { ok: true });
}

async function handleTest(req, res) {
  const body = await readJson(req);
  const config = getConfig(body);
  if (!config.bucket) {
    json(res, 400, { ok: false, code: "COS_BUCKET_MISSING", message: "请先在工作台设置中配置 COS 存储桶" });
    return;
  }
  const client = createCosClient();
  if (!client) {
    json(res, 503, { ok: false, code: "COS_NOT_CONFIGURED", message: "请先在 .env.local 配置 TENCENT_SECRET_ID 和 TENCENT_SECRET_KEY" });
    return;
  }
  try {
    // Some publishing keys can write objects but cannot read bucket metadata,
    // so probe with a real write to a fixed health-check object.
    const probeKey = `${config.prefix}/.healthcheck.txt`;
    await cosCall(client, "putObject", {
      Bucket: config.bucket,
      Region: config.region,
      Key: probeKey,
      Body: Buffer.from(`ok ${new Date().toISOString()}`),
      ContentType: "text/plain"
    });
    json(res, 200, { ok: true, bucket: config.bucket, region: config.region, message: `COS 写入正常（测试对象：${probeKey}）` });
  } catch (error) {
    json(res, 502, { ok: false, code: error.code || "COS_CONNECTION_FAILED", message: cosErrorMessage(error) });
  }
}

async function handlePublish(req, res) {
  const body = await readJson(req);
  const config = getConfig(body);
  if (!config.bucket) {
    json(res, 400, { ok: false, code: "COS_BUCKET_MISSING", message: "请先在工作台设置或 .env 中配置 COS 存储桶" });
    return;
  }
  if (!config.publicBaseUrl) {
    json(res, 400, { ok: false, code: "PUBLIC_BASE_URL_MISSING", message: "请先在工作台设置中配置访问域名" });
    return;
  }
  const key = safeKey(body.key || `${config.prefix}/${new Date().getFullYear()}/guest.html`);
  if (!key.startsWith(`${config.prefix}/`)) {
    json(res, 400, { ok: false, code: "INVALID_OBJECT_PREFIX", message: `上传路径必须位于 ${config.prefix}/ 目录下` });
    return;
  }
  const html = String(body.html || "");
  if (!html) {
    json(res, 400, { ok: false, code: "HTML_REQUIRED", message: "没有可上传的 HTML 内容" });
    return;
  }
  const client = createCosClient();
  if (!client) {
    json(res, 503, { ok: false, code: "COS_NOT_CONFIGURED", message: "请先在 .env.local 配置 TENCENT_SECRET_ID 和 TENCENT_SECRET_KEY" });
    return;
  }
  // Publish progress is streamed as newline-delimited JSON so the UI can show
  // each COS step instead of waiting for the final response. Validation
  // failures above still return a normal JSON error.
  res.writeHead(200, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-store",
    "x-accel-buffering": "no"
  });
  res.on("error", () => {});
  const emit = (event) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`${JSON.stringify(event)}\n`);
  };
  try {
    const url = publicUrl(config.publicBaseUrl, key);
    const expiryLabel = expiresAt(config.expiryMonths);

    let coverUrl = "";
    const coverData = /^data:image\/(?:png|jpe?g);base64,(.+)$/i.exec(String(body.cover || ""));
    if (coverData) {
      emit({ stage: "upload-cover", status: "start" });
      const coverKey = key.replace(/\.html$/i, ".jpg");
      await cosCall(client, "putObject", {
        Bucket: config.bucket,
        Region: config.region,
        Key: coverKey,
        Body: Buffer.from(coverData[1], "base64"),
        ACL: "public-read",
        ContentType: "image/jpeg"
      });
      coverUrl = publicUrl(config.publicBaseUrl, coverKey);
      emit({ stage: "upload-cover", status: "done", detail: "已上传" });
    } else {
      emit({ stage: "upload-cover", status: "skipped", detail: "没有生成分享卡片" });
    }

    const share = body.share && typeof body.share === "object" ? body.share : {};
    const htmlOut = injectShareMeta(html, {
      url,
      coverUrl,
      title: share.title || "邀请函",
      description: share.description || ""
    });

    emit({ stage: "upload-html", status: "start" });
    await cosCall(client, "putObject", {
      Bucket: config.bucket,
      Region: config.region,
      Key: key,
      Body: Buffer.from(htmlOut, "utf8"),
      ACL: "public-read",
      ContentType: "text/html; charset=utf-8",
      Metadata: {
        "invite-expires-at": expiryLabel
      }
    });
    emit({ stage: "upload-html", status: "done", detail: "已上传" });

    // The publishing key may lack lifecycle permissions; that must not fail
    // an upload that already succeeded.
    emit({ stage: "lifecycle", status: "start" });
    let lifecycle;
    try {
      lifecycle = await ensureLifecycleRule(client, config);
      emit({ stage: "lifecycle", status: "done", detail: "过期规则已同步" });
    } catch (error) {
      lifecycle = { ok: false, code: error.code || "LIFECYCLE_FAILED", message: error.message || "生命周期规则未更新" };
      emit({ stage: "lifecycle", status: "skipped", detail: "过期规则未更新（密钥缺少生命周期权限）" });
    }
    const record = body.record && typeof body.record === "object" ? body.record : null;
    if (record) {
      emit({ stage: "record", status: "start" });
      const storedRecord = { ...record, key, url, expiresAt: expiryLabel };
      removeRecordByHash(database, String(storedRecord.hash || ""));
      insertRecord(database, storedRecord);
      emit({ stage: "record", status: "done", detail: "已记录" });
    } else {
      emit({ stage: "record", status: "skipped" });
    }
    emit({
      type: "result",
      payload: {
        ok: true,
        url,
        key,
        coverUrl,
        expiresAt: expiryLabel,
        recordCount: recordCount(database),
        lifecycle
      }
    });
    res.end();
  } catch (error) {
    emit({ type: "error", ok: false, code: error.code || "COS_UPLOAD_FAILED", message: cosErrorMessage(error) });
    res.end();
  }
}

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml"
};

async function serveStatic(req, res, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(rootDir, `.${requested}`);
  if (!filePath.startsWith(`${rootDir}${path.sep}`) && filePath !== rootDir) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) throw new Error("Not a file");
    sendFile(res, filePath, {
      "content-type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
      "cache-control": "no-store"
    });
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
      "access-control-allow-headers": "content-type"
    });
    res.end();
    return;
  }
  try {
    if (req.method === "GET" && requestUrl.pathname === "/api/state") return await handleState(res);
    if ((req.method === "PUT" || req.method === "POST") && requestUrl.pathname === "/api/state") return await handleSaveState(req, res);
    if (req.method === "GET" && requestUrl.pathname === "/api/records") return await handleRecords(res, requestUrl);
    const recordDeleteMatch = requestUrl.pathname.match(/^\/api\/records\/(\d+)$/);
    if (req.method === "DELETE" && recordDeleteMatch) return await handleDeleteRecord(res, Number(recordDeleteMatch[1]));
    if (req.method === "POST" && requestUrl.pathname === "/api/uploads") return await handleUpload(req, res);
    if (req.method === "GET" && requestUrl.pathname === "/api/qrcode.png") return await handleQrCode(res, requestUrl);
    if (req.method === "GET" && requestUrl.pathname === "/api/oss/status") return handleStatus(res);
    if (req.method === "POST" && requestUrl.pathname === "/api/oss/credentials") return await handleSaveCredentials(req, res);
    if (req.method === "POST" && requestUrl.pathname === "/api/oss/test") return await handleTest(req, res);
    if (req.method === "POST" && requestUrl.pathname === "/api/invitations/publish") return await handlePublish(req, res);
    if (req.method === "GET" && requestUrl.pathname.startsWith("/uploads/")) return await serveUpload(req, res, requestUrl.pathname);
    if (req.method === "GET") return await serveStatic(req, res, requestUrl.pathname);
    json(res, 405, { ok: false, message: "Method not allowed" });
  } catch (error) {
    json(res, 400, { ok: false, code: "INVALID_REQUEST", message: error.message || "请求无效" });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Invite workbench running at http://127.0.0.1:${port}`);
});
