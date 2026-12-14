import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Check,
  ChevronUp,
  Clock,
  Database,
  Download,
  Globe,
  HardDrive,
  Maximize2,
  MessageCircle,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { DataStorageManagerModal } from '../settings/DataStorageManagerModal';
import {
  applyMergedCloudSnapshotToDesktopStore,
  buildDesktopSyncSnapshot,
} from '../settings/CloudSyncModal';
import { sharedCloudSyncClient, type CloudSyncState } from '../../services/cloudSyncClient';
import { getGpuRendererTelemetry } from '../../tv-engine';
import { orderflowWorkerClient } from '../../workers/orderflowWorkerClient';
import { backendClient } from '../../services/backend-client';
import { isPlatformV2Enabled } from '../../services/v2-bridge';
import { resolveStatusBarFeedLabel } from '../../utils/liveDataSource';
import {
  buildSanitizedDiagnosticReport,
  downloadDiagnosticReportJson,
} from '../../utils/diagnosticsExport';
import {
  QUICK_TIMEZONE_IDS,
  TRADINGVIEW_TIMEZONES,
  formatStatusBarTimezoneClock,
  formatUtcOffsetFromMinutes,
  formatZoneWallClock,
  getLiveUtcOffsetMinutes,
  getTimezoneEntry,
  resolveEffectiveIanaTimezone,
  resolveExchangeIanaTimezone,
  type TimezoneRegion,
} from '../../utils/timezones';
import type {
  BackendConnectionState,
  ChartTimezoneId,
  ForexBootstrapSyncStatus,
  SystemHealthTelemetry,
} from '../../types/market';

const STATUS_LABELS: Record<BackendConnectionState, string> = {
  STARTING: 'Starting',
  CONNECTED: 'Connected',
  DISCONNECTED: 'Disconnected',
  ERROR: 'Error',
};

