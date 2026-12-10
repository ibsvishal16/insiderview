/**
 * Tier 2: Local SQLite WAL App-State Engine (Built on Native `node:sqlite`).
 *
 * Handles low-latency transactional OLTP state:
 *  - App settings & broker preferences
 *  - Watchlists & symbol ordering
 *  - Workspace layouts & per-(instrument, timeframe) chart drawings
 *  - Indicator configurations
 *  - Price alerts & local paper trading orders/positions
 *
 * Market time-series (Candles, Time & Sales, Large Orders) are intentionally NEVER stored here;
 * they belong exclusively in DuckDB + Apache Parquet (`DuckDbMarketStore`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import type {
  StoredCatalogInstrument,
  StoredPaperOrder,
  StoredPaperPosition,
  StoredPriceAlert,
  StoredWatchlist,
} from './types';

export const APP_STATE_SCHEMA_VERSION = '1';

export interface SqliteIntegrityStatus {
  integrityOk: boolean;
  restoredFromBackup: boolean;
  lastBackupAtMs: number | null;
  backupCount: number;
}

export class SqliteAppStore {
  public readonly dbPath: string;
  private db: DatabaseSync | null = null;
  private readonly stmtCache = new Map<string, StatementSync>();
  private journalMode = 'wal';
  private integrityOk = true;
  private restoredFromBackup = false;
  private quarantinedFreshEmpty = false;
  private lastBackupAtMs: number | null = null;
  private backupCount = 0;
  private backupSeq = 0;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  private getBackupDir(): string {
    return path.join(path.dirname(this.dbPath), 'backups');
  }

  private runQuickCheck(db: DatabaseSync): boolean {
    try {
      const rows = db.prepare('PRAGMA quick_check;').all() as Array<{ quick_check?: string }>;
      return rows.length === 1 && String(rows[0]?.quick_check ?? '').toLowerCase() === 'ok';
    } catch {
      return false;
    }
  }

  private listBackupsDescending(): string[] {
    if (this.dbPath === ':memory:') return [];
    const dir = this.getBackupDir();
    if (!fs.existsSync(dir)) return [];
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => f.startsWith('app_state.') && f.endsWith('.sqlite3.bak'))
        .sort()
        .reverse()
        .map((f) => path.join(dir, f));
    } catch {
      return [];
    }
  }

  private isLikelyCorruptionError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return /quick_check failed|SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|file is not a database|malformed/i.test(
      msg,
    );
  }

  private quarantineCorruptDbFiles(): boolean {
    if (this.dbPath === ':memory:') return false;
    const stamp = `${Date.now()}.${process.pid}`;
    for (const suffix of ['', '-wal', '-shm']) {
      const src = `${this.dbPath}${suffix}`;
      if (!fs.existsSync(src)) continue;
      let cleared = false;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          fs.renameSync(src, `${src}.corrupt.${stamp}`);
          cleared = true;
          break;
        } catch {
          try {
            if (fs.existsSync(src)) fs.unlinkSync(src);
            cleared = true;
            break;
          } catch {
            // Retry briefly if Windows AV/handle is releasing
          }
        }
      }
      if (!cleared && fs.existsSync(src)) {
        // Refuse to copy a clean backup on top of a locked/remaining corrupt -wal/-shm file
        return false;
      }
    }
    return true;
  }

  private tryRestoreLatestVerifiedBackup(): boolean {
    const candidates = this.listBackupsDescending();
    for (const candidate of candidates) {
      let probe: DatabaseSync | null = null;
      try {
        probe = new DatabaseSync(candidate, { readOnly: true });
        const ok = this.runQuickCheck(probe);
        probe.close();
        probe = null;
        if (ok) {
          fs.copyFileSync(candidate, this.dbPath);
          return true;
        }
      } catch {
        try {
          probe?.close();
        } catch {
          // Ignore
        }
      }
    }
    return false;
  }

  private openAndConfigure(dbPath: string): DatabaseSync {
    const db = new DatabaseSync(dbPath);
    try {
      const jmRow = db.prepare('PRAGMA journal_mode = WAL;').get() as { journal_mode?: string } | undefined;
      this.journalMode = String(jmRow?.journal_mode ?? 'wal').toLowerCase();
      db.exec(`
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -16000;
        PRAGMA busy_timeout = 5000;
      `);
      return db;
    } catch (err) {
      // Close handle immediately so Windows releases the file lock before quarantine/rename runs!
      try {
        db.close();
      } catch {
        // Ignore close error
      }
      throw err;
    }
  }

  public open(): void {
    if (this.db) return;
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }

    let db: DatabaseSync | null = null;
    try {
      db = this.openAndConfigure(this.dbPath);
      const ok = this.runQuickCheck(db);
      if (!ok) {
        throw new Error('SQLite PRAGMA quick_check failed');
      }
      this.integrityOk = true;
    } catch (err) {
      try {
        db?.close();
      } catch {
        // Ignore close errors on corrupt handle
      }
      db = null;

      if (this.dbPath === ':memory:' || !this.isLikelyCorruptionError(err)) {
        // Rethrow transient locks (SQLITE_BUSY / EACCES / SQLITE_FULL) instead of quarantining a healthy DB!
        throw err;
      }

      // Quarantine corrupted DB + sidecars and auto-restore from newest verified rolling backup (if present)
      const cleared = this.quarantineCorruptDbFiles();
      const restored = cleared ? this.tryRestoreLatestVerifiedBackup() : false;
      this.restoredFromBackup = restored;
      this.quarantinedFreshEmpty = cleared && !restored;
      db = this.openAndConfigure(this.dbPath);
      this.integrityOk = this.runQuickCheck(db);
    }

    this.initSchema(db);
    this.db = db;
    this.backupCount = this.listBackupsDescending().length;
  }

  /**
   * Create an atomic, WAL-safe hot backup via `VACUUM INTO`, verify it with `PRAGMA quick_check`,
   * and prune old backups beyond `maxBackups`.
   */
  public createVerifiedBackup(maxBackups = 3): string | null {
    if (!this.db || this.dbPath === ':memory:') return null;
    const cap = Math.max(1, Math.floor(maxBackups));
    const dir = this.getBackupDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      this.backupSeq += 1;
      const seqStr = String(this.backupSeq).padStart(4, '0');
      const targetPath = path.join(dir, `app_state.${ts}.${process.pid}.${seqStr}.sqlite3.bak`);
      const sqlPath = targetPath.replace(/\\/g, '/').replace(/'/g, "''");
      this.db.exec(`VACUUM INTO '${sqlPath}';`);

      // Independently verify the generated backup is structurally healthy
      let verifyDb: DatabaseSync | null = null;
      try {
        verifyDb = new DatabaseSync(targetPath, { readOnly: true });
        const ok = this.runQuickCheck(verifyDb);
        verifyDb.close();
        verifyDb = null;
        if (!ok) {
          try {
            fs.unlinkSync(targetPath);
          } catch {
            // Ignore
          }
          return null;
        }
      } catch {
        try {
          verifyDb?.close();
        } catch {
          // Ignore
        }
        try {
          if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
        } catch {
          // Ignore
        }
        return null;
      }

      // Prune older backups beyond retention cap
      const allBackups = this.listBackupsDescending();
      for (let i = cap; i < allBackups.length; i += 1) {
        try {
          fs.unlinkSync(allBackups[i]);
        } catch {
          // Best-effort prune
        }
      }

      this.lastBackupAtMs = Date.now();
      this.backupCount = this.listBackupsDescending().length;
      return targetPath;
    } catch {
      return null;
    }
  }

  public shouldAllowBootBackup(): boolean {
    return this.integrityOk && !this.quarantinedFreshEmpty;
  }

  public getIntegrityStatus(): SqliteIntegrityStatus {
    return {
      integrityOk: this.integrityOk,
      restoredFromBackup: this.restoredFromBackup,
      lastBackupAtMs: this.lastBackupAtMs,
      backupCount: this.backupCount,
    };
  }

  private initSchema(db: DatabaseSync): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        category TEXT NOT NULL DEFAULT 'general',
        value_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_workspace_kv (
        key TEXT PRIMARY KEY,
        category TEXT NOT NULL DEFAULT 'workspace',
        value_json TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS watchlists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        symbols_json TEXT NOT NULL DEFAULT '[]',
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chart_drawings (
        instrument_id TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        drawings_json TEXT NOT NULL DEFAULT '[]',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (instrument_id, timeframe)
      );

      CREATE TABLE IF NOT EXISTS indicator_configs (
        scope_key TEXT PRIMARY KEY,
        configs_json TEXT NOT NULL DEFAULT '[]',
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS price_alerts (
        id TEXT PRIMARY KEY,
        instrument_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        condition TEXT NOT NULL,
        target_price REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        note TEXT,
        triggered_price REAL,
        created_at_ms INTEGER NOT NULL,
        triggered_at_ms INTEGER,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_price_alerts_inst_status
        ON price_alerts (instrument_id, status);

      CREATE TABLE IF NOT EXISTS paper_orders (
        id TEXT PRIMARY KEY,
        instrument_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        order_type TEXT NOT NULL,
        qty REAL NOT NULL,
        price REAL NOT NULL,
        stop_loss REAL,
        take_profit REAL,
        status TEXT NOT NULL,
        fill_price REAL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_paper_orders_status
        ON paper_orders (status, created_at_ms DESC);

      CREATE TABLE IF NOT EXISTS paper_positions (
        id TEXT PRIMARY KEY,
        instrument_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        qty REAL NOT NULL,
        entry_price REAL NOT NULL,
        current_price REAL NOT NULL,
        stop_loss REAL,
        take_profit REAL,
        realized_pnl REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'OPEN',
        opened_at_ms INTEGER NOT NULL,
        closed_at_ms INTEGER,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_paper_positions_status
        ON paper_positions (status, opened_at_ms DESC);

      CREATE TABLE IF NOT EXISTS instruments_catalog (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        display_name TEXT NOT NULL,
        asset_category TEXT NOT NULL,
        base_currency TEXT NOT NULL,
        quote_currency TEXT NOT NULL,
        data_provider TEXT NOT NULL,
        product_type TEXT NOT NULL,
        provider_symbol TEXT NOT NULL,
        provider_pair TEXT NOT NULL,
        margin_currency TEXT,
        pip_size REAL NOT NULL DEFAULT 0.01,
        price_precision INTEGER NOT NULL DEFAULT 2,
        quantity_precision INTEGER NOT NULL DEFAULT 4,
        is_active INTEGER NOT NULL DEFAULT 1,
        feed_status TEXT NOT NULL DEFAULT 'HTTP_REST',
        last_discovered_at TEXT,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_instruments_provider_product
        ON instruments_catalog (data_provider, product_type, is_active);
      CREATE INDEX IF NOT EXISTS idx_instruments_symbol
        ON instruments_catalog (symbol);
    `);

    db.prepare(
      `INSERT INTO schema_meta (key, value) VALUES ('schema_version', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(APP_STATE_SCHEMA_VERSION);
  }

  private ensureDb(): DatabaseSync {
    if (!this.db) {
      this.open();
    }
    return this.db!;
  }

  private stmt(sql: string): StatementSync {
    const db = this.ensureDb();
    let cached = this.stmtCache.get(sql);
    if (!cached) {
      if (this.stmtCache.size >= 256) {
        const oldestKey = this.stmtCache.keys().next().value;
        if (oldestKey !== undefined) {
          this.stmtCache.delete(oldestKey);
        }
      }
      cached = db.prepare(sql);
      this.stmtCache.set(sql, cached);
    }
    return cached;
  }

  private safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
    if (typeof raw !== 'string' || raw.length === 0) return fallback;
    try {
      const parsed = JSON.parse(raw) as T;
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  public checkpointPassive(): void {
    if (!this.db || this.dbPath === ':memory:') return;
    try {
      this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    } catch {
      // Best-effort non-blocking WAL checkpoint
    }
  }

  public getDiskUsageBytes(): {
    sizeBytes: number;
    walSizeBytes: number;
    shmSizeBytes: number;
    totalBytes: number;
  } {
    if (this.dbPath === ':memory:') {
      return { sizeBytes: 0, walSizeBytes: 0, shmSizeBytes: 0, totalBytes: 0 };
    }
    let sizeBytes = 0;
    let walSizeBytes = 0;
    let shmSizeBytes = 0;
    try {
      if (fs.existsSync(this.dbPath)) sizeBytes = fs.statSync(this.dbPath).size;
      const walPath = `${this.dbPath}-wal`;
      if (fs.existsSync(walPath)) walSizeBytes = fs.statSync(walPath).size;
      const shmPath = `${this.dbPath}-shm`;
      if (fs.existsSync(shmPath)) shmSizeBytes = fs.statSync(shmPath).size;
    } catch {
      // Ignore transient fs stat errors
    }
    return {
      sizeBytes,
      walSizeBytes,
      shmSizeBytes,
      totalBytes: sizeBytes + walSizeBytes + shmSizeBytes,
    };
  }

  public isOpen(): boolean {
    return this.db !== null;
  }

  public getJournalMode(): string {
    return this.journalMode;
  }

  public close(): void {
    this.stmtCache.clear();
    if (!this.db) return;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Best-effort WAL checkpoint on close
    }
    this.db.close();
    this.db = null;
  }

  // ---------------------------------------------------------------------------
  // 1. Generic App Settings (`app_settings`)
  // ---------------------------------------------------------------------------

  public getSetting(key: string): {
    key: string;
    exists: boolean;
    value: Record<string, unknown> | null;
    category: string | null;
    updatedAt: string | null;
  } {
    const row = this.stmt(
      'SELECT key, category, value_json, updated_at_ms FROM app_settings WHERE key = ?',
    ).get(key) as
      | { key: string; category: string; value_json: string; updated_at_ms: number }
      | undefined;

    if (!row) {
      return { key, exists: false, value: null, category: null, updatedAt: null };
    }
    const parsedVal = this.safeJsonParse<Record<string, unknown> | null>(row.value_json, null);
    if (!parsedVal || typeof parsedVal !== 'object' || Array.isArray(parsedVal)) {
      return { key, exists: false, value: null, category: null, updatedAt: null };
    }
    return {
      key: row.key,
      exists: true,
      value: parsedVal,
      category: row.category,
      updatedAt: new Date(row.updated_at_ms).toISOString(),
    };
  }

  public saveSetting(
    key: string,
    value: Record<string, unknown>,
    category = 'general',
  ): { status: string; key: string; category: string; updatedAt: string } {
    const nowMs = Date.now();
    this.stmt(
      `INSERT INTO app_settings (key, category, value_json, updated_at_ms)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         category = excluded.category,
         value_json = excluded.value_json,
         updated_at_ms = excluded.updated_at_ms`,
    ).run(key, category, JSON.stringify(value), nowMs);

    return {
      status: 'SAVED',
      key,
      category,
      updatedAt: new Date(nowMs).toISOString(),
    };
  }

  // ---------------------------------------------------------------------------
  // 2. User Workspace Key-Value State (`user_workspace_kv`)
  // ---------------------------------------------------------------------------

  public getAllWorkspaceKeys(): Record<string, { value: Record<string, unknown>; version: number; updatedAtMs: number }> {
    const rows = this.stmt(
      'SELECT key, value_json, version, updated_at_ms FROM user_workspace_kv',
    ).all() as Array<{ key: string; value_json: string; version: number; updated_at_ms: number }>;

    const result: Record<string, { value: Record<string, unknown>; version: number; updatedAtMs: number }> = {};
    for (const r of rows) {
      try {
        result[r.key] = {
          value: JSON.parse(r.value_json) as Record<string, unknown>,
          version: r.version,
          updatedAtMs: r.updated_at_ms,
        };
      } catch {
        // Ignore corrupted JSON entry
      }
    }
    return result;
  }

  public saveWorkspaceKey(
    key: string,
    value: Record<string, unknown>,
    category = 'workspace',
  ): { ok: true; key: string; version: number; updatedAtMs: number } {
    const nowMs = Date.now();
    const existing = this.stmt('SELECT version FROM user_workspace_kv WHERE key = ?').get(key) as
      | { version: number }
      | undefined;
    const nextVersion = (existing?.version ?? 0) + 1;

    this.stmt(
      `INSERT INTO user_workspace_kv (key, category, value_json, version, updated_at_ms)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         category = excluded.category,
         value_json = excluded.value_json,
         version = excluded.version,
         updated_at_ms = excluded.updated_at_ms`,
    ).run(key, category, JSON.stringify(value), nextVersion, nowMs);

    return { ok: true, key, version: nextVersion, updatedAtMs: nowMs };
  }

  // ---------------------------------------------------------------------------
  // 3. Watchlists (`watchlists`)
  // ---------------------------------------------------------------------------

  public listWatchlists(): StoredWatchlist[] {
    const rows = this.stmt(
      'SELECT id, name, symbols_json, sort_order, updated_at_ms FROM watchlists ORDER BY sort_order ASC, id ASC',
    ).all() as Array<{
      id: string;
      name: string;
      symbols_json: string;
      sort_order: number;
      updated_at_ms: number;
    }>;

    return rows.map((r) => {
      const parsedSymbols = this.safeJsonParse<unknown>(r.symbols_json, []);
      return {
        id: r.id,
        name: r.name,
        symbols: Array.isArray(parsedSymbols) ? parsedSymbols.map((s) => String(s)) : [],
        sortOrder: r.sort_order,
        updatedAtMs: r.updated_at_ms,
      };
    });
  }

  public upsertWatchlist(watchlist: Omit<StoredWatchlist, 'updatedAtMs'> & { updatedAtMs?: number }): StoredWatchlist {
    const nowMs = watchlist.updatedAtMs ?? Date.now();
    this.stmt(
      `INSERT INTO watchlists (id, name, symbols_json, sort_order, updated_at_ms)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         symbols_json = excluded.symbols_json,
         sort_order = excluded.sort_order,
         updated_at_ms = excluded.updated_at_ms`,
    ).run(
      watchlist.id,
      watchlist.name,
      JSON.stringify(watchlist.symbols),
      watchlist.sortOrder,
      nowMs,
    );

    return { ...watchlist, updatedAtMs: nowMs };
  }

  public deleteWatchlist(id: string): boolean {
    const res = this.stmt('DELETE FROM watchlists WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  // ---------------------------------------------------------------------------
  // 4. Chart Drawings & Indicator Configs
  // ---------------------------------------------------------------------------

  public getDrawings(instrumentId: string, timeframe: string): { drawings: unknown[]; version: number } {
    const cleanInst = instrumentId.trim().toUpperCase();
    const cleanTf = timeframe.trim();
    const row = this.stmt(
      'SELECT drawings_json, version FROM chart_drawings WHERE instrument_id = ? AND timeframe = ?',
    ).get(cleanInst, cleanTf) as { drawings_json: string; version: number } | undefined;

    if (!row) {
      return { drawings: [], version: 0 };
    }
    const parsedDrawings = this.safeJsonParse<unknown>(row.drawings_json, []);
    return {
      drawings: Array.isArray(parsedDrawings) ? parsedDrawings : [],
      version: row.version,
    };
  }

  public saveDrawings(instrumentId: string, timeframe: string, drawings: unknown[]): { version: number; updatedAtMs: number } {
    const cleanInst = instrumentId.trim().toUpperCase();
    const cleanTf = timeframe.trim();
    const nowMs = Date.now();
    const prev = this.stmt(
      'SELECT version FROM chart_drawings WHERE instrument_id = ? AND timeframe = ?',
    ).get(cleanInst, cleanTf) as { version: number } | undefined;
    const nextVersion = (prev?.version ?? 0) + 1;

    this.stmt(
      `INSERT INTO chart_drawings (instrument_id, timeframe, drawings_json, version, updated_at_ms)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(instrument_id, timeframe) DO UPDATE SET
         drawings_json = excluded.drawings_json,
         version = excluded.version,
         updated_at_ms = excluded.updated_at_ms`,
    ).run(cleanInst, cleanTf, JSON.stringify(drawings), nextVersion, nowMs);

    return { version: nextVersion, updatedAtMs: nowMs };
  }

  public getIndicatorConfigs(scopeKey = 'global'): unknown[] {
    const row = this.stmt('SELECT configs_json FROM indicator_configs WHERE scope_key = ?').get(scopeKey) as
      | { configs_json: string }
      | undefined;
    if (!row) return [];
    const parsed = this.safeJsonParse<unknown>(row.configs_json, []);
    return Array.isArray(parsed) ? parsed : [];
  }

  public saveIndicatorConfigs(configs: unknown[], scopeKey = 'global'): void {
    this.stmt(
      `INSERT INTO indicator_configs (scope_key, configs_json, updated_at_ms)
       VALUES (?, ?, ?)
       ON CONFLICT(scope_key) DO UPDATE SET
         configs_json = excluded.configs_json,
         updated_at_ms = excluded.updated_at_ms`,
    ).run(scopeKey, JSON.stringify(configs), Date.now());
  }

  // ---------------------------------------------------------------------------
  // 5. Price Alerts & Paper Trading State
  // ---------------------------------------------------------------------------

  public listPriceAlerts(instrumentId?: string, status?: string): StoredPriceAlert[] {
    let sql = 'SELECT * FROM price_alerts WHERE 1=1';
    const args: Array<string> = [];
    if (instrumentId) {
      sql += ' AND instrument_id = ?';
      args.push(instrumentId.trim().toUpperCase());
    }
    if (status) {
      sql += ' AND status = ?';
      args.push(status.trim().toUpperCase());
    }
    sql += ' ORDER BY created_at_ms DESC';

    const rows = this.stmt(sql).all(...args) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      instrumentId: String(r.instrument_id),
      symbol: String(r.symbol),
      condition: r.condition as StoredPriceAlert['condition'],
      targetPrice: Number(r.target_price),
      status: r.status as StoredPriceAlert['status'],
      note: r.note !== null && r.note !== undefined ? String(r.note) : null,
      triggeredPrice: r.triggered_price !== null && r.triggered_price !== undefined ? Number(r.triggered_price) : null,
      createdAtMs: Number(r.created_at_ms),
      triggeredAtMs: r.triggered_at_ms !== null && r.triggered_at_ms !== undefined ? Number(r.triggered_at_ms) : null,
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  public upsertPriceAlert(alert: StoredPriceAlert): StoredPriceAlert {
    this.stmt(
      `INSERT INTO price_alerts (
        id, instrument_id, symbol, condition, target_price, status, note,
        triggered_price, created_at_ms, triggered_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        note = excluded.note,
        triggered_price = excluded.triggered_price,
        triggered_at_ms = excluded.triggered_at_ms,
        updated_at_ms = excluded.updated_at_ms`,
    ).run(
      alert.id,
      alert.instrumentId.trim().toUpperCase(),
      alert.symbol.trim().toUpperCase(),
      alert.condition,
      alert.targetPrice,
      alert.status,
      alert.note,
      alert.triggeredPrice,
      alert.createdAtMs,
      alert.triggeredAtMs,
      alert.updatedAtMs,
    );
    return alert;
  }

  public upsertPaperOrder(order: StoredPaperOrder): void {
    this.stmt(
      `INSERT INTO paper_orders (
        id, instrument_id, symbol, side, order_type, qty, price,
        stop_loss, take_profit, status, fill_price, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        fill_price = excluded.fill_price,
        stop_loss = excluded.stop_loss,
        take_profit = excluded.take_profit,
        updated_at_ms = excluded.updated_at_ms`,
    ).run(
      order.id,
      order.instrumentId.trim().toUpperCase(),
      order.symbol.trim().toUpperCase(),
      order.side,
      order.orderType,
      order.qty,
      order.price,
      order.stopLoss,
      order.takeProfit,
      order.status,
      order.fillPrice,
      order.createdAtMs,
      order.updatedAtMs,
    );
  }

  public listPaperOrders(limit = 200): StoredPaperOrder[] {
    const rows = this.stmt(
      'SELECT * FROM paper_orders ORDER BY created_at_ms DESC LIMIT ?',
    ).all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      instrumentId: String(r.instrument_id),
      symbol: String(r.symbol),
      side: r.side as 'BUY' | 'SELL',
      orderType: r.order_type as StoredPaperOrder['orderType'],
      qty: Number(r.qty),
      price: Number(r.price),
      stopLoss: r.stop_loss !== null && r.stop_loss !== undefined ? Number(r.stop_loss) : null,
      takeProfit: r.take_profit !== null && r.take_profit !== undefined ? Number(r.take_profit) : null,
      status: r.status as StoredPaperOrder['status'],
      fillPrice: r.fill_price !== null && r.fill_price !== undefined ? Number(r.fill_price) : null,
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  public upsertPaperPosition(pos: StoredPaperPosition): void {
    this.stmt(
      `INSERT INTO paper_positions (
        id, instrument_id, symbol, side, qty, entry_price, current_price,
        stop_loss, take_profit, realized_pnl, status, opened_at_ms, closed_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        qty = excluded.qty,
        current_price = excluded.current_price,
        stop_loss = excluded.stop_loss,
        take_profit = excluded.take_profit,
        realized_pnl = excluded.realized_pnl,
        status = excluded.status,
        closed_at_ms = excluded.closed_at_ms,
        updated_at_ms = excluded.updated_at_ms`,
    ).run(
      pos.id,
      pos.instrumentId.trim().toUpperCase(),
      pos.symbol.trim().toUpperCase(),
      pos.side,
      pos.qty,
      pos.entryPrice,
      pos.currentPrice,
      pos.stopLoss,
      pos.takeProfit,
      pos.realizedPnl,
      pos.status,
      pos.openedAtMs,
      pos.closedAtMs,
      pos.updatedAtMs,
    );
  }

  public listPaperPositions(status?: 'OPEN' | 'CLOSED'): StoredPaperPosition[] {
    const rows = (status
      ? this.stmt('SELECT * FROM paper_positions WHERE status = ? ORDER BY opened_at_ms DESC').all(status)
      : this.stmt('SELECT * FROM paper_positions ORDER BY opened_at_ms DESC').all()) as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      instrumentId: String(r.instrument_id),
      symbol: String(r.symbol),
      side: r.side as 'BUY' | 'SELL',
      qty: Number(r.qty),
      entryPrice: Number(r.entry_price),
      currentPrice: Number(r.current_price),
      stopLoss: r.stop_loss !== null && r.stop_loss !== undefined ? Number(r.stop_loss) : null,
      takeProfit: r.take_profit !== null && r.take_profit !== undefined ? Number(r.take_profit) : null,
      realizedPnl: Number(r.realized_pnl),
      status: r.status as 'OPEN' | 'CLOSED',
      openedAtMs: Number(r.opened_at_ms),
      closedAtMs: r.closed_at_ms !== null && r.closed_at_ms !== undefined ? Number(r.closed_at_ms) : null,
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  public upsertInstrumentsBatch(instruments: readonly StoredCatalogInstrument[]): number {
    if (instruments.length === 0) return 0;
    const db = this.ensureDb();
    const now = Date.now();
    const stmt = this.stmt(
      `INSERT INTO instruments_catalog (
        id, symbol, display_name, asset_category, base_currency, quote_currency,
        data_provider, product_type, provider_symbol, provider_pair, margin_currency,
        pip_size, price_precision, quantity_precision, is_active, feed_status,
        last_discovered_at, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        symbol = excluded.symbol,
        display_name = excluded.display_name,
        asset_category = excluded.asset_category,
        base_currency = excluded.base_currency,
        quote_currency = excluded.quote_currency,
        data_provider = excluded.data_provider,
        product_type = excluded.product_type,
        provider_symbol = excluded.provider_symbol,
        provider_pair = excluded.provider_pair,
        margin_currency = excluded.margin_currency,
        pip_size = excluded.pip_size,
        price_precision = excluded.price_precision,
        quantity_precision = excluded.quantity_precision,
        is_active = excluded.is_active,
        feed_status = excluded.feed_status,
        last_discovered_at = excluded.last_discovered_at,
        updated_at_ms = excluded.updated_at_ms`,
    );

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const inst of instruments) {
        stmt.run(
          inst.id.trim().toUpperCase(),
          inst.symbol.trim().toUpperCase(),
          inst.displayName,
          inst.assetCategory,
          inst.baseCurrency,
          inst.quoteCurrency,
          inst.dataProvider.trim().toUpperCase(),
          inst.productType,
          inst.providerSymbol,
          inst.providerPair,
          inst.marginCurrency ?? null,
          Number.isFinite(inst.pipSize) ? inst.pipSize : 0.01,
          Number.isFinite(inst.pricePrecision) ? Math.floor(inst.pricePrecision) : 2,
          Number.isFinite(inst.quantityPrecision) ? Math.floor(inst.quantityPrecision) : 4,
          inst.isActive ? 1 : 0,
          inst.feedStatus || 'HTTP_REST',
          inst.lastDiscoveredAt ?? null,
          now,
        );
      }
      db.exec('COMMIT');
      return instruments.length;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  public listInstruments(filter?: {
    category?: string;
    provider?: string;
    productType?: string;
    search?: string;
  }): StoredCatalogInstrument[] {
    const clauses: string[] = ['is_active = 1'];
    const params: Array<string | number> = [];

    if (filter?.category && filter.category.toUpperCase() !== 'ALL') {
      const cat = filter.category.trim().toUpperCase();
      if (cat === 'SPOT' || cat === 'FUTURES') {
        clauses.push('product_type = ?');
        params.push(cat);
      } else if (cat === 'STOCK' || cat === 'INDEX') {
        clauses.push("asset_category = ? AND product_type NOT IN ('FUTURES', 'OPTIONS')");
        params.push(cat);
      } else {
        clauses.push('asset_category = ?');
        params.push(cat);
      }
    }
    if (filter?.provider && filter.provider.toUpperCase() !== 'ALL') {
      const prov = filter.provider.trim().toUpperCase();
      if (prov === 'BINANCE') {
        clauses.push("data_provider LIKE 'BINANCE%'");
      } else if (prov === 'COINDCX') {
        clauses.push("data_provider LIKE 'COINDCX%'");
      } else if (prov === 'EXNESS' || prov === 'EXNESS_API') {
        clauses.push("data_provider IN ('EXNESS_API', 'EXNESS')");
      } else {
        clauses.push('data_provider = ?');
        params.push(prov);
      }
    }
    if (filter?.productType && filter.productType.toUpperCase() !== 'ALL') {
      clauses.push('product_type = ?');
      params.push(filter.productType.trim().toUpperCase());
    }
    if (filter?.search && filter.search.trim()) {
      const pattern = `%${filter.search.trim().toUpperCase()}%`;
      clauses.push('(UPPER(symbol) LIKE ? OR UPPER(display_name) LIKE ? OR UPPER(id) LIKE ?)');
      params.push(pattern, pattern, pattern);
    }

    const sql = `
      SELECT *
      FROM instruments_catalog
      WHERE ${clauses.join(' AND ')}
      ORDER BY
        CASE symbol
          WHEN 'BTCUSDT' THEN 1
          WHEN 'ETHUSDT' THEN 2
          WHEN 'SOLUSDT' THEN 3
          WHEN 'BNBUSDT' THEN 4
          WHEN 'XRPUSDT' THEN 5
          ELSE 100
        END ASC,
        product_type ASC,
        symbol ASC
    `;
    const rows = this.stmt(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCatalogInstrumentRow(r));
  }

  private mapCatalogInstrumentRow(r: Record<string, unknown>): StoredCatalogInstrument {
    return {
      id: String(r.id),
      symbol: String(r.symbol),
      displayName: String(r.display_name),
      assetCategory: String(r.asset_category) as StoredCatalogInstrument['assetCategory'],
      baseCurrency: String(r.base_currency),
      quoteCurrency: String(r.quote_currency),
      dataProvider: String(r.data_provider),
      productType: String(r.product_type) as StoredCatalogInstrument['productType'],
      providerSymbol: String(r.provider_symbol),
      providerPair: String(r.provider_pair),
      marginCurrency: r.margin_currency !== null && r.margin_currency !== undefined ? String(r.margin_currency) : null,
      pipSize: Number(r.pip_size),
      pricePrecision: Number(r.price_precision),
      quantityPrecision: Number(r.quantity_precision),
      isActive: Boolean(r.is_active),
      feedStatus: String(r.feed_status),
      lastDiscoveredAt:
        r.last_discovered_at !== null && r.last_discovered_at !== undefined ? String(r.last_discovered_at) : null,
    };
  }

  /** Fast O(1) indexed lookup by canonical `id` or exact `symbol` (avoids full LIKE table scan). */
  public getFastLookupInstrument(
    instrumentId: string,
    symbolHint?: string,
    productType?: string,
  ): StoredCatalogInstrument | null {
    const cleanId = instrumentId.trim().toUpperCase();
    if (cleanId) {
      const byId = this.stmt(
        'SELECT * FROM instruments_catalog WHERE id = ? AND is_active = 1 LIMIT 1',
      ).get(cleanId) as Record<string, unknown> | undefined;
      if (byId) return this.mapCatalogInstrumentRow(byId);
    }
    const cleanSym = (symbolHint || instrumentId).trim().toUpperCase();
    if (!cleanSym) return null;
    if (productType) {
      const bySymProd = this.stmt(
        'SELECT * FROM instruments_catalog WHERE symbol = ? AND product_type = ? AND is_active = 1 LIMIT 1',
      ).get(cleanSym, productType.trim().toUpperCase()) as Record<string, unknown> | undefined;
      if (bySymProd) return this.mapCatalogInstrumentRow(bySymProd);
    }
    const bySym = this.stmt(
      'SELECT * FROM instruments_catalog WHERE symbol = ? AND is_active = 1 ORDER BY product_type ASC LIMIT 1',
    ).get(cleanSym) as Record<string, unknown> | undefined;
    return bySym ? this.mapCatalogInstrumentRow(bySym) : null;
  }

  public countInstruments(): number {
    return Number((this.stmt('SELECT COUNT(*) AS c FROM instruments_catalog WHERE is_active = 1').get() as { c: number }).c);
  }

  /**
   * Deactivate any catalog entries for a provider (matched by prefix, e.g. 'EXNESS')
   * whose `id` is NOT in `allowedIds`. Guarantees strict script allowlists even across
   * pre-existing SQLite databases.
   */
  public pruneProviderInstruments(providerPrefix: string, allowedIds: Iterable<string>): number {
    const db = this.ensureDb();
    const prefix = `${providerPrefix.trim().toUpperCase()}%`;
    const allowed = new Set(Array.from(allowedIds, (id) => String(id).trim().toUpperCase()));
    const rows = db
      .prepare('SELECT id FROM instruments_catalog WHERE UPPER(data_provider) LIKE ? AND is_active = 1')
      .all(prefix) as Array<{ id: string }>;

    const staleIds = rows
      .map((r) => String(r.id))
      .filter((id) => !allowed.has(id.toUpperCase()));
    if (staleIds.length === 0) return 0;

    const deactivateStmt = this.stmt(
      'UPDATE instruments_catalog SET is_active = 0, updated_at_ms = ? WHERE id = ?',
    );
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const id of staleIds) {
        deactivateStmt.run(now, id);
      }
      db.exec('COMMIT');
      return staleIds.length;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  public stats() {
    const db = this.ensureDb();
    const fkRow = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys?: number } | undefined;
    const wlCount = Number((this.stmt('SELECT COUNT(*) AS c FROM watchlists').get() as { c: number }).c);
    const alertCount = Number(
      (this.stmt("SELECT COUNT(*) AS c FROM price_alerts WHERE status = 'ACTIVE'").get() as { c: number }).c,
    );
    const posCount = Number(
      (this.stmt("SELECT COUNT(*) AS c FROM paper_positions WHERE status = 'OPEN'").get() as { c: number }).c,
    );
    const instCount = this.countInstruments();

    const disk = this.getDiskUsageBytes();

    return {
      connected: this.isOpen(),
      path: this.dbPath,
      journalMode: this.journalMode,
      foreignKeys: Boolean(fkRow?.foreign_keys),
      sizeBytes: disk.sizeBytes,
      walSizeBytes: disk.walSizeBytes + disk.shmSizeBytes,
      watchlistCount: wlCount,
      activeAlertCount: alertCount,
      openPositionCount: posCount,
      instrumentCount: instCount,
    };
  }
}
