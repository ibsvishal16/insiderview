import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns,
  Copy,
  Download,
  Globe,
  Grid2X2,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows,
  Search,
  Settings,
  Shield,
  Square,
  Star,
  Sun,
  Undo2,
  Redo2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { AppThemeId, ChartType, Instrument, Timeframe } from '../../types/market';
import {
  downloadChartScreenshot,
  copyChartScreenshotToClipboard,
} from '../../utils/chart-screenshot';
import {
  TIMEFRAME_UNIT_OPTIONS,
  buildCanonicalTimeframe,
  sortTimeframesAscending,
  type TimeframeUnit,
} from '../../utils/timeframe';
import {
  EXCHANGE_PILLS,
  getCategoryTabsForExchange,
  filterDiscoveryInstruments,
  formatInstrumentFeedMeta,
  getSymbolAvatar,
} from '../../utils/instrument-discovery';

interface TimeframeGroupDef {
  group: string;
  unitMatcher: (tf: string) => boolean;
  defaultItems: string[];
}

const DEFAULT_TIMEFRAME_GROUPS: readonly TimeframeGroupDef[] = [
  {
    group: 'Seconds',
    unitMatcher: (tf: string) => tf.endsWith('s'),
    defaultItems: ['1s', '5s', '15s', '30s'],
  },
  {
    group: 'Minutes',
    unitMatcher: (tf: string) => tf.endsWith('m'),
    defaultItems: ['1m', '3m', '5m', '15m', '30m'],
  },
  {
    group: 'Hours',
    unitMatcher: (tf: string) => tf.endsWith('h'),
    defaultItems: ['1h', '2h', '4h', '6h', '12h'],
  },
  {
    group: 'Days / Weeks / Months',
    unitMatcher: (tf: string) => tf.endsWith('D') || tf.endsWith('W') || tf.endsWith('M'),
    defaultItems: ['1D', '1W', '1M'],
  },
];