export function formatStorageBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb >= 100 ? mb.toFixed(1) : mb.toFixed(2)} MB`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

const TIMEZONE_REGION_ORDER: ReadonlyArray<TimezoneRegion> = [
  'Special',
  'Americas',
  'Europe & Middle East',
  'Asia-Pacific',
];

const StatusBarClock: React.FC = React.memo(() => {
  const activeTimezone = useAppStore((s) => s.chartSettings.timezone);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const instruments = useAppStore((s) => s.instruments);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    const focusTimer = setTimeout(() => {
      searchRef.current?.focus();
    }, 10);
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const exchangeIana = useMemo(() => {
    const inst =
      instruments.find((i) => i.id === selectedInstrumentId) ??
      instruments.find((i) => i.symbol === selectedSymbol);
    return resolveExchangeIanaTimezone(inst);
  }, [instruments, selectedInstrumentId, selectedSymbol]);

  const nowDate = useMemo(() => new Date(nowMs), [nowMs]);
  const clockInfo = useMemo(
    () => formatStatusBarTimezoneClock(activeTimezone, nowDate, exchangeIana),
    [activeTimezone, nowDate, exchangeIana],
  );

  // Minute bucket so the popover list refreshes wall times cleanly once per minute while open
  const minuteBucket = Math.floor(nowMs / 60_000);
  const filteredGroups = useMemo(() => {
    if (!open) return [];
    const refDate = new Date(minuteBucket * 60_000);
    const q = query.trim().toLowerCase();
    const enriched = TRADINGVIEW_TIMEZONES.map((entry) => {
      const iana = resolveEffectiveIanaTimezone(entry.id, exchangeIana);
      const offsetMin = getLiveUtcOffsetMinutes(iana, refDate);
      const offsetLabel = formatUtcOffsetFromMinutes(offsetMin);
      const liveTime = formatZoneWallClock(iana, refDate, false);
      return {
        ...entry,
        iana,
        offsetMin,
        offsetLabel,
        liveTime,
      };
    }).filter((item) => {
      if (!q) return true;
      return (
        item.city.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.shortCode.toLowerCase().includes(q) ||
        item.offsetLabel.toLowerCase().includes(q) ||
        item.keywords.includes(q)
      );
    });

    return TIMEZONE_REGION_ORDER.map((region) => ({
      region,
      items: enriched.filter((item) => item.region === region),
    })).filter((g) => g.items.length > 0);
  }, [open, query, exchangeIana, minuteBucket]);

  const handleSelectTimezone = (tzId: ChartTimezoneId) => {
    updateChartSettings({ timezone: tzId });
    const nextSettings = useAppStore.getState().chartSettings;
    void backendClient.saveChartSettings(nextSettings).catch(() => {});
    setOpen(false);
    setQuery('');
  };

  const activeEntry = getTimezoneEntry(activeTimezone);

  return (
    <div className="status-tz-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`status-chip-btn status-clock-btn ${open ? 'open' : ''}`}
        data-testid="statusbar-utc-clock"
        title={`Chart & Clock Timezone: ${activeEntry.city} (${clockInfo.offsetLabel}) — Click to switch timezone`}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((v) => !v)}
      >
        <Clock size={11} color="var(--accent-primary)" />
        <span>{clockInfo.fullText}</span>
        <ChevronUp
          size={10}
          style={{
            opacity: 0.7,
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 0.14s ease',
          }}
        />
      </button>

      {open && (
        <div
          className="status-tz-popover"
          data-testid="statusbar-timezone-popover"
          role="dialog"
          aria-label="Select chart timezone"
        >
          <div className="status-tz-header">
            <div className="status-tz-title">
              <Globe size={12} color="var(--accent-primary)" />
              <span>Timezone</span>
            </div>
            <span className="status-tz-active-pill">{clockInfo.offsetLabel}</span>
          </div>

          <div className="status-tz-search-wrap">
            <Search size={11} className="status-tz-search-icon" />
            <input
              ref={searchRef}
              type="text"
              className="status-tz-search-input"
              data-testid="statusbar-timezone-search"
              placeholder="Search city, UTC+5:30, IST, NY..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const first = filteredGroups[0]?.items[0];
                  if (first) {
                    e.preventDefault();
                    handleSelectTimezone(first.id);
                  }
                }
              }}
            />
          </div>

          {!query.trim() && (
            <div className="status-tz-quick-row">
              {QUICK_TIMEZONE_IDS.map((tzId) => {
                const entry = getTimezoneEntry(tzId);
                const isSelected = activeTimezone === tzId;
                return (
                  <button
                    key={tzId}
                    type="button"
                    className={`status-tz-quick-pill ${isSelected ? 'active' : ''}`}
                    data-testid={`tz-quick-${tzId}`}
                    onClick={() => handleSelectTimezone(tzId)}
                  >
                    {entry.shortCode}
                  </button>
                );
              })}
            </div>
          )}

          <div className="status-tz-list" role="listbox" aria-label="Timezones">
            {filteredGroups.length === 0 ? (
              <div className="status-tz-empty">No matching timezone</div>
            ) : (
              filteredGroups.map((group) => (
                <div key={group.region} className="status-tz-group">
                  <div className="status-tz-group-label">{group.region}</div>
                  {group.items.map((item) => {
                    const isSelected = activeTimezone === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`status-tz-row ${isSelected ? 'active' : ''}`}
                        data-testid={`tz-option-${item.id}`}
                        onClick={() => handleSelectTimezone(item.id)}
                      >
                        <span className="status-tz-row-left">
                          <span className="status-tz-offset">({item.offsetLabel})</span>
                          <span className="status-tz-city">{item.city}</span>
                        </span>
                        <span className="status-tz-row-right">
                          <span className="status-tz-live">{item.liveTime}</span>
                          {isSelected && <Check size={12} className="status-tz-check" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export const StatusBar: React.FC = () => {
  const connectionState = useAppStore((s) => s.connectionState);
  const backendStatus = useAppStore((s) => s.backendStatus);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const instruments = useAppStore((s) => s.instruments);
  const activeDataProvider = useMemo(() => {
    for (let idx = 0; idx < instruments.length; idx++) {
      const inst = instruments[idx];
      if (inst.id === selectedInstrumentId || inst.symbol === selectedSymbol) {
        return inst.dataProvider;
      }
    }
    return '';
  }, [instruments, selectedInstrumentId, selectedSymbol]);
  const catalogCount = useMemo(
    () => instruments.length || backendStatus?.database?.instrumentCount || 0,
    [instruments.length, backendStatus?.database?.instrumentCount],
  );
  const streamState = useAppStore((s) => s.streamState);
  const streamChannel = useAppStore((s) => s.streamChannel);
  const v2FeedStatus = useAppStore((s) => s.v2FeedStatus);
  const updaterState = useAppStore((s) => s.updaterState);
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen);
  const toggleZenMode = useAppStore((s) => s.toggleZenMode);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const isAiAssistantOpen = useAppStore((s) => s.isAiAssistantOpen);
  const setAiAssistantOpen = useAppStore((s) => s.setAiAssistantOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const currentUser = useAppStore((s) => s.currentUser);
  const isLightTheme = appTheme === 'light';

  const hasAvailableUpdate =
    (updaterState?.status === 'update-available' || updaterState?.status === 'downloading') &&
    Boolean(updaterState?.candidate?.isNewerThanCurrent);

  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [storageManagerOpen, setStorageManagerOpen] = useState(false);
  const [cloudSyncState, setCloudSyncState] = useState<CloudSyncState>(() =>
    sharedCloudSyncClient.getState(),
  );
  const isApplyingRemoteCloudRef = useRef(false);

  // Ensure TradingView-style silent automatic background cloud sync is always active
  useEffect(() => {
    if (!sharedCloudSyncClient.getState().autoSyncEnabled) {
      sharedCloudSyncClient.setAutoSyncEnabled(true);
    }
  }, []);

  // Guard against cross-account Cloud Sync bleed when switching Desktop accounts
  useEffect(() => {
    const desktopEmail = currentUser?.email?.trim().toLowerCase();
    const cloudEmail = cloudSyncState.user?.email?.trim().toLowerCase();
    if (desktopEmail && cloudEmail && desktopEmail !== cloudEmail) {
      sharedCloudSyncClient.logout();
    }
  }, [currentUser?.email, cloudSyncState.user?.email]);

  // Subscribe to Cloud Sync state & run automatic initial + debounced + focus-return two-way sync when signed in
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    let lastAutoSyncAttemptMs = 0;
    let lastObservedToken = sharedCloudSyncClient.getState().token;
    let prevDrawingIds = new Set(useAppStore.getState().drawings.map((d) => d.id));
    let prevIndicatorIds = new Set(useAppStore.getState().indicators.map((i) => i.id));
    let prevAlertIds = new Set(useAppStore.getState().alerts.map((a) => a.id));
    let prevWatchlistIds = new Set(useAppStore.getState().watchlists.map((w) => w.id));

    const runAutoSync = async () => {
      const cs = sharedCloudSyncClient.getState();
      if (!cs.token || !cs.autoSyncEnabled || cs.syncing) return;
      const desktopEmail = useAppStore.getState().currentUser?.email?.trim().toLowerCase();
      const cloudEmail = cs.user?.email?.trim().toLowerCase();
      if (desktopEmail && cloudEmail && desktopEmail !== cloudEmail) {
        sharedCloudSyncClient.logout();
        return;
      }
      lastAutoSyncAttemptMs = Date.now();
      try {
        const res = await sharedCloudSyncClient.syncNow(buildDesktopSyncSnapshot());
        isApplyingRemoteCloudRef.current = true;
        try {
          applyMergedCloudSnapshotToDesktopStore(res.merged);
          prevDrawingIds = new Set(res.merged.drawings.map((d) => d.id));
          prevIndicatorIds = new Set(res.merged.indicators.map((i) => i.id));
          prevAlertIds = new Set(res.merged.alerts.map((a) => a.id));
          prevWatchlistIds = new Set(res.merged.watchlists.map((w) => w.id));
        } finally {
          isApplyingRemoteCloudRef.current = false;
        }
      } catch {
        // Non-fatal background sync retry on next interval
      }
    };

    const scheduleImmediateSync = (delayMs = 1_000) => {
      const cs = sharedCloudSyncClient.getState();
      if (!cs.token || !cs.autoSyncEnabled) return;
      if (initialTimer) clearTimeout(initialTimer);
      initialTimer = setTimeout(() => {
        initialTimer = null;
        void runAutoSync();
      }, delayMs);
    };

    const unsubClient = sharedCloudSyncClient.subscribe((next) => {
      setCloudSyncState(next);
      if (next.token && next.token !== lastObservedToken && next.autoSyncEnabled) {
        lastObservedToken = next.token;
        scheduleImmediateSync(800);
      } else if (!next.token) {
        const hadToken = Boolean(lastObservedToken);
        lastObservedToken = null;
        // On Web runtime, if the Cloud JWT expires (401 -> logout), cleanly sign out the workspace
        // so edits are never orphaned under a 'web_guest' storage key.
        if (
          hadToken &&
          typeof window !== 'undefined' &&
          window.insiderview?.__isWebRuntime &&
          useAppStore.getState().authState === 'AUTHENTICATED'
        ) {
          useAppStore.getState().clearAuthSessionAndResetWorkspace();
        }
      }
    });

    // Pull latest cloud edits immediately after Desktop workspace hydrates (~1s after mount)
    if (lastObservedToken && sharedCloudSyncClient.getState().autoSyncEnabled) {
      scheduleImmediateSync(1_000);
    }

    const unsubStore = useAppStore.subscribe((state, prev) => {
      if (isApplyingRemoteCloudRef.current) return;
      const changed =
        state.drawings !== prev.drawings ||
        state.indicators !== prev.indicators ||
        state.alerts !== prev.alerts ||
        state.watchlists !== prev.watchlists ||
        state.paperAccountsUpdatedAtMs !== prev.paperAccountsUpdatedAtMs;
      if (!changed) return;

      // Record tombstones for deleted items so deletions propagate to Web & Mobile
      const nowMs = Date.now();
      if (state.drawings !== prev.drawings) {
        const nextIds = new Set(state.drawings.map((d) => d.id));
        for (const oldId of prevDrawingIds) {
          if (!nextIds.has(oldId)) sharedCloudSyncClient.recordLocalDeletion('drawing', oldId, nowMs);
        }
        prevDrawingIds = nextIds;
      }
      if (state.indicators !== prev.indicators) {
        const nextIds = new Set(state.indicators.map((i) => i.id));
        for (const oldId of prevIndicatorIds) {
          if (!nextIds.has(oldId)) sharedCloudSyncClient.recordLocalDeletion('indicator', oldId, nowMs);
        }
        prevIndicatorIds = nextIds;
      }
      if (state.alerts !== prev.alerts) {
        const nextIds = new Set(state.alerts.map((a) => a.id));
        for (const oldId of prevAlertIds) {
          if (!nextIds.has(oldId)) sharedCloudSyncClient.recordLocalDeletion('alert', oldId, nowMs);
        }
        prevAlertIds = nextIds;
      }
      if (state.watchlists !== prev.watchlists) {
        const nextIds = new Set(state.watchlists.map((w) => w.id));
        for (const oldId of prevWatchlistIds) {
          if (!nextIds.has(oldId)) sharedCloudSyncClient.recordLocalDeletion('watchlist', oldId, nowMs);
        }
        prevWatchlistIds = nextIds;
      }

      const cs = sharedCloudSyncClient.getState();
      if (!cs.token || !cs.autoSyncEnabled) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void runAutoSync();
      }, 2_000);
    });

    const handleReturnFocusSync = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (Date.now() - lastAutoSyncAttemptMs < 4_000) return;
      void runAutoSync();
    };
    window.addEventListener('focus', handleReturnFocusSync);
    window.addEventListener('online', handleReturnFocusSync);
    document.addEventListener('visibilitychange', handleReturnFocusSync);

    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void runAutoSync();
    }, 15_000);

    return () => {
      unsubClient();
      unsubStore();
      window.removeEventListener('focus', handleReturnFocusSync);
      window.removeEventListener('online', handleReturnFocusSync);
      document.removeEventListener('visibilitychange', handleReturnFocusSync);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (initialTimer) clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, []);
  const [forexSyncStatus, setForexSyncStatus] = useState<ForexBootstrapSyncStatus | null>(null);
  const [healthTelemetry, setHealthTelemetry] = useState<SystemHealthTelemetry | null>(null);
  const [wsTransportStatus, setWsTransportStatus] = useState<{
    transport: string;
    activeStreams: number;
    ticksPerSec: number;
    avgLatencyMs: number;
    sequenceGapsDetected: number;
    reconnectCount: number;
  } | null>(null);
  const [diagActionMsg, setDiagActionMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagRefreshNonce, setDiagRefreshNonce] = useState(0);
  const [liveFpsSample, setLiveFpsSample] = useState<{ fps: number; frameMs: number } | null>(null);
  const diagWrapRef = useRef<HTMLDivElement | null>(null);

  // Sample real RAF frame rate ONLY while the diagnostics popover is open (zero cost when closed)
  useEffect(() => {
    if (!diagnosticsOpen || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setLiveFpsSample(null);
      return;
    }
    let rafId = 0;
    let frames = 0;
    let windowStart = performance.now();
    const tick = (now: number) => {
      frames += 1;
      const elapsed = now - windowStart;
      if (elapsed >= 500) {
        const fps = Math.round((frames * 1000) / elapsed);
        const frameMs = Math.round((elapsed / frames) * 10) / 10;
        setLiveFpsSample({ fps, frameMs });
        frames = 0;
        windowStart = now;
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [diagnosticsOpen]);

  useEffect(() => {
    if (!diagnosticsOpen) return;
    let cancelled = false;
    let inFlight = false;
    const refreshDiag = () => {
      if (cancelled || inFlight || typeof window === 'undefined') return;
      if (typeof document !== 'undefined' && document.hidden) return;
      inFlight = true;
      const tasks: Array<Promise<unknown>> = [];
      if (window.insiderview?.system?.getStatus) {
        tasks.push(
          window.insiderview.system
            .getStatus()
            .then((fresh) => {
              if (!cancelled && fresh) {
                useAppStore.getState().setBackendStatus(fresh);
              }
            })
            .catch(() => {}),
        );
      }
      if (window.insiderview?.system?.getHealthTelemetry) {
        tasks.push(
          window.insiderview.system
            .getHealthTelemetry()
            .then((tel) => {
              if (!cancelled && tel) setHealthTelemetry(tel);
            })
            .catch(() => {}),
        );
      }
      if (window.insiderview?.instruments?.providerStatus) {
        tasks.push(
          window.insiderview.instruments
            .providerStatus()
            .then((st) => {
              if (cancelled || !st || typeof st !== 'object') return;
              const ws = (st as Record<string, unknown>).ws as Record<string, unknown> | null | undefined;
              const transport = String((st as Record<string, unknown>).transport ?? 'HTTP_REST');
              setWsTransportStatus({
                transport,
                activeStreams: Number(ws?.activeStreams ?? 0),
                ticksPerSec: Number(ws?.ticksPerSec ?? 0),
                avgLatencyMs: Number(ws?.avgLatencyMs ?? 0),
                sequenceGapsDetected: Number(ws?.sequenceGapsDetected ?? 0),
                reconnectCount: Number(ws?.reconnectCount ?? 0),
              });
            })
            .catch(() => {}),
        );
      }
      void Promise.allSettled(tasks).finally(() => {
        inFlight = false;
      });
    };
    refreshDiag();
    const pollId = setInterval(refreshDiag, 3_000);
    const onDocDown = (e: MouseEvent) => {
      if (diagWrapRef.current && !diagWrapRef.current.contains(e.target as Node)) {
        setDiagnosticsOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDiagnosticsOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onEsc);
    return () => {
      cancelled = true;
      clearInterval(pollId);
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onEsc);
    };
  }, [diagnosticsOpen, diagRefreshNonce]);

  // Auto-prioritize the active Forex symbol so its 2Y OHLC + 30D Bid/Ask downloads first
  useEffect(() => {
    if (
      (activeDataProvider === 'EXNESS_API' || selectedInstrumentId.toUpperCase().startsWith('EXNESS:')) &&
      selectedSymbol &&
      typeof window !== 'undefined' &&
      window.insiderview?.forexSync?.prioritize
    ) {
      void window.insiderview.forexSync.prioritize(selectedSymbol).catch(() => {});
    }
  }, [activeDataProvider, selectedInstrumentId, selectedSymbol]);

  // Poll Forex 2Y OHLC + 30D Bid/Ask background sync status cleanly (no tick storms)
  useEffect(() => {
    if (
      connectionState !== 'CONNECTED' ||
      typeof window === 'undefined' ||
      !window.insiderview?.forexSync?.getStatus
    ) {
      return;
    }
    let cancelled = false;
    let inFlight = false;
    const poll = () => {
      if (cancelled || inFlight || (typeof document !== 'undefined' && document.hidden)) return;
      inFlight = true;
      void window.insiderview!.forexSync!.getStatus()
        .then((st) => {
          if (!cancelled && st) {
            setForexSyncStatus(st);
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };
    poll();
    const timer = setInterval(poll, 4_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [connectionState]);

  const activeProvider = resolveStatusBarFeedLabel({
    dataProvider: activeDataProvider,
    symbol: selectedSymbol,
  });

  const label = STATUS_LABELS[connectionState];
  const dotClass = connectionState.toLowerCase();

  const v2ActiveBadge = isPlatformV2Enabled() ? v2FeedStatus : null;
  const streamColor = v2ActiveBadge
    ? v2ActiveBadge.tone === 'green'
      ? 'var(--color-bullish)'
      : v2ActiveBadge.tone === 'amber'
        ? 'var(--color-warning)'
        : v2ActiveBadge.tone === 'red'
          ? 'var(--color-bearish)'
          : 'var(--text-secondary)'
    : streamState === 'CONNECTED'
      ? 'var(--color-bullish)'
      : streamState === 'RECONNECTING' || streamState === 'CONNECTING'
        ? 'var(--color-warning)'
        : 'var(--text-secondary)';

  const streamLabel = v2ActiveBadge
    ? `${v2ActiveBadge.status}${streamChannel ? ` · ${streamChannel}` : ''}`
    : `${activeProvider} · ${streamState === 'CONNECTED' ? 'LIVE' : streamState}`;

  const engineHealthyLabel =
    connectionState === 'ERROR'
      ? 'Engine Error'
      : connectionState === 'DISCONNECTED'
        ? 'Engine Offline'
        : connectionState === 'STARTING'
          ? 'Engine Starting'
          : 'Engine Healthy';

  const dbInfo = backendStatus?.database ?? null;
  const totalDbBytes = dbInfo?.totalSizeBytes;
  const formattedTotalDbSize = formatStorageBytes(totalDbBytes);
  const dbBreakdownTitle =
    typeof totalDbBytes === 'number'
      ? `Local Database Size: ${formattedTotalDbSize} (SQLite: ${formatStorageBytes(dbInfo?.sqliteSizeBytes)} · DuckDB: ${formatStorageBytes(dbInfo?.duckdbSizeBytes)} · Parquet: ${formatStorageBytes(dbInfo?.parquetSizeBytes)})`
      : 'Local 3-Tier Database Size (SQLite + DuckDB + Parquet)';

  return (
    <footer className="statusbar" data-testid="app-statusbar">
      <div className="status-group">
        <div
          className="status-indicator"
          data-testid="backend-connection-status"
          title={
            window.insiderview?.__isWebRuntime
              ? `Cloudflare Edge + Browser IndexedDB (Uptime: ${backendStatus?.uptimeSeconds ?? 0}s)`
              : backendStatus?.port
                ? `Backend Core listening on 127.0.0.1:${backendStatus.port} (Uptime: ${backendStatus.uptimeSeconds ?? 0}s)`
                : `Local 3-Tier Storage + HTTP REST Engine (Uptime: ${backendStatus?.uptimeSeconds ?? 0}s)`
          }
        >
          <span className={`status-dot ${dotClass}`} />
          <span>{connectionState === 'STARTING' ? 'Backend Starting' : label}</span>
        </div>

        {backendStatus?.errorMessage && (
          <span style={{ color: 'var(--color-bearish)' }} data-testid="backend-error-message">
            ({backendStatus.errorMessage})
          </span>
        )}

        <div className="status-separator" />

        <div
          className="status-indicator"
          data-testid="live-stream-status"
          title={
            streamChannel
              ? `Real-Time Market Stream: ${streamChannel} (${activeProvider})`
              : `${activeProvider} Live Stream: ${streamState}`
          }
          style={{
            fontFamily: 'var(--font-ui)',
            color: streamColor,
          }}
        >
          <span
            className="status-dot"
            style={{
              backgroundColor: streamColor,
              boxShadow:
                streamState === 'CONNECTED' || v2ActiveBadge?.status === 'LIVE REST'
                  ? '0 0 6px rgba(16, 185, 129, 0.45)'
                  : 'none',
            }}
          />
          <span>{streamLabel}</span>
        </div>
      </div>

      <div className="status-group">
        {forexSyncStatus &&
          forexSyncStatus.stage !== 'completed' &&
          (forexSyncStatus.running || forexSyncStatus.paused || forexSyncStatus.percentComplete > 0) && (
            <button
              type="button"
              className="status-chip-btn"
              data-testid="statusbar-forex-sync-pill"
              title={`Forex 2Y OHLC + 30D Bid/Ask Sync (${forexSyncStatus.percentComplete}%)\n1D (2Y): ${forexSyncStatus.dailyCompletedSymbols}/${forexSyncStatus.totalSymbols} · 1h (2Y): ${forexSyncStatus.hourlyCompletedSymbols}/${forexSyncStatus.totalSymbols} · 1m Bid/Ask (30D): ${forexSyncStatus.bidAskCompletedSymbols}/${forexSyncStatus.totalSymbols}\nBars saved: ${forexSyncStatus.totalBarsDownloaded.toLocaleString()}${forexSyncStatus.currentSymbol ? `\nActive: ${forexSyncStatus.currentSymbol} (${forexSyncStatus.stage})` : ''}${forexSyncStatus.lastError ? `\nNote: ${forexSyncStatus.lastError}` : ''}\nClick to ${forexSyncStatus.paused ? 'Resume' : 'Pause'}`}
              onClick={() => {
                const api = window.insiderview?.forexSync;
                if (!api) return;
                const action = forexSyncStatus.paused ? api.resume() : api.pause();
                void action.then((next) => {
                  if (next) setForexSyncStatus(next);
                }).catch(() => {});
              }}
              style={{
                backgroundColor: forexSyncStatus.paused
                  ? isLightTheme
                    ? '#FEF3C7'
                    : 'rgba(245, 158, 11, 0.12)'
                  : forexSyncStatus.lastError && /cooldown|429/i.test(forexSyncStatus.lastError)
                    ? isLightTheme
                      ? '#FEF3C7'
                      : 'rgba(245, 158, 11, 0.1)'
                    : isLightTheme
                      ? '#EFF6FF'
                      : 'rgba(59, 130, 246, 0.14)',
                borderColor: forexSyncStatus.paused
                  ? isLightTheme
                    ? '#F59E0B'
                    : 'rgba(245, 158, 11, 0.4)'
                  : forexSyncStatus.lastError && /cooldown|429/i.test(forexSyncStatus.lastError)
                    ? isLightTheme
                      ? '#F59E0B'
                      : 'rgba(245, 158, 11, 0.36)'
                    : isLightTheme
                      ? '#93C5FD'
                      : 'rgba(59, 130, 246, 0.45)',
                color: forexSyncStatus.paused
                  ? isLightTheme
                    ? '#B45309'
                    : '#FBBF24'
                  : forexSyncStatus.lastError && /cooldown|429/i.test(forexSyncStatus.lastError)
                    ? isLightTheme
                      ? '#B45309'
                      : '#FCD34D'
                    : isLightTheme
                      ? '#1D4ED8'
                      : '#93C5FD',
                fontWeight: 600,
              }}
            >
              <Database
                size={10}
                color={
                  forexSyncStatus.paused || (forexSyncStatus.lastError && /cooldown|429/i.test(forexSyncStatus.lastError))
                    ? isLightTheme
                      ? '#D97706'
                      : '#FBBF24'
                    : isLightTheme
                      ? '#2563EB'
                      : '#60A5FA'
                }
              />
              <span>
                {forexSyncStatus.paused
                  ? `Forex Sync Paused · ${forexSyncStatus.percentComplete}%`
                  : forexSyncStatus.stage === 'delta_catchup'
                    ? `Forex Catch-Up · ${forexSyncStatus.percentComplete}%${forexSyncStatus.currentSymbol ? ` (${forexSyncStatus.currentSymbol})` : ''}`
                    : `Forex 2Y Sync · ${forexSyncStatus.percentComplete}%${forexSyncStatus.currentSymbol ? ` (${forexSyncStatus.currentSymbol})` : ''}${forexSyncStatus.lastError && /cooldown|429/i.test(forexSyncStatus.lastError) ? ' · Cooldown' : ''}`}
              </span>
            </button>
          )}

        {hasAvailableUpdate && updaterState?.candidate?.version && (
          <button
            type="button"
            className="status-chip-btn"
            data-testid="statusbar-update-pill"
            title={`New update v${updaterState.candidate.version} available — click to download & update`}
            onClick={() => setUpdateModalOpen(true)}
            style={{
              backgroundColor: isLightTheme ? '#ECFDF5' : 'rgba(16, 185, 129, 0.14)',
              borderColor: isLightTheme ? '#6EE7B7' : 'rgba(16, 185, 129, 0.45)',
              color: isLightTheme ? '#047857' : '#34D399',
              fontWeight: 600,
            }}
          >
            <ArrowUpCircle size={11} color={isLightTheme ? '#059669' : '#34D399'} />
            <span>
              {updaterState.status === 'downloading'
                ? `Downloading v${updaterState.candidate.version}...`
                : `Update v${updaterState.candidate.version}`}
            </span>
          </button>
        )}

        <button
          type="button"
          className="status-chip-btn"
          data-testid="statusbar-command-palette-btn"
          title="Quick Command & Symbol Palette (Ctrl+K)"
          onClick={() => setCommandPaletteOpen(true)}
        >
          <Search size={10} color="var(--text-secondary)" />
          <span>Ctrl+K</span>
        </button>

        <button
          type="button"
          className="status-chip-btn"
          data-testid="statusbar-zen-mode-btn"
          title="Focus / Zen Mode — Hide Sidebars (Shift+F)"
          onClick={() => toggleZenMode()}
        >
          <Maximize2 size={10} color="var(--text-secondary)" />
          <span>Focus</span>
        </button>

        <button
          type="button"
          className={`status-chip-btn ${isAiAssistantOpen ? 'open' : ''}`}
          data-testid="statusbar-ai-assistant-btn"
          title="Open Insiderview Assistant (Free Built-in Help & Software Guide)"
          onClick={() => setAiAssistantOpen(!isAiAssistantOpen)}
          style={{
            borderColor: isAiAssistantOpen
              ? isLightTheme
                ? '#38BDF8'
                : 'rgba(56, 189, 248, 0.65)'
              : undefined,
            backgroundColor: isAiAssistantOpen && isLightTheme ? '#E0F2FE' : undefined,
            color: isAiAssistantOpen
              ? isLightTheme
                ? '#0369A1'
                : '#7DD3FC'
              : undefined,
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              backgroundColor: '#10B981',
              display: 'inline-block',
            }}
          />
          <MessageCircle size={10} color={isLightTheme ? '#0284C7' : '#38BDF8'} />
          <span>Assistant</span>
        </button>

        {/* Clean Engine Diagnostics Popover (keeps technical details accessible without noise) */}
        <div className="status-diagnostics-wrap" ref={diagWrapRef}>
          <button
            type="button"
            className={`status-chip-btn ${diagnosticsOpen ? 'open' : ''}`}
            data-testid="statusbar-diagnostics-btn"
            aria-expanded={diagnosticsOpen}
            title={`${engineHealthyLabel} · ${dbBreakdownTitle}`}
            onClick={() => setDiagnosticsOpen((prev) => !prev)}
          >
            <Database size={10} color="var(--accent-primary)" />
            <span>System</span>
          </button>

          <div
            className={`status-diagnostics-popover ${diagnosticsOpen ? 'open' : ''}`}
            data-testid="statusbar-diagnostics-popover"
            role="region"
            aria-label="Engine Diagnostics"
          >
            <div className="diag-title">System & Storage Diagnostics</div>
            {backendStatus?.port && (
              <div className="diag-row">
                <span>Local IPC Endpoint</span>
                <span className="diag-val">127.0.0.1:{backendStatus.port}</span>
              </div>
            )}
            <div className="diag-row" data-testid="diag-total-db-size">
              <span>Total DB Size</span>
              <span className="diag-val">{formattedTotalDbSize}</span>
            </div>
            {typeof dbInfo?.sqliteSizeBytes === 'number' && (
              <div className="diag-row" data-testid="diag-sqlite-db-size">
                <span>SQLite (App + WAL)</span>
                <span className="diag-val">{formatStorageBytes(dbInfo.sqliteSizeBytes)}</span>
              </div>
            )}
            {typeof dbInfo?.duckdbSizeBytes === 'number' && (
              <div className="diag-row" data-testid="diag-duckdb-size">
                <span>DuckDB (Market)</span>
                <span className="diag-val">{formatStorageBytes(dbInfo.duckdbSizeBytes)}</span>
              </div>
            )}
            {typeof dbInfo?.parquetSizeBytes === 'number' && (
              <div className="diag-row" data-testid="diag-parquet-size">
                <span>Parquet Archive</span>
                <span className="diag-val">
                  {formatStorageBytes(dbInfo.parquetSizeBytes)}
                  {typeof dbInfo.parquetFilesCount === 'number' && dbInfo.parquetFilesCount > 0
                    ? ` (${dbInfo.parquetFilesCount})`
                    : ''}
                </span>
              </div>
            )}
            <div className="diag-row">
              <span>SQLite Journal</span>
              <span className="diag-val">
                {dbInfo
                  ? `${dbInfo.journalMode.toUpperCase()} · v${dbInfo.schemaVersion}`
                  : 'WAL · v6'}
              </span>
            </div>
            <div className="diag-row">
              <span>Instruments Catalog</span>
              <span className="diag-val">{catalogCount} Instruments</span>
            </div>
            {wsTransportStatus && (
              <div className="diag-row" data-testid="diag-feed-transport">
                <span>Market Feed Transport</span>
                <span
                  className="diag-val"
                  style={{
                    color:
                      wsTransportStatus.transport === 'HYBRID_WS_REST'
                        ? 'var(--color-bullish)'
                        : 'var(--text-primary)',
                  }}
                >
                  {wsTransportStatus.transport === 'HYBRID_WS_REST'
                    ? `LIVE WS (${wsTransportStatus.activeStreams} ch · ${wsTransportStatus.avgLatencyMs}ms${wsTransportStatus.ticksPerSec > 0 ? ` · ${wsTransportStatus.ticksPerSec} t/s` : ''})`
                    : 'HTTP REST'}
                </span>
              </div>
            )}
            {wsTransportStatus && wsTransportStatus.activeStreams > 0 && (
              <div className="diag-row" data-testid="diag-ws-integrity">
                <span>WS Gaps / Reconnects</span>
                <span className="diag-val">
                  {wsTransportStatus.sequenceGapsDetected} gaps · {wsTransportStatus.reconnectCount} reconn
                </span>
              </div>
            )}
            {healthTelemetry?.storage?.duckdb && (
              <div className="diag-row" data-testid="diag-duckdb-rows">
                <span>Indexed Market Data</span>
                <span className="diag-val">
                  {healthTelemetry.storage.duckdb.candleRows.toLocaleString()} bars ·{' '}
                  {(healthTelemetry.storage.duckdb.footprintClusterRows ?? 0).toLocaleString()} fp ·{' '}
                  {healthTelemetry.storage.duckdb.timeSalesRows.toLocaleString()} ticks
                </span>
              </div>
            )}
            {healthTelemetry?.liveBatcher && (
              <div className="diag-row" data-testid="diag-ipc-batcher">
                <span>IPC Batching / L2</span>
                <span className="diag-val">
                  {healthTelemetry.liveBatcher.avgEventsPerBatch ?? 0} ev/frame ·{' '}
                  {healthTelemetry.liveBatcher.binaryOrderBookPacking ? 'Float64 L2' : 'JSON'}
                </span>
              </div>
            )}
            {(() => {
              const gpuTel = getGpuRendererTelemetry();
              const workerTel = orderflowWorkerClient.getStats();
              return (
                <>
                  <div className="diag-row" data-testid="diag-gpu-renderer">
                    <span>Chart GPU Engine</span>
                    <span
                      className="diag-val"
                      style={{
                        color: gpuTel.backend === 'WEBGL2' ? 'var(--color-bullish)' : 'var(--text-primary)',
                      }}
                      title={gpuTel.rendererName}
                    >
                      {gpuTel.backend === 'WEBGL2'
                        ? `WebGL2 GPU (${gpuTel.lastFrameRects} rects · ${gpuTel.lastFrameMs}ms)`
                        : 'Canvas2D'}
                    </span>
                  </div>
                  <div className="diag-row" data-testid="diag-compute-worker">
                    <span>Orderflow Worker</span>
                    <span className="diag-val">
                      {workerTel.workerActive ? 'Thread Active' : 'Sync Ready'} · {workerTel.jobsCompleted} jobs
                    </span>
                  </div>
                  <div className="diag-row" data-testid="diag-live-fps">
                    <span>Render Rate (Live)</span>
                    <span
                      className="diag-val"
                      style={{
                        color:
                          liveFpsSample && liveFpsSample.fps < 45
                            ? 'var(--color-warning)'
                            : 'var(--color-bullish)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {liveFpsSample ? `${liveFpsSample.fps} FPS · ${liveFpsSample.frameMs}ms` : 'Measuring...'}
                    </span>
                  </div>
                </>
              );
            })()}
            {healthTelemetry?.watchdog && !window.insiderview?.__isWebRuntime && (
              <>
                <div className="diag-row" data-testid="diag-eventloop-lag">
                  <span>Event-Loop Lag (p95)</span>
                  <span
                    className="diag-val"
                    style={{
                      color:
                        healthTelemetry.watchdog.eventLoopLagP95Ms > 50
                          ? 'var(--color-warning)'
                          : 'var(--color-bullish)',
                    }}
                  >
                    {healthTelemetry.watchdog.eventLoopLagP95Ms} ms · Worker {healthTelemetry.watchdog.workerState}
                  </span>
                </div>
                <div className="diag-row" data-testid="diag-runtime-memory">
                  <span>Process RAM (Main / UI)</span>
                  <span
                    className="diag-val"
                    style={{
                      color:
                        healthTelemetry.watchdog.memoryPressureState === 'CRITICAL'
                          ? 'var(--color-bearish)'
                          : healthTelemetry.watchdog.memoryPressureState === 'ELEVATED'
                            ? 'var(--color-warning)'
                            : 'var(--text-primary)',
                    }}
                  >
                    {healthTelemetry.watchdog.mainRssMb} MB / {healthTelemetry.watchdog.rendererRssMb} MB
                  </span>
                </div>
              </>
            )}
            {healthTelemetry?.storage?.durability && (
              <div className="diag-row" data-testid="diag-durability-status">
                <span>Durability (CRC32 WAL / Bak)</span>
                <span
                  className="diag-val"
                  style={{
                    color: healthTelemetry.storage.durability.sqliteIntegrityOk
                      ? 'var(--color-bullish)'
                      : 'var(--color-warning)',
                  }}
                >
                  {healthTelemetry.storage.durability.sqliteBackupCount} bak · WAL{' '}
                  {formatStorageBytes(healthTelemetry.storage.durability.tickJournalBytes)}
                  {typeof healthTelemetry.storage.durability.diskQuotaGb === 'number'
                    ? ` · ${healthTelemetry.storage.durability.diskQuotaGb}GB cap`
                    : ''}
                </span>
              </div>
            )}
            <div className="diag-row">
              <span>{window.insiderview?.__isWebRuntime ? 'Web Security' : 'Electron Security'}</span>
              <span className="diag-val" style={{ color: 'var(--color-bullish)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ShieldCheck size={12} />
                {window.insiderview?.__isWebRuntime ? 'HTTPS + Cloudflare Edge JWT' : 'IPC ContextBridge Isolated'}
              </span>
            </div>

            {/* Institutional Data & Connection Maintenance Controls */}
            <div
              style={{
                display: 'flex',
                gap: 6,
                marginTop: 8,
                paddingTop: 8,
                borderTop: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <button
                type="button"
                disabled={diagBusy}
                data-testid="diag-reconnect-ws-btn"
                onClick={() => {
                  if (!window.insiderview?.system?.forceReconnectFeeds) return;
                  setDiagBusy(true);
                  setDiagActionMsg(null);
                  void window.insiderview.system
                    .forceReconnectFeeds()
                    .then(() => {
                      setDiagActionMsg({ text: 'WS feeds reconnected', isError: false });
                      setDiagRefreshNonce((n) => n + 1);
                    })
                    .catch(() => setDiagActionMsg({ text: 'Reconnect failed', isError: true }))
                    .finally(() => setDiagBusy(false));
                }}
                style={{
                  flex: 1,
                  padding: '4px 6px',
                  fontSize: 10.5,
                  borderRadius: 4,
                  background: 'rgba(59, 130, 246, 0.14)',
                  border: '1px solid rgba(59, 130, 246, 0.35)',
                  color: '#93C5FD',
                  cursor: diagBusy ? 'wait' : 'pointer',
                  fontWeight: 600,
                }}
              >
                Reconnect WS
              </button>
              {!window.insiderview?.__isWebRuntime && (
                <>
                  <button
                    type="button"
                    disabled={diagBusy}
                    data-testid="diag-compact-db-btn"
                    onClick={() => {
                      if (!window.insiderview?.system?.compactAndArchive) return;
                      setDiagBusy(true);
                      setDiagActionMsg(null);
                      void window.insiderview.system
                        .compactAndArchive({ pruneOlderThanDays: 14 })
                        .then((res) => {
                          setDiagActionMsg({
                            text: `Compacted (${res.exportedFiles} parquet · ${formatStorageBytes(res.totalBytesAfter)})`,
                            isError: false,
                          });
                          setDiagRefreshNonce((n) => n + 1);
                        })
                        .catch(() => setDiagActionMsg({ text: 'Compact failed', isError: true }))
                        .finally(() => setDiagBusy(false));
                    }}
                    style={{
                      flex: 1,
                      padding: '4px 6px',
                      fontSize: 10.5,
                      borderRadius: 4,
                      background: 'rgba(16, 185, 129, 0.14)',
                      border: '1px solid rgba(16, 185, 129, 0.35)',
                      color: '#34D399',
                      cursor: diagBusy ? 'wait' : 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    Compact DB
                  </button>
                  <button
                    type="button"
                    disabled={diagBusy}
                    data-testid="diag-clear-fp-cache-btn"
                    onClick={() => {
                      if (!window.insiderview?.system?.clearFootprintClusters) return;
                      setDiagBusy(true);
                      setDiagActionMsg(null);
                      void window.insiderview.system
                        .clearFootprintClusters()
                        .then((res) => {
                          setDiagActionMsg({ text: `Cleared ${res.deletedRows} FP clusters`, isError: false });
                          setDiagRefreshNonce((n) => n + 1);
                        })
                        .catch(() => setDiagActionMsg({ text: 'Clear failed', isError: true }))
                        .finally(() => setDiagBusy(false));
                    }}
                    style={{
                      flex: 1,
                      padding: '4px 6px',
                      fontSize: 10.5,
                      borderRadius: 4,
                      background: 'rgba(245, 158, 11, 0.12)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      color: '#FBBF24',
                      cursor: diagBusy ? 'wait' : 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    Clear FP
                  </button>
                </>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              {!window.insiderview?.__isWebRuntime && (
                <button
                  type="button"
                  data-testid="diag-open-data-manager-btn"
                  onClick={() => {
                    setDiagnosticsOpen(false);
                    setStorageManagerOpen(true);
                  }}
                  style={{
                    flex: 1,
                    padding: '5px 8px',
                    fontSize: 11,
                    borderRadius: 4,
                    background: 'rgba(99, 102, 241, 0.16)',
                    border: '1px solid rgba(99, 102, 241, 0.42)',
                    color: '#C7D2FE',
                    cursor: 'pointer',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                  }}
                >
                  <HardDrive size={12} />
                  Data &amp; Storage
                </button>
              )}
              <button
                type="button"
                data-testid="diag-export-report-btn"
                title="Export sanitized diagnostic JSON report (no API keys or secrets included)"
                onClick={() => {
                  const st = useAppStore.getState();
                  const report = buildSanitizedDiagnosticReport({
                    connectionState: st.connectionState,
                    streamState: st.streamState,
                    streamChannel: st.streamChannel,
                    selectedSymbol: st.selectedSymbol,
                    selectedInstrumentId: st.selectedInstrumentId,
                    activeTimeframe: st.activeTimeframe,
                    activeChartType: st.activeChartType,
                    candleCount: st.candles.length,
                    indicatorCount: st.indicators.length,
                    activeAlertCount: st.alerts.filter((a) => a.status === 'ACTIVE').length,
                    compareEnabled: st.compareOverlayConfig.enabled,
                    mansfieldRsEnabled: st.mansfieldRsConfig.enabled,
                    liveFps: liveFpsSample?.fps ?? null,
                    liveFrameMs: liveFpsSample?.frameMs ?? null,
                    gpuTelemetry: getGpuRendererTelemetry(),
                    workerTelemetry: orderflowWorkerClient.getStats(),
                    wsTransportStatus,
                    healthTelemetry,
                  });
                  const { filename, jsonBytes } = downloadDiagnosticReportJson(report);
                  setDiagActionMsg({
                    text: `Exported ${filename} (${Math.round(jsonBytes / 1024 * 10) / 10} KB)`,
                    isError: false,
                  });
                }}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  fontSize: 11,
                  borderRadius: 4,
                  background: 'rgba(14, 165, 233, 0.14)',
                  border: '1px solid rgba(14, 165, 233, 0.42)',
                  color: '#7DD3FC',
                  cursor: 'pointer',
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                }}
              >
                <Download size={12} />
                Export Diagnostics
              </button>
            </div>
            {diagActionMsg && (
              <div
                style={{
                  fontSize: 10.5,
                  color: diagActionMsg.isError ? '#EF4444' : '#34D399',
                  marginTop: 4,
                  textAlign: 'center',
                }}
              >
                {diagActionMsg.text}
              </div>
            )}
          </div>
        </div>

        <StatusBarClock />
      </div>
      <DataStorageManagerModal
        open={storageManagerOpen}
        onClose={() => setStorageManagerOpen(false)}
      />
    </footer>
  );
};
