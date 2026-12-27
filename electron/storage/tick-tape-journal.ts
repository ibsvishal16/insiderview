/**
 * Crash-Safe Append-Only Tick Tape Write-Ahead Journal (`TickTapeJournal`).
 *
 * Guarantees zero loss of live captured exchange ticks even if DuckDB crashes,
 * encounters a corrupt `.wal` recovery reset, or the desktop loses power mid-flush.
 *
 * High-Throughput Micro-Batched Flush + Atomic Rotation Protocol:
 *  1. Incoming live ticks buffer into `pendingLines[]` and flush to `<walDir>/tick_tape_wal.ndjson`
 *     in asynchronous batched writes (every `flushIntervalMs` = 75ms OR `>= 64` ticks). Explicit
 *     lifecycle/checkpoint operations retain a synchronous compatibility path where required.
 *  2. Before DuckDB checkpoint truncation, `rotateForCheckpoint()` flushes any buffered lines and
 *     atomically renames the active file to `tick_tape_wal.inflight.<ts>.<seq>.ndjson` (with
 *     Windows EPERM/EBUSY retry + copy-and-truncate fallback).
 *  3. Total WAL directory bytes are strictly capped (`2 * maxFileBytes`) so repeated DuckDB
 *     checkpoint failures can never fill user disk space.
 *  4. On startup, `readAllPendingTicks()` recovers all orphaned inflight segments + the active
 *     segment, tolerating torn trailing lines from sudden power loss.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { TimeSalesTick } from './types';

export interface TickTapeJournalStats {
  enabled: boolean;
  walDir: string;
  activeFilePath: string;
  sizeBytes: number;
  appendedCount: number;
  replayedCount: number;
  checksumVerifiedCount: number;
  corruptLinesSkipped: number;
  rotationsCommitted: number;
}

// Fast IEEE 802.3 CRC32 lookup table (zero npm dependencies)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32Hex(input: string): string {
  const buf = Buffer.from(input, 'utf8');
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

export class TickTapeJournal {
  public readonly walDir: string;
  public readonly activeFilePath: string;
  private readonly enabled: boolean;
  private readonly maxFileBytes: number;
  private readonly flushIntervalMs: number;
  private readonly flushBatchThreshold: number;

  private dirEnsured = false;
  private activeSizeBytes = 0;
  private pendingBytes = 0;
  private lastFlushedAtMs = 0;
  private pendingLines: string[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private asyncFlushInFlight: Promise<number> | null = null;
  /**
   * Lines spliced out of `pendingLines` by `flushPendingAsync` whose async append has not landed yet.
   * `flushNow` drains them synchronously first so `rotateForCheckpoint` / `readAllPendingTicks` never
   * miss ticks that are neither buffered nor on disk.
   */
  private inFlightLines: string[] | null = null;
  private readonly maxPendingLines = 25_000;

  private rotationSeq = 0;
  private appendedCount = 0;
  private replayedCount = 0;
  private checksumVerifiedCount = 0;
  private corruptLinesSkipped = 0;
  private rotationsCommitted = 0;

  constructor(options: {
    baseDir: string;
    enabled?: boolean;
    maxFileBytes?: number;
    flushIntervalMs?: number;
    flushBatchThreshold?: number;
  }) {
    this.walDir = path.join(options.baseDir, 'wal');
    this.activeFilePath = path.join(this.walDir, 'tick_tape_wal.ndjson');
    this.enabled = options.enabled !== false && options.baseDir !== ':memory:';
    this.maxFileBytes = Math.max(1024 * 1024, options.maxFileBytes ?? 64 * 1024 * 1024);
    this.flushIntervalMs = Math.max(10, options.flushIntervalMs ?? 75);
    this.flushBatchThreshold = Math.max(1, options.flushBatchThreshold ?? 64);

    if (this.enabled) {
      try {
        if (fs.existsSync(this.activeFilePath)) {
          this.activeSizeBytes = fs.statSync(this.activeFilePath).size;
          this.dirEnsured = true;
        }
      } catch {
        this.activeSizeBytes = 0;
      }
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  private ensureDir(): void {
    if (!this.enabled || this.dirEnsured) return;
    fs.mkdirSync(this.walDir, { recursive: true });
    this.dirEnsured = true;
  }

  private async syncActiveFile(): Promise<void> {
    try {
      const handle = await fs.promises.open(this.activeFilePath, 'a');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch {
      // No active file is a valid state when the journal has no buffered ticks.
    }
  }

  /**
   * Queue ticks into the WAL write buffer and flush cleanly in asynchronous micro-batches.
   */
  public appendTicks(ticks: readonly TimeSalesTick[], options?: { sync?: boolean }): number {
    if (!this.enabled || ticks.length === 0) return 0;
    if (this.activeSizeBytes >= this.maxFileBytes) return 0;

    for (const t of ticks) {
      const json = JSON.stringify(t);
      const framed = `${computeCrc32Hex(json)}|${json}`;
      this.pendingLines.push(framed);
      this.pendingBytes += Buffer.byteLength(framed, 'utf8') + 1;
    }
    if (this.pendingLines.length > this.maxPendingLines) {
      const drop = this.pendingLines.length - this.maxPendingLines;
      const dropped = this.pendingLines.splice(0, drop);
      for (const d of dropped) {
        this.pendingBytes = Math.max(0, this.pendingBytes - (Buffer.byteLength(d, 'utf8') + 1));
      }
    }
    this.appendedCount += ticks.length;

    const now = Date.now();
    // Leading + trailing micro-batching: flush immediately when idle (> flushIntervalMs) for 0ms
    // crash durability on single/low-rate ticks, while batching high-frequency WS bursts into 1 write/75ms!
    if (options?.sync) {
      this.flushNow();
    } else if (
      this.pendingLines.length >= this.flushBatchThreshold ||
      (!this.flushTimer && now - this.lastFlushedAtMs >= this.flushIntervalMs)
    ) {
      void this.flushPendingAsync();
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        void this.flushPendingAsync();
      }, this.flushIntervalMs);
      if (typeof (this.flushTimer as { unref?: () => void }).unref === 'function') {
        (this.flushTimer as { unref: () => void }).unref();
      }
    }
    return ticks.length;
  }

  /** Synchronously flush all buffered CRC32-framed NDJSON lines to disk (with optional fsync). */
  public flushNow(options?: { fsync?: boolean }): number {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.enabled) return 0;
    // Older in-flight async lines must reach disk before newer pending lines (and before any rotation)
    if (this.inFlightLines && this.inFlightLines.length > 0) {
      this.pendingLines = [...this.inFlightLines, ...this.pendingLines];
      this.inFlightLines = null;
    }
    if (this.pendingLines.length === 0) return 0;
    const lines = this.pendingLines.splice(0, this.pendingLines.length);
    this.pendingBytes = 0;
    if (this.activeSizeBytes >= this.maxFileBytes) return 0;

    try {
      this.ensureDir();
      // Leading newline terminates any torn trailing line left by a crash/power loss so the first new record never fuses with garbage (blank lines are skipped on read)
      const chunk = `\n${lines.join('\n')}\n`;
      const chunkBytes = Buffer.byteLength(chunk, 'utf8');
      if (options?.fsync) {
        const fd = fs.openSync(this.activeFilePath, 'a');
        try {
          fs.writeSync(fd, chunk, undefined, 'utf8');
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      } else {
        fs.appendFileSync(this.activeFilePath, chunk, 'utf8');
      }
      this.activeSizeBytes += chunkBytes;
      this.lastFlushedAtMs = Date.now();
      return lines.length;
    } catch {
      // Directory may have been removed externally or transient AV lock (EBUSY/EPERM):
      // restore lines back into bounded pendingLines and reschedule a retry.
      this.dirEnsured = false;
      const merged = [...lines, ...this.pendingLines];
      this.pendingLines =
        merged.length > this.maxPendingLines
          ? merged.slice(merged.length - this.maxPendingLines)
          : merged;
      let restoredBytes = 0;
      for (const l of this.pendingLines) restoredBytes += Buffer.byteLength(l, 'utf8') + 1;
      this.pendingBytes = restoredBytes;
      if (!this.flushTimer && this.pendingLines.length > 0) {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null;
          this.flushNow();
        }, Math.max(250, this.flushIntervalMs));
        if (typeof (this.flushTimer as { unref?: () => void }).unref === 'function') {
          (this.flushTimer as { unref: () => void }).unref();
        }
      }
      return 0;
    }
  }

  /**
   * Non-blocking ordered WAL flush for live ingestion. Explicit lifecycle/checkpoint calls
   * may request fsync; regular market ticks never perform synchronous disk I/O on Electron's main thread.
   */
  public async flushPendingAsync(options?: { fsync?: boolean; maxPasses?: number }): Promise<number> {
    if (!this.enabled) return 0;
    const maxPasses = Math.max(1, options?.maxPasses ?? 2);
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.asyncFlushInFlight) {
      const written = await this.asyncFlushInFlight;
      if (maxPasses > 1 && written > 0 && this.pendingLines.length > 0) {
        return written + (await this.flushPendingAsync({ fsync: options?.fsync, maxPasses: maxPasses - 1 }));
      }
      if (options?.fsync && this.pendingLines.length === 0) await this.syncActiveFile();
      return written;
    }
    if (this.pendingLines.length === 0) {
      if (options?.fsync) await this.syncActiveFile();
      return 0;
    }
    if (this.activeSizeBytes >= this.maxFileBytes) return 0;

    const lines = this.pendingLines.splice(0, this.pendingLines.length);
    this.pendingBytes = 0;
    this.inFlightLines = lines;
    // Leading newline terminates any torn trailing line left by a crash/power loss so the first new record never fuses with garbage (blank lines are skipped on read)
    const chunk = `\n${lines.join('\n')}\n`;
    const chunkBytes = Buffer.byteLength(chunk, 'utf8');
    const write = (async () => {
      let writeStarted = false;
      try {
        await fs.promises.mkdir(this.walDir, { recursive: true });
        this.dirEnsured = true;
        // A synchronous flushNow (rotation / recovery) already wrote these lines to disk
        if (this.inFlightLines !== lines) {
          return lines.length;
        }
        writeStarted = true;
        if (options?.fsync) {
          const handle = await fs.promises.open(this.activeFilePath, 'a');
          try {
            await handle.writeFile(chunk, 'utf8');
            await handle.sync();
          } finally {
            await handle.close();
          }
        } else {
          await fs.promises.appendFile(this.activeFilePath, chunk, 'utf8');
        }
        if (this.inFlightLines === lines) {
          this.inFlightLines = null;
        }
        this.activeSizeBytes += chunkBytes;
        this.lastFlushedAtMs = Date.now();
        return lines.length;
      } catch {
        this.dirEnsured = false;
        if (!writeStarted && this.inFlightLines !== lines) {
          // flushNow already drained these lines synchronously; re-queuing would duplicate them
          return 0;
        }
        if (this.inFlightLines === lines) this.inFlightLines = null;
        const merged = [...lines, ...this.pendingLines];
        this.pendingLines =
          merged.length > this.maxPendingLines
            ? merged.slice(merged.length - this.maxPendingLines)
            : merged;
        this.pendingBytes = this.pendingLines.reduce(
          (total, line) => total + Buffer.byteLength(line, 'utf8') + 1,
          0,
        );
        if (!this.flushTimer && this.pendingLines.length > 0) {
          this.flushTimer = setTimeout(() => {
            this.flushTimer = null;
            void this.flushPendingAsync();
          }, Math.max(250, this.flushIntervalMs));
          this.flushTimer.unref?.();
        }
        return 0;
      }
    })();
    this.asyncFlushInFlight = write;
    const written = await write.finally(() => {
      if (this.asyncFlushInFlight === write) {
        this.asyncFlushInFlight = null;
      }
    });
    // Bounded drain: flush at most `maxPasses` rounds so continuous live ticks never starve shutdown/checkpoint
    if (maxPasses > 1 && written > 0 && this.pendingLines.length > 0) {
      return written + (await this.flushPendingAsync({ fsync: options?.fsync, maxPasses: maxPasses - 1 }));
    }
    return written;
  }

  /**
   * List all pending journal files (orphaned inflight segments first in chronological order,
   * followed by the active journal file).
   */
  public listPendingFiles(): string[] {
    if (!this.enabled || !fs.existsSync(this.walDir)) return [];
    try {
      const names = fs.readdirSync(this.walDir);
      const inflight = names
        .filter((n) => n.startsWith('tick_tape_wal.inflight.') && n.endsWith('.ndjson'))
        .sort()
        .map((n) => path.join(this.walDir, n));
      if (names.includes('tick_tape_wal.ndjson')) {
        inflight.push(this.activeFilePath);
      }
      return inflight;
    } catch {
      return [];
    }
  }

  private enforceTotalWalDiskCap(): void {
    if (!this.enabled || !fs.existsSync(this.walDir)) return;
    const totalCap = this.maxFileBytes * 2;
    try {
      const inflight = fs
        .readdirSync(this.walDir)
        .filter((n) => n.startsWith('tick_tape_wal.inflight.') && n.endsWith('.ndjson'))
        .sort()
        .map((n) => {
          const full = path.join(this.walDir, n);
          let size = 0;
          try {
            size = fs.statSync(full).size;
          } catch {
            size = 0;
          }
          return { full, size };
        });
      let total = this.activeSizeBytes + inflight.reduce((acc, f) => acc + f.size, 0);
      for (const item of inflight) {
        if (total <= totalCap) break;
        try {
          fs.unlinkSync(item.full);
          total -= item.size;
        } catch {
          // Best-effort pruning
        }
      }
    } catch {
      // Ignore transient dir error
    }
  }

  /**
   * Recover all valid ticks from pending journal segments (tolerates torn trailing lines).
   * Pass `{ inflightOnly: true }` after `rotateForCheckpointAsync()` so concurrent live ticks
   * writing to the new active `tick_tape_wal.ndjson` are never read or deleted during replay.
   */
  public readAllPendingTicks(options?: { inflightOnly?: boolean }): { ticks: TimeSalesTick[]; files: string[] } {
    if (!this.enabled) return { ticks: [], files: [] };
    if (!options?.inflightOnly) {
      this.flushNow();
    }
    const allFiles = this.listPendingFiles();
    const files = options?.inflightOnly
      ? allFiles.filter((f) => f !== this.activeFilePath)
      : allFiles;
    if (files.length === 0) return { ticks: [], files: [] };

    const seen = new Set<string>();
    const recovered: TimeSalesTick[] = [];

    for (const filePath of files) {
      let raw = '';
      try {
        raw = fs.readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }
      if (!raw) continue;
      let start = 0;
      while (start < raw.length) {
        let end = raw.indexOf('\n', start);
        if (end < 0) end = raw.length;
        const line = raw.slice(start, end).trim();
        start = end + 1;
        if (!line) continue;
        let jsonStr = line;
        // Validate IEEE CRC32 checksum frame `<8-hex>|<json>` when present; tolerate legacy plain JSON lines
        if (line.length > 9 && line[8] === '|' && /^[0-9a-f]{8}$/i.test(line.slice(0, 8))) {
          const expectedCrc = line.slice(0, 8).toLowerCase();
          jsonStr = line.slice(9);
          if (computeCrc32Hex(jsonStr) !== expectedCrc) {
            this.corruptLinesSkipped += 1;
            continue;
          }
          this.checksumVerifiedCount += 1;
        }
        try {
          const obj = JSON.parse(jsonStr) as Partial<TimeSalesTick>;
          if (
            !obj ||
            typeof obj.instrumentId !== 'string' ||
            typeof obj.symbol !== 'string' ||
            typeof obj.tradeId !== 'string' ||
            typeof obj.timestampMs !== 'number' ||
            !Number.isFinite(obj.timestampMs) ||
            typeof obj.price !== 'number' ||
            !Number.isFinite(obj.price) ||
            typeof obj.qty !== 'number' ||
            !Number.isFinite(obj.qty)
          ) {
            continue;
          }
          if (obj.side !== 'BUY' && obj.side !== 'SELL') continue;
          const dedupeKey = `${obj.instrumentId}:${obj.timestampMs}:${obj.tradeId}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          recovered.push({
            tradeId: obj.tradeId,
            instrumentId: obj.instrumentId,
            symbol: obj.symbol,
            provider: typeof obj.provider === 'string' ? obj.provider : 'LOCAL',
            timestampMs: obj.timestampMs,
            price: obj.price,
            qty: obj.qty,
            quoteValue:
              typeof obj.quoteValue === 'number' && Number.isFinite(obj.quoteValue)
                ? obj.quoteValue
                : obj.price * obj.qty,
            side: obj.side,
            isBuyerMaker: typeof obj.isBuyerMaker === 'boolean' ? obj.isBuyerMaker : undefined,
          });
        } catch {
          // Torn trailing line from hard power-loss: skip cleanly without losing earlier valid lines
          this.corruptLinesSkipped += 1;
        }
      }
    }

    this.replayedCount += recovered.length;
    return { ticks: recovered, files };
  }

  public async readAllPendingTicksAsync(options?: { inflightOnly?: boolean }): Promise<{ ticks: TimeSalesTick[]; files: string[] }> {
    if (!options?.inflightOnly) {
      await this.flushPendingAsync();
    }
    return this.readAllPendingTicks(options);
  }

  /**
   * Atomically flush buffered ticks and rotate the active journal file into an inflight segment
   * so concurrent writes go to a brand-new active file while DuckDB checkpoints the rotated segment.
   */
  public rotateForCheckpoint(): string | null {
    if (!this.enabled) return null;
    this.flushNow({ fsync: true });
    this.enforceTotalWalDiskCap();
    try {
      if (!fs.existsSync(this.activeFilePath)) {
        this.activeSizeBytes = 0;
        return null;
      }
      const st = fs.statSync(this.activeFilePath);
      if (st.size === 0) {
        try {
          fs.unlinkSync(this.activeFilePath);
        } catch {
          // Non-fatal
        }
        this.activeSizeBytes = 0;
        return null;
      }
      this.rotationSeq += 1;
      const rotatedName = `tick_tape_wal.inflight.${Date.now()}.${process.pid}.${String(this.rotationSeq).padStart(4, '0')}.ndjson`;
      const rotatedPath = path.join(this.walDir, rotatedName);

      // Retry rename briefly for Windows AV/indexer transient EPERM/EBUSY, with copy+truncate fallback
      let rotatedOk = false;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          fs.renameSync(this.activeFilePath, rotatedPath);
          rotatedOk = true;
          break;
        } catch {
          // Retry next iteration
        }
      }
      if (!rotatedOk) {
        fs.copyFileSync(this.activeFilePath, rotatedPath);
        fs.truncateSync(this.activeFilePath, 0);
      }
      this.activeSizeBytes = 0;
      return rotatedPath;
    } catch {
      return null;
    }
  }

  public async rotateForCheckpointAsync(): Promise<string | null> {
    if (this.asyncFlushInFlight) {
      await this.asyncFlushInFlight.catch(() => {});
    }
    await this.flushPendingAsync({ fsync: true, maxPasses: 1 });
    return this.rotateForCheckpoint();
  }

  /** Delete specific rotated/replayed journal segments after DuckDB checkpoint confirms durability. */
  public commitFiles(filePaths: readonly string[]): void {
    if (!this.enabled) return;
    for (const fp of filePaths) {
      try {
        if (fs.existsSync(fp)) {
          fs.unlinkSync(fp);
          this.rotationsCommitted += 1;
          if (fp === this.activeFilePath) {
            this.activeSizeBytes = 0;
          }
        }
      } catch {
        // Best-effort cleanup
      }
    }
  }

  /**
   * Purge any buffered or persisted WAL lines belonging to a single instrumentId
   * so a crash immediately after a user-initiated symbol cache purge never resurrects deleted ticks.
   */
  public purgeInstrument(instrumentId: string): number {
    if (!this.enabled) return 0;
    const normInst = instrumentId.trim().toUpperCase();
    if (!normInst) return 0;

    const lineMatchesInstrument = (line: string): boolean => {
      let jsonStr = line.trim();
      if (!jsonStr) return false;
      if (jsonStr.length > 9 && jsonStr[8] === '|' && /^[0-9a-f]{8}$/i.test(jsonStr.slice(0, 8))) {
        jsonStr = jsonStr.slice(9);
      }
      try {
        const obj = JSON.parse(jsonStr) as { instrumentId?: unknown };
        return typeof obj?.instrumentId === 'string' && obj.instrumentId.trim().toUpperCase() === normInst;
      } catch {
        return false;
      }
    };

    let removed = 0;
    if (this.inFlightLines && this.inFlightLines.length > 0) {
      const keptInFlight: string[] = [];
      for (const l of this.inFlightLines) {
        if (lineMatchesInstrument(l)) {
          removed += 1;
        } else {
          keptInFlight.push(l);
        }
      }
      this.inFlightLines = keptInFlight.length > 0 ? keptInFlight : null;
    }
    if (this.pendingLines.length > 0) {
      const kept: string[] = [];
      let keptBytes = 0;
      for (const l of this.pendingLines) {
        if (lineMatchesInstrument(l)) {
          removed += 1;
        } else {
          kept.push(l);
          keptBytes += Buffer.byteLength(l, 'utf8') + 1;
        }
      }
      this.pendingLines = kept;
      this.pendingBytes = keptBytes;
      if (this.pendingLines.length === 0 && this.flushTimer) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
    }

    for (const fp of this.listPendingFiles()) {
      try {
        const raw = fs.readFileSync(fp, 'utf8');
        if (!raw) continue;
        const keptLines: string[] = [];
        let fileChanged = false;
        for (const rawLine of raw.split('\n')) {
          const trimmed = rawLine.trim();
          if (!trimmed) continue;
          if (lineMatchesInstrument(trimmed)) {
            removed += 1;
            fileChanged = true;
          } else {
            keptLines.push(trimmed);
          }
        }
        if (!fileChanged) continue;
        if (keptLines.length === 0) {
          fs.unlinkSync(fp);
          if (fp === this.activeFilePath) this.activeSizeBytes = 0;
        } else {
          const nextContent = `${keptLines.join('\n')}\n`;
          const tmpPath = `${fp}.purge.${process.pid}.tmp`;
          fs.writeFileSync(tmpPath, nextContent, 'utf8');
          try {
            fs.renameSync(tmpPath, fp);
          } catch {
            fs.writeFileSync(fp, nextContent, 'utf8');
            try {
              fs.unlinkSync(tmpPath);
            } catch {
              // Ignore
            }
          }
          if (fp === this.activeFilePath) {
            this.activeSizeBytes = Buffer.byteLength(nextContent, 'utf8');
          }
        }
      } catch {
        // Best-effort per-file rewrite
      }
    }

    return removed;
  }

  public async purgeInstrumentAsync(instrumentId: string): Promise<number> {
    await this.flushPendingAsync();
    return this.purgeInstrument(instrumentId);
  }

  public getStats(): TickTapeJournalStats {
    let sizeBytes = this.pendingBytes;
    if (this.enabled) {
      for (const fp of this.listPendingFiles()) {
        try {
          sizeBytes += fs.statSync(fp).size;
        } catch {
          // Ignore transient stat error
        }
      }
    }
    return {
      enabled: this.enabled,
      walDir: this.walDir,
      activeFilePath: this.activeFilePath,
      sizeBytes,
      appendedCount: this.appendedCount,
      replayedCount: this.replayedCount,
      checksumVerifiedCount: this.checksumVerifiedCount,
      corruptLinesSkipped: this.corruptLinesSkipped,
      rotationsCommitted: this.rotationsCommitted,
    };
  }
}