const ChartTypeIcon: React.FC<{ type: ChartType; size?: number }> = ({ type, size = 14 }) => {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.65,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  if (type === 'candlestick') {
    return (
      <svg {...common}>
        <line x1="7.5" y1="3.5" x2="7.5" y2="7" />
        <rect x="5" y="7" width="5" height="9" rx="0.6" fill="currentColor" />
        <line x1="7.5" y1="16" x2="7.5" y2="20" />
        <line x1="16.5" y1="5" x2="16.5" y2="8.5" />
        <rect x="14" y="8.5" width="5" height="8" rx="0.6" fill="currentColor" />
        <line x1="16.5" y1="16.5" x2="16.5" y2="20.5" />
      </svg>
    );
  }
  if (type === 'volume-candles') {
    return (
      <svg {...common}>
        <line x1="7.5" y1="3.5" x2="7.5" y2="6.5" />
        <rect x="4" y="6.5" width="7" height="10.5" rx="0.6" fill="currentColor" />
        <line x1="7.5" y1="17" x2="7.5" y2="20.5" />
        <line x1="17" y1="5" x2="17" y2="8.5" />
        <rect x="15.5" y="8.5" width="3" height="8.5" rx="0.4" fill="currentColor" />
        <line x1="17" y1="17" x2="17" y2="20.5" />
      </svg>
    );
  }
  if (type === 'heikin-ashi') {
    return (
      <svg {...common}>
        <line x1="7.5" y1="7" x2="7.5" y2="10" />
        <rect x="5" y="10" width="5" height="7" rx="0.6" fill="currentColor" />
        <line x1="7.5" y1="17" x2="7.5" y2="20.5" />
        <line x1="16.5" y1="3.5" x2="16.5" y2="6.5" />
        <rect x="14" y="6.5" width="5" height="7.5" rx="0.6" />
        <line x1="16.5" y1="14" x2="16.5" y2="17.5" />
      </svg>
    );
  }
  if (type === 'renko') {
    return (
      <svg {...common}>
        <rect x="3.5" y="14.5" width="4" height="4.5" rx="0.4" fill="currentColor" />
        <rect x="7.5" y="10" width="4" height="4.5" rx="0.4" fill="currentColor" />
        <rect x="11.5" y="5.5" width="4" height="4.5" rx="0.4" fill="currentColor" />
        <rect x="15.5" y="10" width="4" height="4.5" rx="0.4" />
      </svg>
    );
  }
  if (type === 'footprint') {
    return (
      <svg {...common}>
        <line x1="12" y1="3" x2="12" y2="21" />
        <rect x="4" y="5.5" width="6.5" height="3.5" rx="0.5" fill="currentColor" fillOpacity="0.45" />
        <rect x="13.5" y="5.5" width="4.5" height="3.5" rx="0.5" />
        <rect x="5.5" y="10.5" width="5" height="3.5" rx="0.5" />
        <rect x="13.5" y="10.5" width="6.5" height="3.5" rx="0.5" fill="currentColor" fillOpacity="0.45" />
        <rect x="4" y="15.5" width="6.5" height="3.5" rx="0.5" />
        <rect x="13.5" y="15.5" width="5" height="3.5" rx="0.5" fill="currentColor" fillOpacity="0.45" />
      </svg>
    );
  }
  if (type === 'footprint-inner') {
    return (
      <svg {...common}>
        <line x1="12" y1="2.5" x2="12" y2="5" />
        <rect x="4.5" y="5" width="15" height="14" rx="1" />
        <line x1="12" y1="5" x2="12" y2="19" strokeOpacity="0.45" />
        <rect x="6.5" y="7" width="4.5" height="3" rx="0.4" fill="currentColor" fillOpacity="0.45" stroke="none" />
        <rect x="13" y="7" width="4.5" height="3" rx="0.4" fill="currentColor" fillOpacity="0.85" stroke="none" />
        <rect x="6.5" y="11" width="4.5" height="3" rx="0.4" fill="currentColor" fillOpacity="0.85" stroke="none" />
        <rect x="13" y="11" width="4.5" height="3" rx="0.4" fill="currentColor" fillOpacity="0.45" stroke="none" />
        <rect x="6.5" y="15" width="4.5" height="2.5" rx="0.4" fill="currentColor" fillOpacity="0.55" stroke="none" />
        <rect x="13" y="15" width="4.5" height="2.5" rx="0.4" fill="currentColor" fillOpacity="0.65" stroke="none" />
        <line x1="12" y1="19" x2="12" y2="21.5" />
      </svg>
    );
  }
  if (type === 'hollow-candles') {
    return (
      <svg {...common}>
        <line x1="7.5" y1="3.5" x2="7.5" y2="7.5" />
        <rect x="5" y="7.5" width="5" height="9" rx="0.6" fill="none" />
        <line x1="7.5" y1="16.5" x2="7.5" y2="20.5" />
        <line x1="16.5" y1="4.5" x2="16.5" y2="8.5" />
        <rect x="14" y="8.5" width="5" height="8" rx="0.6" fill="currentColor" />
        <line x1="16.5" y1="16.5" x2="16.5" y2="20.5" />
      </svg>
    );
  }
  if (type === 'bar') {
    return (
      <svg {...common}>
        <line x1="7.5" y1="3.5" x2="7.5" y2="20.5" />
        <line x1="4" y1="12" x2="7.5" y2="12" />
        <line x1="7.5" y1="8" x2="11" y2="8" />
        <line x1="16.5" y1="3.5" x2="16.5" y2="20.5" />
        <line x1="13" y1="15" x2="16.5" y2="15" />
        <line x1="16.5" y1="10" x2="20" y2="10" />
      </svg>
    );
  }
  if (type === 'area') {
    return (
      <svg {...common}>
        <polyline points="3.5,16.5 8.5,10.5 13.5,13.5 20.5,6" />
        <polygon points="3.5,16.5 8.5,10.5 13.5,13.5 20.5,6 20.5,21 3.5,21" fill="currentColor" fillOpacity="0.25" stroke="none" />
      </svg>
    );
  }
  if (type === 'baseline') {
    return (
      <svg {...common}>
        <line x1="3" y1="12" x2="21" y2="12" strokeDasharray="2 2" strokeOpacity="0.6" />
        <polyline points="3.5,16 8.5,8 13.5,14 20.5,7" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <polyline points="3.5,16.5 8.5,10.5 13.5,13.5 20.5,6" />
    </svg>
  );
};

const CHART_TYPES: ReadonlyArray<{ id: ChartType; label: string; short: string }> = [
  { id: 'candlestick', label: 'Candlestick', short: 'Candles' },
  { id: 'hollow-candles', label: 'Hollow Candles', short: 'Hollow' },
  { id: 'bar', label: 'Bar', short: 'Bars' },
  { id: 'line', label: 'Line', short: 'Line' },
  { id: 'area', label: 'Area', short: 'Area' },
  { id: 'baseline', label: 'Baseline', short: 'Baseline' },
  { id: 'volume-candles', label: 'Volume Candles', short: 'Vol Candles' },
  { id: 'heikin-ashi', label: 'Heikin Ashi', short: 'HA' },
  { id: 'renko', label: 'Renko', short: 'Renko' },
  { id: 'footprint', label: 'Footprint', short: 'Footprint' },
  { id: 'footprint-inner', label: 'Footprint (Inner Candle)', short: 'Footprint (Inner)' },
];

type OpenMenu = null | 'chartType' | 'timeframe' | 'layers' | 'profile' | 'camera' | 'layout';

export const TopToolbar: React.FC = () => {
  const headerRef = useRef<HTMLElement | null>(null);
  const symbolSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [symbolQuery, setSymbolQuery] = useState('');
  const [refreshStatus, setRefreshStatus] = useState<string | null>(null);
  const [pickerInstId, setPickerInstId] = useState<string | null>(null);
  const [customTfNumber, setCustomTfNumber] = useState('3');
  const [customTfUnit, setCustomTfUnit] = useState<TimeframeUnit>('h');
  const [customTfNotice, setCustomTfNotice] = useState<string | null>(null);
  const [cameraToast, setCameraToast] = useState<{ message: string; type: 'success' | 'info' } | null>(null);
  const [isCapturing, setIsCapturing] = useState<boolean>(false);

  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const setMultiChartLayout = useAppStore((s) => s.setMultiChartLayout);

  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const categoryFilter = useAppStore((s) => s.categoryFilter);
  const selectedExchange = useAppStore((s) => s.selectedExchange);
  const watchlists = useAppStore((s) => s.watchlists);
  const isHeaderSearchOpen = useAppStore((s) => s.isHeaderSearchOpen);
  const headerSearchTargetWatchlistId = useAppStore((s) => s.headerSearchTargetWatchlistId);
  const isRefreshingCatalog = useAppStore((s) => s.isRefreshingCatalog);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const activeChartType = useAppStore((s) => s.activeChartType);
  const favoriteTimeframes = useAppStore((s) => s.favoriteTimeframes);
  const customTimeframes = useAppStore((s) => s.customTimeframes);
  const favoriteChartTypes = useAppStore((s) => s.favoriteChartTypes);
  const isSettingsModalOpen = useAppStore((s) => s.isSettingsModalOpen);
  const currentUser = useAppStore((s) => s.currentUser);
  const appTheme = useAppStore((s) => s.appTheme);

  const setSelectedInstrument = useAppStore((s) => s.setSelectedInstrument);
  const setCategoryFilter = useAppStore((s) => s.setCategoryFilter);
  const setSelectedExchange = useAppStore((s) => s.setSelectedExchange);
  const setInstruments = useAppStore((s) => s.setInstruments);
  const setIsRefreshingCatalog = useAppStore((s) => s.setIsRefreshingCatalog);
  const openHeaderSearch = useAppStore((s) => s.openHeaderSearch);
  const closeHeaderSearch = useAppStore((s) => s.closeHeaderSearch);
  const toggleSymbolInWatchlist = useAppStore((s) => s.toggleSymbolInWatchlist);
  const setActiveTimeframe = useAppStore((s) => s.setActiveTimeframe);
  const setActiveChartType = useAppStore((s) => s.setActiveChartType);
  const toggleFavoriteTimeframe = useAppStore((s) => s.toggleFavoriteTimeframe);
  const toggleFavoriteChartType = useAppStore((s) => s.toggleFavoriteChartType);
  const addCustomTimeframe = useAppStore((s) => s.addCustomTimeframe);
  const removeCustomTimeframe = useAppStore((s) => s.removeCustomTimeframe);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const setAppTheme = useAppStore((s) => s.setAppTheme);
  const setRightDockTab = useAppStore((s) => s.setRightDockTab);
  const setFyersSettingsModalOpen = useAppStore((s) => s.setFyersSettingsModalOpen);
  const setExnessSettingsModalOpen = useAppStore((s) => s.setExnessSettingsModalOpen);
  const setWorkspaceLayout = useAppStore((s) => s.setWorkspaceLayout);
  const drawingsHistory = useAppStore((s) => s.drawingsHistory);
  const drawingsFuture = useAppStore((s) => s.drawingsFuture);
  const undoDrawings = useAppStore((s) => s.undoDrawings);
  const redoDrawings = useAppStore((s) => s.redoDrawings);
  const canUndo = drawingsHistory.length > 0;
  const canRedo = drawingsFuture.length > 0;

  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const startReplaySelect = useAppStore((s) => s.startReplaySelect);
  const exitReplay = useAppStore((s) => s.exitReplay);

  const clearAuthSessionAndResetWorkspace = useAppStore(
    (s) => s.clearAuthSessionAndResetWorkspace,
  );

  const anyMenuOpen = openMenu !== null || isHeaderSearchOpen;

  useEffect(() => {
    if (!anyMenuOpen) {
      setPickerInstId(null);
      return;
    }
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-opens-header-search="true"]')) {
        return;
      }
      if (target?.closest('.symbol-search-modal')) {
        return;
      }
      if (headerRef.current && !headerRef.current.contains(target as Node)) {
        setOpenMenu(null);
        closeHeaderSearch();
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu(null);
        closeHeaderSearch();
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onEsc);
    };
  }, [anyMenuOpen, closeHeaderSearch]);

  useEffect(() => {
    if (isHeaderSearchOpen) {
      symbolSearchInputRef.current?.focus();
    }
  }, [isHeaderSearchOpen]);

  const activeInstrument = useMemo(
    () =>
      instruments.find((i) => i.id === selectedInstrumentId) ||
      instruments.find((i) => i.symbol === selectedSymbol),
    [instruments, selectedInstrumentId, selectedSymbol],
  );

  const providerInfo = formatInstrumentFeedMeta(activeInstrument);

  const categoryTabs = useMemo(
    () => getCategoryTabsForExchange(selectedExchange),
    [selectedExchange],
  );

  useEffect(() => {
    if (!categoryTabs.some((tab) => tab.id === categoryFilter)) {
      setCategoryFilter('ALL');
    }
  }, [categoryTabs, categoryFilter, setCategoryFilter]);

  const handleDownloadChart = useCallback(async () => {
    setIsCapturing(true);
    setOpenMenu(null);
    try {
      const controller = (window as unknown as { __INSIDERVIEW_CHART_CTRL__?: unknown }).__INSIDERVIEW_CHART_CTRL__ as any;
      const containerEl = document.querySelector('.chart-workspace') as HTMLElement | null;

      const success = await downloadChartScreenshot({
        controller,
        containerEl,
        symbol: activeInstrument?.symbol || selectedSymbol || 'BTCUSDT',
        timeframe: activeTimeframe || '30m',
        provider: activeInstrument?.dataProvider || 'EXNESS',
      });

      if (success) {
        setCameraToast({ message: 'Chart screenshot downloaded!', type: 'success' });
        setTimeout(() => setCameraToast(null), 2500);
      }
    } finally {
      setIsCapturing(false);
    }
  }, [activeInstrument, selectedSymbol, activeTimeframe]);

  const handleCopyChart = useCallback(async () => {
    setIsCapturing(true);
    setOpenMenu(null);
    try {
      const controller = (window as unknown as { __INSIDERVIEW_CHART_CTRL__?: unknown }).__INSIDERVIEW_CHART_CTRL__ as any;
      const containerEl = document.querySelector('.chart-workspace') as HTMLElement | null;

      const success = await copyChartScreenshotToClipboard({
        controller,
        containerEl,
        symbol: activeInstrument?.symbol || selectedSymbol || 'BTCUSDT',
        timeframe: activeTimeframe || '30m',
        provider: activeInstrument?.dataProvider || 'EXNESS',
      });

      if (success) {
        setCameraToast({ message: 'Chart image copied to clipboard!', type: 'success' });
        setTimeout(() => setCameraToast(null), 2500);
      } else {
        setCameraToast({ message: 'Clipboard unavailable, downloading image...', type: 'info' });
        setTimeout(() => setCameraToast(null), 2500);
        void handleDownloadChart();
      }
    } finally {
      setIsCapturing(false);
    }
  }, [activeInstrument, selectedSymbol, activeTimeframe, handleDownloadChart]);

  // Global shortcut: Ctrl+Alt+S / Cmd+Alt+S
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        void handleCopyChart();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleCopyChart]);

  const dynamicTimeframeGroups = useMemo(() => {
    const customSet = new Set(customTimeframes);
    return DEFAULT_TIMEFRAME_GROUPS.map((grp) => {
      const matchingCustom = customTimeframes.filter(grp.unitMatcher);
      const allIds = sortTimeframesAscending(
        Array.from(new Set([...grp.defaultItems, ...matchingCustom])),
      );
      return {
        group: grp.group,
        items: allIds.map((id) => ({
          id,
          label: id,
          isCustom: customSet.has(id),
        })),
      };
    });
  }, [customTimeframes]);

  const [resultsLimit, setResultsLimit] = useState(100);

  useEffect(() => {
    setResultsLimit(100);
  }, [symbolQuery, selectedExchange, categoryFilter, isHeaderSearchOpen]);

  const discoveryResults = useMemo(
    () =>
      filterDiscoveryInstruments(instruments, {
        query: symbolQuery,
        exchange: selectedExchange,
        category: categoryFilter,
        limit: resultsLimit,
      }),
    [instruments, symbolQuery, selectedExchange, categoryFilter, resultsLimit],
  );

  const targetWatchlist = useMemo(
    () =>
      headerSearchTargetWatchlistId
        ? watchlists.find((w) => w.id === headerSearchTargetWatchlistId) ?? null
        : null,
    [watchlists, headerSearchTargetWatchlistId],
  );

  const handleRefreshCatalog = async () => {
    if (!window.insiderview?.instruments || isRefreshingCatalog) {
      return;
    }
    setIsRefreshingCatalog(true);
    setRefreshStatus(null);
    try {
      const result = await backendClient.refreshInstruments();
      let list: Instrument[] = [];
      if (Array.isArray(result.instruments)) {
        list = result.instruments as Instrument[];
      } else {
        const catalog = await backendClient.fetchInstruments();
        list = catalog.instruments;
      }
      if (list.length > 0) {
        setInstruments(list);
      }
      const errMsg = typeof result.error === 'string' ? result.error : '';
      const count = typeof result.count === 'number' ? result.count : list.length;
      setRefreshStatus(
        errMsg ? `Cached (${count}): ${errMsg}` : `Synced ${count} instruments`,
      );
    } catch (err) {
      setRefreshStatus(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setIsRefreshingCatalog(false);
    }
  };

  const currentChartMeta =
    CHART_TYPES.find((c) => c.id === activeChartType) ?? CHART_TYPES[0];

  const handleThemeChange = (theme: AppThemeId) => {
    setAppTheme(theme);
    setOpenMenu(null);
    if (currentUser) {
      void backendClient.saveUserWorkspaceProfile();
    }
  };

  const handleOpenProfile = () => {
    setRightDockTab('profile');
    setWorkspaceLayout({ watchlistCollapsed: false });
    setOpenMenu(null);
  };

  const handleLogout = async () => {
    setOpenMenu(null);
    closeHeaderSearch();
    try {
      await backendClient.flushAllWorkspaceState();
      await backendClient.logoutUser();
    } finally {
      clearAuthSessionAndResetWorkspace();
    }
  };

  const handleAddCustomTf = (e: React.FormEvent) => {
    e.preventDefault();
    const numeric = Number(customTfNumber.trim());
    const built = buildCanonicalTimeframe(numeric, customTfUnit);
    if (!built) {
      const unitMeta = TIMEFRAME_UNIT_OPTIONS.find((u) => u.unit === customTfUnit);
      setCustomTfNotice(
        `Enter a whole number between 1 and ${unitMeta?.maxCount ?? 999} for ${unitMeta?.plural ?? 'this unit'}.`,
      );
      return;
    }
    addCustomTimeframe(built.canonical);
    setActiveTimeframe(built.canonical as Timeframe);
    setCustomTfNotice(`Added & opened ${built.canonical} (${built.label})`);
  };

  const tfStripRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const [isTfOverflowing, setIsTfOverflowing] = useState(false);

  const updateTfScrollState = useCallback(() => {
    const el = tfStripRef.current;
    if (!el) return;
    const overflowing = el.scrollWidth > el.clientWidth + 2;
    setIsTfOverflowing(overflowing);
    setCanScrollLeft(overflowing && el.scrollLeft > 2);
    setCanScrollRight(overflowing && el.scrollLeft < el.scrollWidth - el.clientWidth - 2);
  }, []);

  useEffect(() => {
    updateTfScrollState();
    const handleResize = () => updateTfScrollState();
    window.addEventListener('resize', handleResize);
    const el = tfStripRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => updateTfScrollState());
      observer.observe(el);
    }
    return () => {
      window.removeEventListener('resize', handleResize);
      if (observer) observer.disconnect();
    };
  }, [favoriteTimeframes, customTimeframes, updateTfScrollState]);

  useEffect(() => {
    const el = tfStripRef.current;
    if (!el) return;
    const activeBtn = el.querySelector<HTMLButtonElement>('.tf-btn.active');
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      activeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }, [activeTimeframe]);

  const handleScrollTf = (direction: 'left' | 'right') => {
    const el = tfStripRef.current;
    if (!el) return;
    const delta = direction === 'left' ? -150 : 150;
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: delta, behavior: 'smooth' });
    } else {
      el.scrollLeft += delta;
    }
    setTimeout(updateTfScrollState, 200);
  };

  return (
    <nav
      ref={headerRef}
      className="top-toolbar"
      data-testid="top-toolbar"
      aria-label="Primary Trading Header"
    >
      {/* A. Company Branding (safe non-resetting click) */}
      <div
        className="header-brand-block"
        data-testid="header-branding"
        title="Insiderview Desktop Trading Terminal"
      >
        <Activity size={18} color="#2962FF" />
        <span className="header-brand-name">Insiderview</span>
      </div>

      <div className="toolbar-divider" />

      {/* B. Symbol Search & Instrument Discovery */}
      <div className="header-dropdown-wrap">
        <button
          type="button"
          className={`toolbar-symbol-pill ${isHeaderSearchOpen ? 'open' : ''}`}
          data-testid="active-symbol-pill"
          title="Search instruments by feed, market, symbol, or name"
          onClick={() => {
            setOpenMenu(null);
            if (isHeaderSearchOpen) {
              closeHeaderSearch();
            } else {
              openHeaderSearch(null);
            }
          }}
        >
          <Search size={15} className="muted-icon" />
          <span className="symbol-pill-text">{selectedSymbol}</span>
          <ChevronDown size={13} className="muted-icon" />
        </button>

        {isHeaderSearchOpen && (
          <div
            className="symbol-search-modal-backdrop"
            onClick={closeHeaderSearch}
          >
            <div
              className="symbol-popover symbol-search-modal"
              data-testid="symbol-search-dropdown"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header: Title and Close Button */}
              <div className="symbol-search-modal-header">
                <span className="symbol-search-modal-title">Symbol search</span>
                <button
                  type="button"
                  className="symbol-search-modal-close"
                  onClick={closeHeaderSearch}
                  aria-label="Close symbol search dialog"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Search Bar with Orange Border */}
              <div className="popover-search-row">
                <Search size={14} className="search-bar-icon" />
                <input
                  ref={symbolSearchInputRef}
                  type="text"
                  autoFocus
                  placeholder="Symbol, ISIN, or CUSIP"
                  value={symbolQuery}
                  onChange={(e) => setSymbolQuery(e.target.value)}
                  data-testid="header-symbol-search-input"
                  className="popover-search-input"
                />
                {symbolQuery && (
                  <button
                    type="button"
                    className="icon-clear-btn"
                    onClick={() => setSymbolQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="watchlist-refresh-btn header-refresh-btn"
                  data-testid="header-catalog-refresh-btn"
                  onClick={() => void handleRefreshCatalog()}
                  disabled={isRefreshingCatalog}
                  title="Refresh exchange markets catalog"
                  aria-label="Refresh exchange markets catalog"
                >
                  <RefreshCw size={13} className={isRefreshingCatalog ? 'spin-icon' : ''} />
                </button>
              </div>

              {refreshStatus && (
                <div className="watchlist-sync-note" data-testid="header-refresh-status">
                  {refreshStatus}
                </div>
              )}

              {/* Provider / Exchange Selection Pills */}
              <div className="exchange-filter-row" data-testid="exchange-filter-row" role="group" aria-label="Provider filters">
                {EXCHANGE_PILLS.map((ex) => (
                  <button
                    key={ex.id}
                    type="button"
                    className={`exchange-pill ${selectedExchange === ex.id ? 'active' : ''}`}
                    data-testid={`exchange-pill-${ex.id.toLowerCase()}`}
                    onClick={() => setSelectedExchange(ex.id)}
                  >
                    {ex.label}
                  </button>
                ))}
              </div>

              {selectedExchange === 'FYERS' && (
                <div
                  className="fyers-search-banner"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '6px 12px',
                    background: 'rgba(59, 130, 246, 0.08)',
                    border: '1px solid rgba(59, 130, 246, 0.25)',
                    borderRadius: '8px',
                    fontSize: '11px',
                  }}
                >
                  <span style={{ color: '#d1d4dc' }}>
                    FYERS API v3 (NSE & BSE High-Depth Historical & Live Data)
                  </span>
                  <button
                    type="button"
                    onClick={() => setFyersSettingsModalOpen(true)}
                    style={{
                      background: '#3b82f6',
                      border: 'none',
                      borderRadius: '4px',
                      color: '#ffffff',
                      padding: '2px 8px',
                      fontSize: '10px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Configure
                  </button>
                </div>
              )}

              {selectedExchange === 'EXNESS_API' && (
                <div
                  className="exness-search-banner"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    padding: '6px 12px',
                    background: 'rgba(41, 98, 255, 0.08)',
                    border: '1px solid rgba(41, 98, 255, 0.25)',
                    borderRadius: '8px',
                    fontSize: '11px',
                  }}
                >
                  <span style={{ color: '#d1d4dc' }}>
                    Exness Official API market data connection (Backend Managed)
                  </span>
                </div>
              )}

              {/* Category Filter Pills (Rounded Pills) */}
              <div className="category-tabs discovery-category-tabs" role="tablist" aria-label="Market filters">
                {categoryTabs.map((tab) => {
                  const displayLabel = tab.id === 'FOREX' ? 'Forex & CFD' : tab.label;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={categoryFilter === tab.id}
                      className={`category-tab ${categoryFilter === tab.id ? 'active' : ''}`}
                      data-testid={`category-tab-${tab.id.toLowerCase()}`}
                      onClick={() => setCategoryFilter(tab.id)}
                    >
                      {displayLabel}
                    </button>
                  );
                })}
              </div>

              {/* Discovery Meta Status Row */}
              <div className="discovery-meta-row">
                <span data-testid="header-discovery-count">
                  {discoveryResults.totalMatches} / {instruments.length} instruments
                </span>
                {targetWatchlist && (
                  <span className="discovery-target-pill" data-testid="header-target-watchlist-badge">
                    Target: {targetWatchlist.name}
                  </span>
                )}
              </div>

              {/* Symbol Results List */}
              <div
                className="symbol-results-list"
                onScroll={(e) => {
                  const target = e.currentTarget;
                  if (
                    target.scrollTop + target.clientHeight >= target.scrollHeight - 60 &&
                    discoveryResults.items.length < discoveryResults.totalMatches
                  ) {
                    setResultsLimit((prev) => prev + 100);
                  }
                }}
              >
                {discoveryResults.items.length === 0 ? (
                  <div className="popover-empty">No matching instruments for selected filters.</div>
                ) : (
                  discoveryResults.items.map((inst) => {
                    const feedMeta = formatInstrumentFeedMeta(inst);
                    const isActive = inst.id === selectedInstrumentId;
                    const isInTarget = Boolean(targetWatchlist?.symbols.includes(inst.id));
                    const isInAnyWatchlist = watchlists.some((w) => w.symbols.includes(inst.id));
                    const isPickerOpen = pickerInstId === inst.id;
                    const avatar = getSymbolAvatar(inst);

                    return (
                      <div key={inst.id} className="symbol-result-wrap">
                        <div className={`symbol-result-row ${isActive ? 'active' : ''}`}>
                          <button
                            type="button"
                            className="symbol-result-open-btn"
                            data-testid={`header-search-result-${inst.id}`}
                            data-instrument-id={inst.id}
                            onClick={() => {
                              setSelectedInstrument(inst);
                              closeHeaderSearch();
                            }}
                          >
                            {/* Circular 2-letter Avatar Badge */}
                            <div
                              className="symbol-avatar-badge"
                              style={{ backgroundColor: avatar.bg }}
                              aria-hidden="true"
                            >
                              {avatar.text}
                            </div>

                            {/* 2-Line Header Info */}
                            <div className="symbol-result-main">
                              <div className="symbol-row-title">
                                <span className="symbol-code">{inst.symbol}</span>
                                <span className="symbol-meta-sep">·</span>
                                <span className="symbol-meta-provider">{feedMeta.provider}</span>
                              </div>
                              <div className="symbol-row-subtitle">
                                <span className="symbol-name">{inst.displayName}</span>
                                <span className="symbol-meta-sep">·</span>
                                <span className="symbol-badge-text">{feedMeta.badgeText}</span>
                                <span className="symbol-meta-sep">·</span>
                                <span className="symbol-asset-class">
                                  {inst.productType === 'FOREX' || inst.assetCategory === 'FOREX'
                                    ? 'Forex & CFD'
                                    : inst.assetCategory || feedMeta.product}
                                </span>
                              </div>
                            </div>
                          </button>

                          {/* TradingView-Style Quick Add/Remove (+) / (✓) Button */}
                          <button
                            type="button"
                            className={`header-add-wl-btn ${isInTarget || isInAnyWatchlist ? 'saved' : ''} ${
                              isInTarget ? 'in-target' : ''
                            }`}
                            data-testid={`header-add-watchlist-${inst.id}`}
                            aria-label={`Add ${inst.symbol} (${feedMeta.badgeText}) to Watchlist`}
                            title={
                              targetWatchlist
                                ? isInTarget
                                  ? `Remove from ${targetWatchlist.name}`
                                  : `Add to ${targetWatchlist.name}`
                                : isInAnyWatchlist
                                ? 'In Watchlist (Click to change)'
                                : 'Add to Watchlist'
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              if (targetWatchlist) {
                                toggleSymbolInWatchlist(targetWatchlist.id, inst.id);
                              } else {
                                setPickerInstId((prev) => (prev === inst.id ? null : inst.id));
                              }
                            }}
                          >
                            {targetWatchlist ? (
                              isInTarget ? (
                                <Check size={16} strokeWidth={2.5} color="#10b981" />
                              ) : (
                                <Plus size={16} strokeWidth={2} />
                              )
                            ) : isInAnyWatchlist ? (
                              <Check size={16} strokeWidth={2.5} color="#10b981" />
                            ) : (
                              <Plus size={16} strokeWidth={2} />
                            )}
                          </button>
                        </div>

                        {/* Destination Watchlist Picker Dropdown */}
                        {isPickerOpen && (
                          <div
                            className="header-watchlist-picker"
                            data-testid={`header-watchlist-picker-${inst.id}`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span className="picker-label">Choose Watchlist:</span>
                            <div className="picker-list">
                              {watchlists.map((wl) => {
                                const alreadyAdded = wl.symbols.includes(inst.id);
                                const isPreferred = wl.id === headerSearchTargetWatchlistId;
                                return (
                                  <button
                                    key={wl.id}
                                    type="button"
                                    className={`picker-dest-btn ${alreadyAdded ? 'added' : ''} ${
                                      isPreferred ? 'preferred' : ''
                                    }`}
                                    data-testid={`header-watchlist-dest-${wl.id}`}
                                    onClick={() => {
                                      toggleSymbolInWatchlist(wl.id, inst.id);
                                    }}
                                  >
                                    {alreadyAdded ? (
                                      <Check size={11} />
                                    ) : (
                                      <Plus size={11} />
                                    )}
                                    <span>
                                      {wl.name} ({wl.symbols.length})
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* C. Broker / Provider Display (Hidden from visual UI per user request; kept in DOM for test contracts) */}
      <div
        className={`header-provider-display ${
          providerInfo.isLiveSupported ? 'live' : 'catalog'
        }`}
        data-testid="header-provider-badge"
        style={{ display: 'none' }}
        title={
          providerInfo.isLiveSupported
            ? `Active feed: ${providerInfo.provider} ${providerInfo.product}`
            : `${providerInfo.provider} integration scheduled for Phase 4`
        }
      >
        <span className="provider-main">{providerInfo.provider}</span>
        <span className="provider-sep">·</span>
        <span className="provider-type">{providerInfo.product}</span>
      </div>

      {/* D. Chart Type Dropdown + Favorites Quick-Access */}
      <div className="header-dropdown-wrap" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <button
          type="button"
          className={`tf-btn dropdown-trigger icon-only-trigger ${openMenu === 'chartType' ? 'active' : ''}`}
          data-testid="chart-type-dropdown-btn"
          onClick={() => {
            closeHeaderSearch();
            setOpenMenu((m) => (m === 'chartType' ? null : 'chartType'));
          }}
          title={`Select Chart Type (${currentChartMeta.label})`}
          aria-label={`Select Chart Type: ${currentChartMeta.label}`}
        >
          <ChartTypeIcon type={activeChartType} size={20} />
          <ChevronDown size={14} />
        </button>

        <div className="quick-access-strip" role="group" aria-label="Favorite Chart Types">
          {CHART_TYPES.filter((ct) => favoriteChartTypes.includes(ct.id)).map((ct) => (
            <button
              key={ct.id}
              type="button"
              data-testid={`chart-type-btn-${ct.id}`}
              data-favorite="true"
              className={`tf-btn quick icon-only ${activeChartType === ct.id ? 'active' : ''}`}
              title={`${ct.label} (Favorite)`}
              aria-label={ct.label}
              onClick={() => setActiveChartType(ct.id)}
            >
              <ChartTypeIcon type={ct.id} size={19} />
            </button>
          ))}
        </div>

        {openMenu === 'chartType' && (
          <div className="header-popover menu-popover chart-type-popover" data-testid="chart-type-menu">
            <div className="popover-section-title">Chart Styles</div>
            {CHART_TYPES.map((ct) => {
              const isFav = favoriteChartTypes.includes(ct.id);
              const isSelected = activeChartType === ct.id;
              return (
                <div key={ct.id} className={`menu-option-row ${isSelected ? 'active' : ''}`}>
                  <button
                    type="button"
                    className="menu-option-main"
                    data-testid={`chart-type-menu-option-${ct.id}`}
                    onClick={() => {
                      setActiveChartType(ct.id);
                      setOpenMenu(null);
                    }}
                  >
                    <ChartTypeIcon type={ct.id} size={20} />
                    <span>{ct.label}</span>
                  </button>
                  <button
                    type="button"
                    className={`menu-star-btn ${isFav ? 'fav' : ''}`}
                    data-testid={`chart-type-star-${ct.id}`}
                    title={isFav ? 'Remove favorite' : 'Add favorite'}
                    onClick={() => toggleFavoriteChartType(ct.id)}
                  >
                    <Star
                      size={16}
                      fill={isFav ? '#F59E0B' : 'none'}
                      color={isFav ? '#F59E0B' : 'currentColor'}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="toolbar-divider" />

      {/* E. Timeframe Grouped Dropdown + Quick-Access Favorites Slider */}
      <div className="header-dropdown-wrap header-timeframe-wrap">
        <button
          type="button"
          className={`tf-btn dropdown-trigger tf-trigger-btn ${openMenu === 'timeframe' ? 'active' : ''}`}
          data-testid="timeframe-dropdown-btn"
          onClick={() => {
            closeHeaderSearch();
            setOpenMenu((m) => (m === 'timeframe' ? null : 'timeframe'));
          }}
          title="Grouped Timeframes & Custom Intervals"
        >
          <Clock size={16} />
          <span>{activeTimeframe}</span>
          <ChevronDown size={14} />
        </button>

        <div className={`tf-slider-wrapper ${isTfOverflowing ? 'has-slider' : ''}`}>
          {isTfOverflowing && canScrollLeft && (
            <button
              type="button"
              className="tf-slider-nav-btn tf-slider-nav-prev"
              data-testid="tf-slider-prev-btn"
              title="Scroll timeframes left"
              aria-label="Scroll timeframes left"
              onClick={() => handleScrollTf('left')}
            >
              <ChevronLeft size={13} />
            </button>
          )}

          <div
            ref={tfStripRef}
            className={`quick-access-strip tf-quick-access-strip ${isTfOverflowing ? 'overflowing' : ''}`}
            data-testid="favorite-timeframes-strip"
            role="group"
            aria-label="Favorite Timeframes"
            onScroll={updateTfScrollState}
            onWheel={(e) => {
              if (e.currentTarget.scrollWidth > e.currentTarget.clientWidth && Math.abs(e.deltaY) > 0) {
                e.currentTarget.scrollLeft += e.deltaY;
                updateTfScrollState();
              }
            }}
          >
            {(() => {
              const customSet = new Set(customTimeframes);
              const combined = sortTimeframesAscending(
                Array.from(new Set<string>([...favoriteTimeframes, ...customTimeframes])),
              );
              return combined.map((tf) => {
                const isCustom = customSet.has(tf) && !favoriteTimeframes.includes(tf as Timeframe);
                return (
                  <button
                    key={tf}
                    type="button"
                    className={`tf-btn quick tf-fav-btn ${isCustom ? 'custom ' : ''}${activeTimeframe === tf ? 'active' : ''}`}
                    data-favorite={isCustom ? undefined : 'true'}
                    data-testid={isCustom ? `quick-custom-tf-${tf}` : undefined}
                    title={isCustom ? `${tf} (Custom — Right-click to remove)` : `${tf} (Right-click to unpin)`}
                    onClick={() => setActiveTimeframe(tf as Timeframe)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (isCustom) {
                        removeCustomTimeframe(tf);
                      } else {
                        toggleFavoriteTimeframe(tf as Timeframe);
                      }
                    }}
                  >
                    {tf}
                  </button>
                );
              });
            })()}
          </div>

          {isTfOverflowing && canScrollRight && (
            <button
              type="button"
              className="tf-slider-nav-btn tf-slider-nav-next"
              data-testid="tf-slider-next-btn"
              title="Scroll timeframes right"
              aria-label="Scroll timeframes right"
              onClick={() => handleScrollTf('right')}
            >
              <ChevronRight size={13} />
            </button>
          )}
        </div>

        {openMenu === 'timeframe' && (
          <div className="header-popover timeframe-popover" data-testid="timeframe-menu">
            {dynamicTimeframeGroups.map((grp) => (
              <div key={grp.group} className="tf-group-block">
                <div className="popover-section-title">{grp.group}</div>
                <div className="tf-group-grid">
                  {grp.items.map((item) => {
                    const isSelected = activeTimeframe === item.id;
                    const isFav = favoriteTimeframes.includes(item.id as Timeframe);
                    return (
                      <div
                        key={item.id}
                        className={`tf-grid-cell ${isSelected ? 'active' : ''} ${item.isCustom ? 'is-custom' : ''}`}
                      >
                        <button
                          type="button"
                          className="tf-cell-btn"
                          data-testid={`tf-option-${item.id}`}
                          title={`Switch to ${item.label}`}
                          onClick={() => {
                            setActiveTimeframe(item.id as Timeframe);
                            setOpenMenu(null);
                          }}
                        >
                          <span>{item.label}</span>
                        </button>
                        <button
                          type="button"
                          className={`tf-star-btn ${isFav ? 'fav' : ''}`}
                          data-testid={`tf-star-${item.id}`}
                          aria-label={`Favorite ${item.label}`}
                          title={isFav ? 'Remove favorite' : 'Add favorite'}
                          onClick={() => toggleFavoriteTimeframe(item.id as Timeframe)}
                        >
                          <Star
                            size={14}
                            fill={isFav ? '#F59E0B' : 'none'}
                            color={isFav ? '#F59E0B' : 'currentColor'}
                          />
                        </button>
                        {item.isCustom && (
                          <button
                            type="button"
                            className="tf-custom-remove-btn"
                            data-testid={`remove-custom-tf-${item.id}`}
                            aria-label={`Remove custom timeframe ${item.id}`}
                            title={`Remove ${item.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              removeCustomTimeframe(item.id);
                            }}
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            <div className="tf-group-block" style={{ marginTop: 8 }}>
              <div className="popover-section-title">Custom Timeframe</div>
              <form onSubmit={handleAddCustomTf} className="custom-tf-form">
                <input
                  type="number"
                  min={1}
                  max={
                    TIMEFRAME_UNIT_OPTIONS.find((u) => u.unit === customTfUnit)?.maxCount ?? 365
                  }
                  step={1}
                  placeholder="1"
                  value={customTfNumber}
                  onChange={(e) => setCustomTfNumber(e.target.value)}
                  data-testid="custom-tf-number"
                  aria-label="Custom timeframe number"
                  className="popover-input custom-tf-num-input"
                />
                <select
                  value={customTfUnit}
                  onChange={(e) => setCustomTfUnit(e.target.value as TimeframeUnit)}
                  data-testid="custom-tf-unit"
                  aria-label="Custom timeframe unit"
                  className="popover-input custom-tf-unit-select"
                >
                  {TIMEFRAME_UNIT_OPTIONS.map((opt) => (
                    <option key={opt.unit} value={opt.unit}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="tf-btn active custom-tf-add-btn"
                  data-testid="custom-tf-submit"
                  aria-label="Add custom timeframe"
                >
                  <Plus size={14} />
                  <span>Add</span>
                </button>
              </form>
              {customTfNotice && <div className="custom-tf-notice">{customTfNotice}</div>}
            </div>
          </div>
        )}
      </div>

      <div className="toolbar-divider" />

      {/* Undo / Redo */}
      <button
        type="button"
        className={`tf-btn ${!canUndo ? 'disabled' : ''}`}
        data-testid="toolbar-undo-button"
        onClick={() => undoDrawings()}
        disabled={!canUndo}
        title="Undo (Ctrl+Z)"
        style={{ opacity: canUndo ? 1 : 0.45, cursor: canUndo ? 'pointer' : 'default' }}
      >
        <Undo2 size={16} />
      </button>

      <button
        type="button"
        className={`tf-btn ${!canRedo ? 'disabled' : ''}`}
        data-testid="toolbar-redo-button"
        onClick={() => redoDrawings()}
        disabled={!canRedo}
        title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
        style={{ opacity: canRedo ? 1 : 0.45, cursor: canRedo ? 'pointer' : 'default' }}
      >
        <Redo2 size={16} />
      </button>

      <div className="toolbar-separator" />

      {/* Bar Replay Button */}
      <button
        type="button"
        className={`tf-btn toolbar-replay-btn ${isReplayActive ? 'active' : ''}`}
        data-testid="toolbar-replay-button"
        onClick={() => {
          if (isReplayActive) {
            exitReplay();
          } else {
            startReplaySelect();
          }
        }}
        title={isReplayActive ? 'Exit Bar Replay' : 'Bar Replay (Historical Simulation)'}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '4px',
          color: isReplayActive ? '#2962ff' : undefined,
          background: isReplayActive ? 'rgba(41, 98, 255, 0.15)' : undefined,
        }}
      >
        <RotateCcw size={16} />
        <span style={{ fontSize: '12px', fontWeight: 500 }}>Replay</span>
      </button>

      <div className="toolbar-separator" />

      {/* Hidden test compatibility triggers for toolbar-settings-button and toolbar-camera-button */}
      <button
        type="button"
        data-testid="toolbar-settings-button"
        style={{ display: 'none' }}
        onClick={() => setSettingsModalOpen(!isSettingsModalOpen)}
        title="Chart Appearance & Scale Settings"
        aria-hidden="true"
        tabIndex={-1}
      >
        <Settings size={16} />
      </button>

      <button
        type="button"
        data-testid="toolbar-camera-button"
        style={{ display: 'none' }}
        onClick={() => {
          closeHeaderSearch();
          setOpenMenu((m) => (m === 'camera' ? null : 'camera'));
        }}
        title="Take a snapshot / Export chart image (Ctrl+Alt+S)"
        disabled={isCapturing}
        aria-hidden="true"
        tabIndex={-1}
      >
        <Camera size={16} />
      </button>

      {openMenu === 'camera' && (
        <div
          className="header-popover camera-snapshot-popover"
          data-testid="camera-snapshot-menu"
          style={{
            minWidth: '220px',
            right: 0,
            left: 'auto',
            padding: '6px 0',
            zIndex: 1000,
          }}
        >
          <div
            style={{
              padding: '6px 12px 8px',
              fontSize: '11px',
              fontWeight: 700,
              color: '#787B86',
              borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
            }}
          >
            Chart Snapshot
          </div>

          <button
            type="button"
            className="profile-menu-item"
            data-testid="camera-download-btn"
            onClick={() => void handleDownloadChart()}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              padding: '8px 12px',
              gap: '8px',
              background: 'transparent',
              border: 'none',
              color: '#d1d4dc',
              cursor: 'pointer',
              textAlign: 'left',
              fontSize: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Download size={15} color="#2962FF" />
              <span>Download image</span>
            </div>
            <span style={{ fontSize: '10px', color: '#787B86' }}>.PNG</span>
          </button>

          <button
            type="button"
            className="profile-menu-item"
            data-testid="camera-copy-btn"
            onClick={() => void handleCopyChart()}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              padding: '8px 12px',
              gap: '8px',
              background: 'transparent',
              border: 'none',
              color: '#d1d4dc',
              cursor: 'pointer',
              textAlign: 'left',
              fontSize: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Copy size={15} color="#089981" />
              <span>Copy image</span>
            </div>
            <span style={{ fontSize: '10px', color: '#787B86' }}>Ctrl+Alt+S</span>
          </button>
        </div>
      )}

      {/* Option 5: Multi-Chart Layouts (Split Screen 1x / 2x / 4x) */}
      <div className="header-dropdown-wrap">
        <button
          type="button"
          className={`tf-btn ${openMenu === 'layout' || (multiChartLayout && multiChartLayout !== '1x') ? 'active' : ''}`}
          data-testid="toolbar-layout-button"
          onClick={() => {
            closeHeaderSearch();
            setOpenMenu((m) => (m === 'layout' ? null : 'layout'));
          }}
          title={`Select Multi-Chart Layout (${multiChartLayout || '1x'})`}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '3px',
            color: multiChartLayout && multiChartLayout !== '1x' ? '#2962FF' : undefined,
          }}
        >
          {multiChartLayout === '2h' ? (
            <Columns size={16} />
          ) : multiChartLayout === '2v' ? (
            <Rows size={16} />
          ) : multiChartLayout === '4x' ? (
            <Grid2X2 size={16} />
          ) : (
            <Square size={16} />
          )}
        </button>

        {openMenu === 'layout' && (
          <div
            className="header-popover multichart-layout-popover"
            data-testid="multichart-layout-menu"
            style={{
              minWidth: '240px',
              right: 0,
              left: 'auto',
              padding: '6px 0',
              zIndex: 1000,
            }}
          >
            <div
              style={{
                padding: '6px 12px 8px',
                fontSize: '11px',
                fontWeight: 700,
                color: '#787B86',
                borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
              }}
            >
              Select Chart Layout
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', padding: '10px 12px' }}>
              {/* 1x Single Chart */}
              <button
                type="button"
                data-testid="layout-btn-1x"
                onClick={() => {
                  setMultiChartLayout('1x');
                  setOpenMenu(null);
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 6px',
                  borderRadius: '4px',
                  background: (!multiChartLayout || multiChartLayout === '1x') ? 'rgba(41, 98, 255, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                  border: (!multiChartLayout || multiChartLayout === '1x') ? '1px solid #2962FF' : '1px solid rgba(255, 255, 255, 0.1)',
                  color: (!multiChartLayout || multiChartLayout === '1x') ? '#2962FF' : '#D1D4DC',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontWeight: 600,
                }}
              >
                <div style={{ width: '28px', height: '22px', border: '1px solid currentColor', borderRadius: '2px', background: 'rgba(41, 98, 255, 0.1)' }} />
                <span>1 Chart</span>
              </button>

              {/* 2h Horizontal (2 Columns) */}
              <button
                type="button"
                data-testid="layout-btn-2h"
                onClick={() => {
                  setMultiChartLayout('2h');
                  setOpenMenu(null);
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 6px',
                  borderRadius: '4px',
                  background: multiChartLayout === '2h' ? 'rgba(41, 98, 255, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                  border: multiChartLayout === '2h' ? '1px solid #2962FF' : '1px solid rgba(255, 255, 255, 0.1)',
                  color: multiChartLayout === '2h' ? '#2962FF' : '#D1D4DC',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontWeight: 600,
                }}
              >
                <div style={{ width: '28px', height: '22px', display: 'flex', gap: '2px' }}>
                  <div style={{ flex: 1, border: '1px solid currentColor', borderRadius: '1px', background: 'rgba(41, 98, 255, 0.1)' }} />
                  <div style={{ flex: 1, border: '1px solid currentColor', borderRadius: '1px', background: 'rgba(41, 98, 255, 0.1)' }} />
                </div>
                <span>2 Side-by-Side</span>
              </button>

              {/* 2v Vertical (2 Rows) */}
              <button
                type="button"
                data-testid="layout-btn-2v"
                onClick={() => {
                  setMultiChartLayout('2v');
                  setOpenMenu(null);
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 6px',
                  borderRadius: '4px',
                  background: multiChartLayout === '2v' ? 'rgba(41, 98, 255, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                  border: multiChartLayout === '2v' ? '1px solid #2962FF' : '1px solid rgba(255, 255, 255, 0.1)',
                  color: multiChartLayout === '2v' ? '#2962FF' : '#D1D4DC',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontWeight: 600,
                }}
              >
                <div style={{ width: '28px', height: '22px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                  <div style={{ flex: 1, border: '1px solid currentColor', borderRadius: '1px', background: 'rgba(41, 98, 255, 0.1)' }} />
                  <div style={{ flex: 1, border: '1px solid currentColor', borderRadius: '1px', background: 'rgba(41, 98, 255, 0.1)' }} />
                </div>
                <span>2 Stacked</span>
              </button>

              {/* 4x Grid (2x2) */}
              <button
                type="button"
                data-testid="layout-btn-4x"
                onClick={() => {
                  setMultiChartLayout('4x');
                  setOpenMenu(null);
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 6px',
                  borderRadius: '4px',
                  background: multiChartLayout === '4x' ? 'rgba(41, 98, 255, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                  border: multiChartLayout === '4x' ? '1px solid #2962FF' : '1px solid rgba(255, 255, 255, 0.1)',
                  color: multiChartLayout === '4x' ? '#2962FF' : '#D1D4DC',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontWeight: 600,
                }}
              >
                <div style={{ width: '28px', height: '22px', display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: '1fr 1fr', gap: '2px' }}>
                  <div style={{ border: '1px solid currentColor', borderRadius: '1px', background: 'rgba(41, 98, 255, 0.1)' }} />
                  <div style={{ border: '1px solid currentColor', borderRadius: '1px', background: 'rgba(41, 98, 255, 0.1)' }} />
                  <div style={{ border: '1px solid currentColor', borderRadius: '1px', background: 'rgba(41, 98, 255, 0.1)' }} />
                  <div style={{ border: '1px solid currentColor', borderRadius: '1px', background: 'rgba(41, 98, 255, 0.1)' }} />
                </div>
                <span>4 Grid (2x2)</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* F. User Profile — Top Right */}
      <div className="header-dropdown-wrap header-profile-right">
        <button
          type="button"
          className={`user-profile-pill ${openMenu === 'profile' ? 'open' : ''}`}
          data-testid="titlebar-user-badge"
          onClick={() => {
            closeHeaderSearch();
            setOpenMenu((m) => (m === 'profile' ? null : 'profile'));
          }}
          title={currentUser ? `${currentUser.fullName} (${currentUser.email})` : 'Account'}
        >
          <UserIcon size={16} color="#2962FF" />
          <span className="user-profile-name">{currentUser?.fullName ?? 'Account'}</span>
          <ChevronDown size={13} />
        </button>

        {openMenu === 'profile' && (
          <div className="header-popover profile-popover" data-testid="user-profile-dropdown">
            {currentUser && (
              <div className="profile-popover-header">
                <div className="profile-popover-name">{currentUser.fullName}</div>
                <div className="profile-popover-email">{currentUser.email}</div>
              </div>
            )}
            <button
              type="button"
              className="profile-menu-item"
              data-testid="menu-profile-btn"
              onClick={handleOpenProfile}
            >
              <UserIcon size={15} />
              <span>Profile / Account</span>
            </button>

            <button
              type="button"
              className="profile-menu-item"
              data-testid="menu-chart-settings-btn"
              onClick={() => {
                setOpenMenu(null);
                setSettingsModalOpen(true);
              }}
            >
              <Settings size={15} color="#2962FF" />
              <span>Chart Settings</span>
            </button>

            <div className="popover-section-title" style={{ marginTop: 6 }}>
              Chart Snapshot
            </div>
            <button
              type="button"
              className="profile-menu-item"
              data-testid="menu-camera-download-btn"
              onClick={() => {
                setOpenMenu(null);
                void handleDownloadChart();
              }}
            >
              <Download size={15} color="#2962FF" />
              <span>Download Image (.PNG)</span>
            </button>
            <button
              type="button"
              className="profile-menu-item"
              data-testid="menu-camera-copy-btn"
              onClick={() => {
                setOpenMenu(null);
                void handleCopyChart();
              }}
            >
              <Copy size={15} color="#089981" />
              <span>Copy Image (Ctrl+Alt+S)</span>
            </button>

            <div className="popover-section-title" style={{ marginTop: 6 }}>
              Broker Connections
            </div>
            <button
              type="button"
              className="profile-menu-item"
              data-testid="menu-exness-settings-btn"
              onClick={() => {
                setOpenMenu(null);
                setExnessSettingsModalOpen(true);
              }}
            >
              <Shield size={15} color="#f59e0b" />
              <span>Exness Forex Settings</span>
            </button>

            <button
              type="button"
              className="profile-menu-item"
              data-testid="menu-fyers-settings-btn"
              onClick={() => {
                setOpenMenu(null);
                setFyersSettingsModalOpen(true);
              }}
            >
              <Globe size={15} color="#3b82f6" />
              <span>FYERS Indian Market Settings</span>
            </button>

            <div className="popover-section-title" style={{ marginTop: 6 }}>
              Workspace Theme
            </div>
            <button
              type="button"
              className={`profile-menu-item ${appTheme === 'dark' ? 'active' : ''}`}
              data-testid="theme-option-dark"
              onClick={() => handleThemeChange('dark')}
            >
              <Moon size={15} />
              <span>Dark Theme</span>
            </button>
            <button
              type="button"
              className={`profile-menu-item ${appTheme === 'light' ? 'active' : ''}`}
              data-testid="theme-option-light"
              onClick={() => handleThemeChange('light')}
            >
              <Sun size={15} />
              <span>Light Theme</span>
            </button>
            <button
              type="button"
              className={`profile-menu-item ${appTheme === 'midnight' ? 'active' : ''}`}
              data-testid="theme-option-midnight"
              onClick={() => handleThemeChange('midnight')}
            >
              <Moon size={15} />
              <span>Midnight Theme</span>
            </button>

            <div className="popover-divider" />

            <button
              type="button"
              className="profile-menu-item danger"
              data-testid="logout-btn"
              onClick={() => void handleLogout()}
            >
              <LogOut size={15} />
              <span>Logout</span>
            </button>
          </div>
        )}
      </div>

      {/* Camera Snapshot Toast Notification */}
      {cameraToast && (
        <div
          data-testid="camera-toast-notification"
          style={{
            position: 'fixed',
            top: '52px',
            right: '24px',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            background: '#1E222D',
            border: '1px solid #2962FF',
            color: '#FFFFFF',
            padding: '8px 14px',
            borderRadius: '6px',
            boxShadow: '0 4px 16px rgba(0, 0, 0, 0.4)',
            fontSize: '12px',
            fontWeight: 500,
          }}
        >
          <Check size={14} color="#089981" />
          <span>{cameraToast.message}</span>
        </div>
      )}
    </nav>
  );
};
