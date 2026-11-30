import initSqlJs from "sql.js";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.join(moduleDir, "node_modules", "sql.js", "dist");

// sql.js keeps the database in memory and exports it back to disk after each
// mutation. This replaces node:sqlite, which Electron 22 (Node 16) lacks.
const SCHEMA = `
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS dishes (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    price TEXT NOT NULL DEFAULT '',
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    description TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '',
    content_html TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS packages (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    price TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS package_dishes (
    package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
    dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (package_id, dish_id)
  );

  CREATE TABLE IF NOT EXISTS publish_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hash TEXT NOT NULL,
    object_key TEXT NOT NULL,
    url TEXT NOT NULL,
    guest TEXT NOT NULL DEFAULT '',
    booking_date TEXT NOT NULL DEFAULT '',
    arrival_date TEXT NOT NULL DEFAULT '',
    booking_time TEXT NOT NULL DEFAULT '',
    party_size TEXT NOT NULL DEFAULT '',
    table_name TEXT NOT NULL DEFAULT '',
    package_name TEXT NOT NULL DEFAULT '',
    package_price TEXT NOT NULL DEFAULT '',
    dish_count INTEGER NOT NULL DEFAULT 0,
    dishes_json TEXT NOT NULL DEFAULT '[]',
    generated_at TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_records_id ON publish_records (id DESC);
  CREATE INDEX IF NOT EXISTS idx_records_hash ON publish_records (hash);
`;

const META_KEYS = ["restaurant", "copy", "template", "guest", "settings", "activePackageId", "currentStep", "currentView", "menuFilter"];

let sqlModulePromise = null;

function loadSqlModule() {
  if (!sqlModulePromise) {
    sqlModulePromise = initSqlJs({
      locateFile: (file) => path.join(wasmDir, file)
    });
  }
  return sqlModulePromise;
}

class SqlStatement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql;
  }

  all(...params) {
    const statement = this.database.raw.prepare(this.sql);
    try {
      if (params.length) statement.bind(params);
      const rows = [];
      while (statement.step()) rows.push(statement.getAsObject());
      return rows;
    } finally {
      statement.free();
    }
  }

  get(...params) {
    return this.all(...params)[0];
  }

  run(...params) {
    const db = this.database.raw;
    if (params.length) db.run(this.sql, params);
    else db.run(this.sql);
    const changes = db.getRowsModified();
    let lastInsertRowid = 0;
    const result = db.exec("SELECT last_insert_rowid() AS id");
    if (result[0]?.values?.[0]) lastInsertRowid = Number(result[0].values[0][0]);
    return { changes, lastInsertRowid };
  }
}

class SqliteDatabase {
  constructor(raw, filePath) {
    this.raw = raw;
    this.filePath = filePath;
    this.closed = false;
  }

  prepare(sql) {
    return new SqlStatement(this, sql);
  }

  exec(sql) {
    this.raw.exec(sql);
  }

  // Export the in-memory database to disk. A temp file + rename keeps a crash
  // from leaving a half-written database behind.
  persist() {
    if (this.closed) return;
    const data = Buffer.from(this.raw.export());
    const temporary = `${this.filePath}.tmp`;
    writeFileSync(temporary, data);
    try {
      renameSync(temporary, this.filePath);
    } catch (error) {
      // Some Windows setups (antivirus/indexer holding the target) reject the
      // replace-rename. Fall back to an in-place write rather than losing the
      // save, then clean up the temp file.
      writeFileSync(this.filePath, data);
      try {
        unlinkSync(temporary);
      } catch (cleanupError) {
        // Best effort.
      }
    }
  }

  close() {
    if (this.closed) return;
    this.persist();
    this.raw.close();
    this.closed = true;
  }
}

