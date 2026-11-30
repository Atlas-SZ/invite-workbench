#!/usr/bin/env node
// End-to-end smoke test: boots the local server against a throwaway database,
// exercises the state API and the render paths that do not need COS access.
// Run with: npm test
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 4300 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const dataDir = await mkdtemp(path.join(os.tmpdir(), "invite-smoke-"));

const demoState = {
  restaurant: { name: "云栖小馆", branch: "西溪店", address: "杭州市西湖区文二西路 88 号" },
  copy: { title: "诚邀您莅临", greeting: "尊敬的「周先生」您好！", bodyHtml: "<p>冬日围炉，恭候光临。</p>", closing: "期待与您相聚" },
  template: "classic",
  guest: { name: "周先生", date: "2026-12-20", arrivalDate: "2026-12-20", time: "18:30", partySize: "8位", table: "听松", packageId: 1 },
  settings: { appName: "邀请函工作台", ossPrefix: "invitations", expiryMonths: 6 },
  activePackageId: 1,
  currentStep: 3,
  currentView: "invite",
  menuFilter: "全部",
  categories: ["招牌菜"],
  dishes: [{ id: 1, name: "花胶炖鸡汤", price: "¥168", category: "招牌菜", description: "", image: "", contentHtml: "" }],
  menuPackages: [{ id: 1, name: "冬宴八席", price: "¥1680", description: "", dishIds: [1] }]
};

const server = spawn(process.execPath, ["server.mjs"], {
  cwd: root,
  env: { ...process.env, PORT: String(port), INVITE_DATA_DIR: dataDir, INVITE_SKIP_SEED: "1" },
  stdio: ["ignore", "pipe", "pipe"]
});
let serverLog = "";
server.stdout.on("data", (chunk) => { serverLog += chunk; });
server.stderr.on("data", (chunk) => { serverLog += chunk; });

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitForServer(timeoutMs = 15000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(`${base}/api/state`);
      if (response.ok) return;
    } catch (error) {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`server did not start in time\n${serverLog}`);
}

async function main() {
  await waitForServer();

  const empty = await (await fetch(`${base}/api/state`)).json();
  assert(empty.state === null, "fresh database should have no state");
  assert(empty.recordCount === 0, "fresh database should have no records");

  const save = await fetch(`${base}/api/state`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: demoState })
  });
  assert(save.ok, `saving state failed: ${save.status}`);

  const loaded = await (await fetch(`${base}/api/state`)).json();
  assert(loaded.state.restaurant.name === "云栖小馆", "restaurant name did not round-trip");
  assert(loaded.state.dishes.length === 1, "dish library did not round-trip");
  assert(loaded.state.menuPackages[0].dishIds[0] === 1, "package links did not round-trip");

  const records = await (await fetch(`${base}/api/records?page=1&pageSize=8`)).json();
  assert(records.total === 0 && Array.isArray(records.records), "records endpoint returned an unexpected shape");

  const page = await fetch(`${base}/`);
  assert(page.ok, "index page did not load");
  assert((await page.text()).includes("邀请函工作台"), "index page is missing the app shell");

  const qr = await fetch(`${base}/api/qrcode.png?size=240&data=${encodeURIComponent("https://example.com/invite.html")}`);
  assert(qr.ok && qr.headers.get("content-type") === "image/png", "QR endpoint did not return a PNG");

  const status = await (await fetch(`${base}/api/oss/status`)).json();
  assert(status.configured === false && status.missing.includes("TENCENT_SECRET_ID"), "COS status should report missing credentials");

  const publish = await fetch(`${base}/api/invitations/publish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ html: "<html></html>" })
  });
  assert(publish.status === 400, "publishing without a bucket should be rejected");
  assert((await publish.json()).code === "COS_BUCKET_MISSING", "publishing should report COS_BUCKET_MISSING");

  const traversal = await fetch(`${base}/uploads/..%2f..%2fpackage.json`);
  assert(traversal.status === 404 || traversal.status === 403, "upload path traversal should be blocked");

  // A locked or unreadable upload must not take the server down. This used to
  // crash the process on an unhandled read-stream error.
  const uploadsDir = path.join(dataDir, "uploads");
  await mkdir(uploadsDir, { recursive: true });
  const lockedPath = path.join(uploadsDir, "locked.txt");
  await writeFile(lockedPath, "locked");
  await chmod(lockedPath, 0o000);
  const locked = await fetch(`${base}/uploads/locked.txt`);
  await locked.text();
  assert([200, 404, 500].includes(locked.status), `unreadable upload returned ${locked.status}`);
  assert((await fetch(`${base}/api/state`)).ok, "server died while serving an unreadable upload");
  await chmod(lockedPath, 0o600);

  console.log("✓ state round-trips through SQLite");
  console.log("✓ index, records and QR endpoints respond");
  console.log("✓ missing COS credentials are reported, not guessed");
  console.log("✓ path traversal on /uploads is blocked");
  console.log("✓ an unreadable upload does not kill the server");
  console.log("smoke test passed");
}

try {
  await main();
} catch (error) {
  console.error(`smoke test failed: ${error.message}`);
  if (serverLog) console.error(serverLog.trim());
  process.exitCode = 1;
} finally {
  server.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 200));
  await rm(dataDir, { recursive: true, force: true });
}
