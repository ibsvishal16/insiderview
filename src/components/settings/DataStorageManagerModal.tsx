import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  CheckCircle2,
  Database,
  HardDrive,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { StorageInventoryReport, SymbolStorageInventoryItem } from '../../types/market';
import { useAppStore } from '../../store/useAppStore';

interface DataStorageManagerModalProps {
  open: boolean;
  onClose: () => void;
}

const FIXED_QUOTA_GB = 30;

function formatBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 1 : 2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function formatDateRange(startMs: number | null, endMs: number | null): string {
  if (!startMs || !endMs) return '—';
  const fmt = (ms: number) => {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toISOString().slice(0, 10);
  };
  const s = fmt(startMs);
  const e = fmt(endMs);
  return s === e ? s : `${s} → ${e}`;
}

export const DataStorageManagerModal: React.FC<DataStorageManagerModalProps> = ({ open, onClose }) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';
  const isNebula = appTheme === 'nebula';
  const [report, setReport] = useState<StorageInventoryReport | null>(null);
  const [engineUnavailable, setEngineUnavailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmPurgeInst, setConfirmPurgeInst] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ text: string; isError: boolean } | null>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const loadReqIdRef = useRef(0);
  const busyRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const loadInventory = useCallback(async () => {
    const api = window.insiderview?.storage?.getInventory;
    if (!api) {
      if (mountedRef.current && openRef.current) {
        setEngineUnavailable(true);
        setBanner({ text: 'Local storage inventory bridge unavailable in browser preview.', isError: true });
      }
      return;
    }
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    try {
      const data = await api({ limit: 250 });
      if (!mountedRef.current || !openRef.current || reqId !== loadReqIdRef.current) return;
      if (data === null) {
        setReport(null);
        setEngineUnavailable(true);
      } else {
        setReport(data);
        setEngineUnavailable(false);
      }
    } catch (err) {
      if (!mountedRef.current || !openRef.current || reqId !== loadReqIdRef.current) return;
      setBanner({
        text: err instanceof Error ? err.message : 'Failed to load storage inventory',
        isError: true,
      });
    } finally {
      if (mountedRef.current && reqId === loadReqIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setBanner(null);
    setConfirmPurgeInst(null);
    setSearchQuery('');
    void loadInventory();
  }, [open, loadInventory]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (!busyRef.current) onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const filteredSymbols = useMemo<SymbolStorageInventoryItem[]>(() => {
    if (!report?.symbols) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return report.symbols;
    return report.symbols.filter(
      (item) =>
        item.symbol.toLowerCase().includes(q) ||
        item.provider.toLowerCase().includes(q) ||
        item.instrumentId.toLowerCase().includes(q),
    );
  }, [report, searchQuery]);

  const handleBackupWorkspace = async () => {
    const api = window.insiderview?.storage?.backupWorkspace;
    if (!api || busyRef.current) return;
    busyRef.current = true;
    setBusyAction('backup');
    setBanner(null);
    try {
      const res = await api();
      if (!mountedRef.current || !openRef.current) return;
      if (res.success) {
        setBanner({
          text: `Verified SQLite backup created (${formatBytes(res.sizeBytes)} · ${res.backupCount} rolling backups stored)`,
          isError: false,
        });
        await loadInventory();
      } else {
        setBanner({ text: res.error || 'Backup verification failed', isError: true });
      }
    } catch {
      if (mountedRef.current && openRef.current) {
        setBanner({ text: 'Workspace backup failed', isError: true });
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handleCompactArchive = async () => {
    const api = window.insiderview?.storage?.compactAndArchive ?? window.insiderview?.system?.compactAndArchive;
    if (!api || busyRef.current) return;
    busyRef.current = true;
    setBusyAction('compact');
    setBanner(null);
    try {
      const res = await api({ pruneOlderThanDays: 14 });
      if (!mountedRef.current || !openRef.current) return;
      const quotaNote =
        typeof res.evictedQuotaFiles === 'number' && res.evictedQuotaFiles > 0
          ? ` · Quota evicted ${res.evictedQuotaFiles} old file(s)`
          : '';
      setBanner({
        text: `Archived ${res.exportedFiles} ZSTD Parquet partition(s), pruned ${res.prunedRows.toLocaleString()} hot rows${quotaNote} · Total: ${formatBytes(res.totalBytesAfter)}`,
        isError: false,
      });
      await loadInventory();
    } catch {
      if (mountedRef.current && openRef.current) {
        setBanner({ text: 'Archive & compact failed', isError: true });
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handlePurgeSymbol = async (instrumentId: string) => {
    const api = window.insiderview?.storage?.purgeSymbol;
    if (!api || busyRef.current) return;
    busyRef.current = true;
    setBusyAction(`purge:${instrumentId}`);
    setBanner(null);
    try {
      const res = await api({ instrumentId });
      if (!mountedRef.current || !openRef.current) return;
      const rows =
        res.deletedCandleRows + res.deletedTickRows + res.deletedFootprintRows + res.deletedLargeOrderRows;
      setBanner({
        text: `Cleared ${res.instrumentId}: ${rows.toLocaleString()} DuckDB rows & ${res.deletedParquetFiles} Parquet files (${formatBytes(res.bytesFreed)} archive freed)`,
        isError: false,
      });
      setConfirmPurgeInst(null);
      await loadInventory();
    } catch {
      if (mountedRef.current && openRef.current) {
        setBanner({ text: `Failed to clear cache for ${instrumentId}`, isError: true });
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  if (!open || typeof document === 'undefined' || !document.body) return null;

  const isLocked = loading || busyAction !== null;
  const usagePct = report?.usagePercent ?? 0;
  const usageColor = usagePct >= 90 ? '#EF4444' : usagePct >= 75 ? '#F59E0B' : '#10B981';
  const integrityBadge = (() => {
    if (report?.durability.sqliteIntegrityOk === false) {
      return { text: 'Integrity Warning', bg: 'rgba(239,68,68,0.18)', color: '#FCA5A5' };
    }
    if (report?.durability.sqliteRestoredFromBackup) {
      return { text: 'Auto-Recovered', bg: 'rgba(245,158,11,0.18)', color: '#FBBF24' };
    }
    return { text: 'CRC32 + SQLite OK', bg: 'rgba(16,185,129,0.16)', color: '#34D399' };
  })();

  const palette = isLight
    ? {
        modalBg: '#FFFFFF',
        headerBg: '#F8FAFC',
        cardBg: '#F8FAFC',
        inputBg: '#F1F5F9',
        border: '#CBD5E1',
        subBorder: '#E2E8F0',
        text: '#0F172A',
        textStrong: '#0F172A',
        muted: '#475569',
      }
    : isNebula
      ? {
          modalBg: '#090D1F',
          headerBg: '#0D132B',
          cardBg: '#10162E',
          inputBg: '#060917',
          border: 'rgba(124, 92, 255, 0.28)',
          subBorder: 'rgba(255,255,255,0.07)',
          text: '#E2E8F0',
          textStrong: '#F8FAFC',
          muted: '#8D98BC',
        }
      : {
          modalBg: '#0F1521',
          headerBg: '#131B2A',
          cardBg: '#141D2D',
          inputBg: '#0B101A',
          border: 'rgba(148, 163, 184, 0.22)',
          subBorder: 'rgba(255,255,255,0.08)',
          text: '#E2E8F0',
          textStrong: '#F1F5F9',
          muted: '#94A3B8',
        };

  const modalContent = (
    <div
      data-testid="data-storage-manager-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busyRef.current) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9500,
        background: isLight ? 'rgba(15, 23, 42, 0.45)' : 'rgba(6, 10, 18, 0.76)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Data & Storage Manager"
        data-testid="data-storage-manager-modal"
        style={{
          width: 'min(920px, 96vw)',
          maxHeight: '86vh',
          background: palette.modalBg,
          border: `1px solid ${palette.border}`,
          borderRadius: 10,
          boxShadow: isLight ? '0 20px 50px rgba(15, 23, 42, 0.22)' : '0 24px 64px rgba(0, 0, 0, 0.65)',
          color: palette.text,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          fontFamily: 'var(--font-ui)',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: `1px solid ${palette.subBorder}`,
            background: palette.headerBg,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <HardDrive size={17} color="#60A5FA" />
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700, letterSpacing: '0.01em' }}>
                Data &amp; Storage Manager
              </div>
              <div style={{ fontSize: 11, color: '#94A3B8' }}>
                3-Tier Local Engine · CRC32 Tick WAL · Daily ZSTD Parquet · LRU Quota
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => {
              if (!busyRef.current) onClose();
            }}
            data-testid="data-storage-manager-close-btn"
            aria-label="Close Data & Storage Manager"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#94A3B8',
              cursor: 'pointer',
              padding: 4,
              borderRadius: 4,
              display: 'flex',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Summary Cards */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            gap: 12,
            padding: '12px 16px',
            borderBottom: '1px solid rgba(255,255,255,0.06)',
          }}
        >
          {/* Disk Quota Card */}
          <div
            style={{
              background: palette.cardBg,
              border: `1px solid ${palette.subBorder}`,
              borderRadius: 8,
              padding: 12,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: palette.text, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Database size={13} color="#60A5FA" />
                Local Storage &amp; LRU Quota
              </span>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: usageColor }} data-testid="storage-mgr-usage">
                {formatBytes(report?.summary.totalBytes)} / {report?.quotaGb ?? FIXED_QUOTA_GB} GB ({usagePct}%)
              </span>
            </div>
            <div
              style={{
                height: 6,
                borderRadius: 3,
                background: 'rgba(255,255,255,0.08)',
                overflow: 'hidden',
                marginBottom: 8,
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${Math.max(2, Math.min(100, usagePct))}%`,
                  background: usageColor,
                  transition: 'width 0.25s ease',
                }}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#94A3B8', marginBottom: 8 }}>
              <span>SQLite: {formatBytes(report?.summary.sqliteBytes)}</span>
              <span>DuckDB: {formatBytes(report?.summary.duckdbBytes)}</span>
              <span>
                Parquet: {formatBytes(report?.summary.parquetBytes)} ({report?.summary.parquetFilesCount ?? 0} files)
              </span>
            </div>
            <div
              data-testid="storage-fixed-quota-badge"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '4px 8px',
                borderRadius: 5,
                background: 'rgba(59, 130, 246, 0.12)',
                border: '1px solid rgba(59, 130, 246, 0.3)',
                fontSize: 10.5,
                color: '#93C5FD',
              }}
            >
              <span style={{ fontWeight: 700 }}>Fixed {FIXED_QUOTA_GB} GB Cap</span>
              <span style={{ color: '#94A3B8' }}>Auto-LRU trims oldest cold Parquet to 27 GB</span>
            </div>
          </div>

          {/* Durability Shield Card */}
          <div
            style={{
              background: palette.cardBg,
              border: `1px solid ${palette.subBorder}`,
              borderRadius: 8,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: palette.text, display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldCheck size={14} color="#34D399" />
                Crash-Proof Durability Shield
              </span>
              <span
                data-testid="storage-mgr-integrity-badge"
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: 99,
                  background: integrityBadge.bg,
                  color: integrityBadge.color,
                }}
              >
                {integrityBadge.text}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11, color: '#94A3B8' }}>
              <div>
                WAL Journal:{' '}
                <strong style={{ color: '#E2E8F0' }}>
                  {formatBytes(report?.durability.tickJournalBytes)}
                </strong>
              </div>
              <div>
                CRC32 Verified:{' '}
                <strong style={{ color: '#34D399' }}>
                  {(report?.durability.tickJournalChecksumVerifiedCount ?? 0).toLocaleString()}
                </strong>
              </div>
              <div>
                Corrupt Skipped:{' '}
                <strong style={{ color: (report?.durability.tickJournalCorruptLinesSkipped ?? 0) > 0 ? '#FBBF24' : '#E2E8F0' }}>
                  {(report?.durability.tickJournalCorruptLinesSkipped ?? 0).toLocaleString()}
                </strong>
              </div>
              <div>
                SQLite Backups:{' '}
                <strong style={{ color: '#E2E8F0' }}>
                  {report?.durability.sqliteBackupCount ?? 0} verified
                </strong>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              <button
                type="button"
                disabled={isLocked}
                data-testid="storage-mgr-backup-btn"
                onClick={() => void handleBackupWorkspace()}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  fontSize: 11,
                  fontWeight: 600,
                  borderRadius: 5,
                  cursor: busyAction ? 'wait' : 'pointer',
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  color: '#34D399',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                }}
              >
                <CheckCircle2 size={12} />
                {busyAction === 'backup' ? 'Backing up...' : 'Backup Workspace'}
              </button>
              <button
                type="button"
                disabled={isLocked}
                data-testid="storage-mgr-compact-btn"
                onClick={() => void handleCompactArchive()}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  fontSize: 11,
                  fontWeight: 600,
                  borderRadius: 5,
                  cursor: busyAction ? 'wait' : 'pointer',
                  background: 'rgba(59, 130, 246, 0.14)',
                  border: '1px solid rgba(59, 130, 246, 0.35)',
                  color: '#93C5FD',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                }}
              >
                <Archive size={12} />
                {busyAction === 'compact' ? 'Archiving...' : 'Archive & Compact'}
              </button>
            </div>
          </div>
        </div>

        {/* Status Banner */}
        {banner && (
          <div
            data-testid="storage-mgr-banner"
            style={{
              padding: '7px 16px',
              fontSize: 11.5,
              background: banner.isError ? 'rgba(239, 68, 68, 0.14)' : 'rgba(16, 185, 129, 0.12)',
              color: banner.isError ? '#FCA5A5' : '#6EE7B7',
              borderBottom: '1px solid rgba(255,255,255,0.06)',
            }}
          >
            {banner.text}
          </div>
        )}

        {/* Toolbar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 16px',
            borderBottom: '1px solid rgba(255,255,255,0.06)',
          }}
        >
          <div style={{ position: 'relative', flex: 1, maxWidth: 340 }}>
            <Search
              size={13}
              color="#64748B"
              style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)' }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter cached symbols or providers..."
              data-testid="storage-mgr-search-input"
              style={{
                width: '100%',
                padding: '5px 10px 5px 28px',
                fontSize: 11.5,
                borderRadius: 5,
                background: palette.inputBg,
                border: `1px solid ${palette.border}`,
                color: palette.text,
                outline: 'none',
              }}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 11, color: '#94A3B8' }}>
              {filteredSymbols.length} cached symbol{filteredSymbols.length === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              disabled={loading || busyAction !== null}
              onClick={() => void loadInventory()}
              data-testid="storage-mgr-refresh-btn"
              style={{
                padding: '4px 9px',
                fontSize: 11,
                borderRadius: 5,
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.12)',
                color: '#CBD5E1',
                cursor: loading ? 'wait' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <RefreshCw size={11} />
              Refresh
            </button>
          </div>
        </div>

        {/* Per-Symbol Table */}
        <div style={{ flex: 1, overflowY: 'auto', minHeight: 220 }}>
          {loading && !report ? (
            <div style={{ padding: 36, textAlign: 'center', color: '#94A3B8', fontSize: 12 }}>
              Scanning local DuckDB &amp; ZSTD Parquet partitions...
            </div>
          ) : engineUnavailable ? (
            <div style={{ padding: 36, textAlign: 'center', color: '#94A3B8', fontSize: 12 }}>
              Local 3-Tier Storage Engine is starting or unavailable. Click Refresh in a moment.
            </div>
          ) : filteredSymbols.length === 0 ? (
            <div style={{ padding: 36, textAlign: 'center', color: '#64748B', fontSize: 12 }}>
              No cached symbols match the current filter.
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
              <thead>
                <tr
                  style={{
                    position: 'sticky',
                    top: 0,
                    background: palette.headerBg,
                    color: palette.muted,
                    textAlign: 'left',
                    fontSize: 10.5,
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    borderBottom: `1px solid ${palette.subBorder}`,
                  }}
                >
                  <th style={{ padding: '8px 14px' }}>Symbol / Provider</th>
                  <th style={{ padding: '8px 10px' }}>Candles &amp; Date Range</th>
                  <th style={{ padding: '8px 10px', textAlign: 'right' }}>Ticks</th>
                  <th style={{ padding: '8px 10px', textAlign: 'right' }}>FP Clusters</th>
                  <th style={{ padding: '8px 10px', textAlign: 'right' }}>Parquet Cold</th>
                  <th style={{ padding: '8px 10px', textAlign: 'right' }}>Est. Size</th>
                  <th style={{ padding: '8px 14px', textAlign: 'right' }}>Repair / Purge</th>
                </tr>
              </thead>
              <tbody>
                {filteredSymbols.map((item) => {
                  const isConfirming = confirmPurgeInst === item.instrumentId;
                  const isPurging = busyAction === `purge:${item.instrumentId}`;
                  return (
                    <tr
                      key={item.instrumentId}
                      data-testid={`storage-symbol-row-${item.instrumentId}`}
                      style={{ borderBottom: `1px solid ${palette.subBorder}` }}
                    >
                      <td style={{ padding: '8px 14px' }}>
                        <div style={{ fontWeight: 700, color: palette.textStrong }}>{item.symbol}</div>
                        <div style={{ fontSize: 10, color: palette.muted }}>{item.provider}</div>
                      </td>
                      <td style={{ padding: '8px 10px' }}>
                        <div style={{ color: palette.text }}>
                          {item.candleRows.toLocaleString()} bars
                          {item.candleTimeframes.length > 0 && (
                            <span style={{ color: palette.muted, marginLeft: 5, fontSize: 10 }}>
                              ({item.candleTimeframes.slice(0, 5).join(', ')}
                              {item.candleTimeframes.length > 5 ? '…' : ''})
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 10, color: palette.muted }}>
                          {formatDateRange(item.earliestCandleMs, item.latestCandleMs)}
                        </div>
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', color: palette.text }}>
                        {item.tickRows.toLocaleString()}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', color: palette.text }}>
                        {item.footprintClusterRows.toLocaleString()}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', color: '#93C5FD' }}>
                        {item.parquetFilesCount > 0
                          ? `${formatBytes(item.parquetBytes)} (${item.parquetFilesCount})`
                          : '—'}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 600 }}>
                        {formatBytes(item.estimatedTotalBytes)}
                      </td>
                      <td style={{ padding: '8px 14px', textAlign: 'right' }}>
                        {isConfirming ? (
                          <div style={{ display: 'inline-flex', gap: 4 }}>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              data-testid={`storage-confirm-purge-${item.instrumentId}`}
                              onClick={() => void handlePurgeSymbol(item.instrumentId)}
                              style={{
                                padding: '3px 7px',
                                fontSize: 10.5,
                                fontWeight: 700,
                                borderRadius: 4,
                                background: 'rgba(239, 68, 68, 0.24)',
                                border: '1px solid #EF4444',
                                color: '#FCA5A5',
                                cursor: isPurging ? 'wait' : 'pointer',
                              }}
                            >
                              {isPurging ? '...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => setConfirmPurgeInst(null)}
                              style={{
                                padding: '3px 6px',
                                fontSize: 10.5,
                                borderRadius: 4,
                                background: 'transparent',
                                border: '1px solid rgba(255,255,255,0.14)',
                                color: '#94A3B8',
                                cursor: 'pointer',
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            data-testid={`storage-purge-btn-${item.instrumentId}`}
                            onClick={() => setConfirmPurgeInst(item.instrumentId)}
                            title={`Purge local candles, ticks, footprint clusters & Parquet archives for ${item.symbol} so fresh data downloads`}
                            style={{
                              padding: '3px 8px',
                              fontSize: 10.5,
                              fontWeight: 600,
                              borderRadius: 4,
                              background: 'rgba(239, 68, 68, 0.1)',
                              border: '1px solid rgba(239, 68, 68, 0.28)',
                              color: '#F87171',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <Trash2 size={11} />
                            Clear
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