export async function openDatabase(filePath) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const walPath = `${filePath}-wal`;
  if (existsSync(walPath) && statSync(walPath).size > 0) {
    // sql.js cannot replay a WAL. Refuse rather than silently dropping rows.
    throw new Error("检测到未合并的 SQLite WAL 文件。请先在现代版应用中打开一次并正常退出，确认 workbench.db-wal 为 0 字节后再迁移到 Win7 版。");
  }
  const SQL = await loadSqlModule();
  let raw;
  if (existsSync(filePath)) {
    const bytes = readFileSync(filePath);
    raw = bytes.length ? new SQL.Database(new Uint8Array(bytes)) : new SQL.Database();
  } else {
    raw = new SQL.Database();
  }
  const database = new SqliteDatabase(raw, filePath);
  database.exec(SCHEMA);
  // Existing databases predate arrival_date; add it in place.
  const columns = database.prepare("PRAGMA table_info(publish_records)").all().map((column) => column.name);
  if (!columns.includes("arrival_date")) {
    database.exec("ALTER TABLE publish_records ADD COLUMN arrival_date TEXT NOT NULL DEFAULT ''");
  }
  database.persist();
  return database;
}

function readMeta(db, key, fallback) {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch (error) {
    return fallback;
  }
}

function writeMeta(db, key, value) {
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}

export function readState(db) {
  const marker = db.prepare("SELECT value FROM meta WHERE key = 'restaurant'").get();
  if (!marker) return null;
  const categories = db.prepare("SELECT id, name FROM categories ORDER BY position, id").all();
  const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
  const dishes = db.prepare("SELECT * FROM dishes ORDER BY position, id").all().map((dish) => ({
    id: dish.id,
    name: dish.name,
    price: dish.price,
    category: dish.category_id == null ? "" : categoryNames.get(dish.category_id) || "",
    description: dish.description,
    image: dish.image,
    contentHtml: dish.content_html
  }));
  const packages = db.prepare("SELECT * FROM packages ORDER BY position, id").all();
  const links = db.prepare("SELECT package_id, dish_id FROM package_dishes ORDER BY position, dish_id").all();
  const linksByPackage = new Map();
  links.forEach((link) => {
    if (!linksByPackage.has(link.package_id)) linksByPackage.set(link.package_id, []);
    linksByPackage.get(link.package_id).push(link.dish_id);
  });
  return {
    restaurant: readMeta(db, "restaurant", {}),
    copy: readMeta(db, "copy", {}),
    template: readMeta(db, "template", "classic"),
    guest: readMeta(db, "guest", {}),
    settings: readMeta(db, "settings", {}),
    activePackageId: readMeta(db, "activePackageId", null),
    currentStep: readMeta(db, "currentStep", 0),
    currentView: readMeta(db, "currentView", "invite"),
    menuFilter: readMeta(db, "menuFilter", "全部"),
    categories: categories.map((category) => category.name),
    dishes,
    menuPackages: packages.map((menuPackage) => ({
      id: menuPackage.id,
      name: menuPackage.name,
      price: menuPackage.price,
      description: menuPackage.description,
      dishIds: linksByPackage.get(menuPackage.id) || []
    }))
  };
}

export function writeState(db, state) {
  const categories = Array.isArray(state.categories) ? state.categories : [];
  const dishes = Array.isArray(state.dishes) ? state.dishes : [];
  const packages = Array.isArray(state.menuPackages) ? state.menuPackages : [];

  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM package_dishes");
    db.exec("DELETE FROM dishes");
    db.exec("DELETE FROM packages");
    db.exec("DELETE FROM categories");

    const categoryIds = new Map();
    const insertCategory = db.prepare("INSERT INTO categories (name, position) VALUES (?, ?)");
    categories.forEach((name, index) => {
      if (!name || categoryIds.has(name)) return;
      const result = insertCategory.run(String(name), index);
      categoryIds.set(String(name), Number(result.lastInsertRowid));
    });

    const insertDish = db.prepare("INSERT INTO dishes (id, name, price, category_id, description, image, content_html, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    const dishIds = new Set();
    dishes.forEach((dish, index) => {
      const id = Number(dish.id);
      if (!Number.isFinite(id) || dishIds.has(id)) return;
      dishIds.add(id);
      const categoryId = dish.category ? categoryIds.get(String(dish.category)) ?? null : null;
      insertDish.run(id, String(dish.name || ""), String(dish.price || ""), categoryId, String(dish.description || ""), String(dish.image || ""), String(dish.contentHtml || ""), index);
    });

    const insertPackage = db.prepare("INSERT INTO packages (id, name, price, description, position) VALUES (?, ?, ?, ?, ?)");
    const insertLink = db.prepare("INSERT INTO package_dishes (package_id, dish_id, position) VALUES (?, ?, ?)");
    const packageIds = new Set();
    packages.forEach((menuPackage, index) => {
      const id = Number(menuPackage.id);
      if (!Number.isFinite(id) || packageIds.has(id)) return;
      packageIds.add(id);
      insertPackage.run(id, String(menuPackage.name || ""), String(menuPackage.price || ""), String(menuPackage.description || ""), index);
      (Array.isArray(menuPackage.dishIds) ? menuPackage.dishIds : []).forEach((dishId, position) => {
        const numericId = Number(dishId);
        if (!dishIds.has(numericId)) return;
        insertLink.run(id, numericId, position);
      });
    });

    META_KEYS.forEach((key) => {
      const value = state[key];
      writeMeta(db, key, value === undefined ? null : value);
    });

    db.exec("COMMIT");
    db.persist();
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function listRecords(db, page = 1, pageSize = 8) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeSize = Math.min(100, Math.max(1, Number(pageSize) || 8));
  const total = db.prepare("SELECT COUNT(*) AS count FROM publish_records").get().count;
  const rows = db.prepare("SELECT * FROM publish_records ORDER BY id DESC LIMIT ? OFFSET ?").all(safeSize, (safePage - 1) * safeSize);
  return {
    total,
    page: safePage,
    pageSize: safeSize,
    records: rows.map((row) => ({
      id: row.id,
      hash: row.hash,
      key: row.object_key,
      url: row.url,
      guest: row.guest,
      date: row.booking_date,
      arrivalDate: row.arrival_date,
      time: row.booking_time,
      partySize: row.party_size,
      table: row.table_name,
      packageName: row.package_name,
      packagePrice: row.package_price,
      dishCount: row.dish_count,
      dishes: (() => {
        try {
          const parsed = JSON.parse(row.dishes_json);
          return Array.isArray(parsed) ? parsed : [];
        } catch (error) {
          return [];
        }
      })(),
      generatedAt: row.generated_at,
      expiresAt: row.expires_at
    }))
  };
}

export function latestRecord(db) {
  const row = db.prepare("SELECT * FROM publish_records ORDER BY id DESC LIMIT 1").get();
  if (!row) return null;
  return { guest: row.guest, url: row.url, generatedAt: row.generated_at, expiresAt: row.expires_at };
}

export function insertRecord(db, record) {
  const statement = db.prepare(`INSERT INTO publish_records
    (hash, object_key, url, guest, booking_date, arrival_date, booking_time, party_size, table_name, package_name, package_price, dish_count, dishes_json, generated_at, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const result = statement.run(
    String(record.hash || ""),
    String(record.key || ""),
    String(record.url || ""),
    String(record.guest || ""),
    String(record.date || ""),
    String(record.arrivalDate || ""),
    String(record.time || ""),
    String(record.partySize || ""),
    String(record.table || ""),
    String(record.packageName || ""),
    String(record.packagePrice || ""),
    Number(record.dishCount) || 0,
    JSON.stringify(Array.isArray(record.dishes) ? record.dishes : []),
    String(record.generatedAt || ""),
    String(record.expiresAt || ""),
    new Date().toISOString()
  );
  db.persist();
  return Number(result.lastInsertRowid);
}

export function deleteRecord(db, id) {
  const result = db.prepare("DELETE FROM publish_records WHERE id = ?").run(Number(id));
  db.persist();
  return Number(result.changes) > 0;
}

export function removeRecordByHash(db, hash) {
  db.prepare("DELETE FROM publish_records WHERE hash = ?").run(String(hash));
  db.persist();
}

export function recordCount(db) {
  return db.prepare("SELECT COUNT(*) AS count FROM publish_records").get().count;
}
