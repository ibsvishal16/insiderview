import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, BarChart2, Check, Code2, Layers, Search, Settings, Star, TrendingUp, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { IndicatorTypeId } from '../../types/market';

export type IndicatorCategoryPill = 'favorites' | 'indicators' | 'profiles' | 'delta_profiles' | 'vwap';

interface ScriptItem {
  id: string;
  name: string;
  category: 'indicators' | 'profiles' | 'delta_profiles' | 'vwap';
  alsoInIndicators?: boolean;
  alsoInDeltaProfiles?: boolean;
  indicatorTypeId?: IndicatorTypeId;
  isAction?:
    | 'frvp'
    | 'vrvp'
    | 'svp'
    | 'pvp'
    | 'avp'
    | 'adp'
    | 'frdp'
    | 'vdp'
    | 'tpo'
    | 'volume_bubbles'
    | 'avwap'
    | 'cluster_search_markers'
    | 'dynamic_levels'
    | 'iceberg_absorption_markers'
    | 'sweep_divergence_markers'
    | 'key_structural_levels'
    | 'smart_money_concepts'
    | 'compare_symbol_overlay'
    | 'mansfield_rs';
  description?: string;
}

const ALL_SCRIPTS: ScriptItem[] = [
  // DELTA PROFILES (Dedicated Delta Profile & Orderflow Delta Panel)
  {
    id: 'delta_profile',
    name: 'Delta Profile (Z-Score, Imbalance & Absorption)',
    category: 'delta_profiles',
    alsoInIndicators: true,
    isAction: 'vdp',
    description:
      'Quantitative Delta Profile with Z-Score/MAD climax detection, 300% diagonal & stacked imbalances, passive absorption, Δ-VA 70%, entropy & centroids',
  },
  {
    id: 'fixed_range_dp',
    name: 'Fixed Range Delta Profile (Institutional)',
    category: 'delta_profiles',
    alsoInIndicators: true,
    isAction: 'frdp',
    description:
      'Two-point Fixed Range Delta Profile with Δ-POC, Δ-VAH/VAL (70%), Z-Score climax anomalies, 300% stacked imbalances, passive absorption, VW-Δ centroids & auction regime',
  },
  {
    id: 'anchored_delta_profile',
    name: 'Anchored Delta Profile (Institutional)',
    category: 'delta_profiles',
    alsoInIndicators: true,
    isAction: 'adp',
    description:
      'Single-point Anchored Delta Profile forward in time with Δ-POC, Δ-VAH/VAL (70%), Z-Score climax anomalies, 300% stacked imbalances, passive absorption, VW-Δ centroids & auction regime',
  },
  // VOLUME PROFILES (Volume & Market Profiles)
  {
    id: 'market_profile_tpo',
    name: 'Market Profile (TPO Profile)',
    category: 'profiles',
    isAction: 'tpo',
    description: 'ATAS-grade 30-min TPO letters (A-Z), Value Area 70%, Initial Balance & POC',
  },
  {
    id: 'visible_range_vp',
    name: 'Visible range volume profile',
    category: 'profiles',
    isAction: 'vrvp',
    description: 'Volume profile calculated across the visible viewport candles',
  },
  {
    id: 'fixed_range_vp',
    name: 'Fixed range volume profile',
    category: 'profiles',
    isAction: 'frvp',
    description: 'Unified two-point range profile with 1-click Volume & Delta mode switching',
  },
  {
    id: 'anchored_volume_profile',
    name: 'Anchored volume profile',
    category: 'profiles',
    isAction: 'avp',
    description: 'Unified single-point anchored profile forward in time with Volume & Delta modes',
  },
  {
    id: 'session_volume_profile',
    name: 'Session volume profile',
    category: 'profiles',
    isAction: 'svp',
    description: 'Automatic daily session volume profile with Value Area & POC',
  },
  {
    id: 'periodic_volume_profile',
    name: 'Periodic volume profile',
    category: 'profiles',
    isAction: 'pvp',
    description: 'Periodic multi-session volume profile across trading days',
  },

  // INDICATORS (Genuinely Developed Technical Indicators)
  {
    id: 'sma',
    name: 'Simple Moving Average (SMA)',
    category: 'indicators',
    indicatorTypeId: 'sma',
    description: 'Arithmetic moving average calculating average price over a period',
  },
  {
    id: 'ema',
    name: 'Exponential Moving Average (EMA)',
    category: 'indicators',
    indicatorTypeId: 'ema',
    description: 'Weighted moving average giving higher priority to recent price data',
  },
  {
    id: 'bb',
    name: 'Bollinger Bands (BB)',
    category: 'indicators',
    indicatorTypeId: 'bb',
    description: 'Volatility bands placed above and below a moving average',
  },
  {
    id: 'vwap',
    name: 'Session VWAP (UTC / Exchange / IST)',
    category: 'vwap',
    alsoInIndicators: true,
    indicatorTypeId: 'vwap',
    description: 'Volume-Weighted Average Price resetting at UTC, Exchange, or NSE 09:15 IST session open',
  },
  {
    id: 'anchored_vwap',
    name: 'Anchored VWAP (±1σ/2σ/3σ Bands)',
    category: 'vwap',
    alsoInIndicators: true,
    isAction: 'avwap',
    description: 'Click any candle to anchor cumulative VWAP with dynamic standard-deviation bands forward',
  },
  {
    id: 'rsi',
    name: 'Relative Strength Index (RSI)',
    category: 'indicators',
    indicatorTypeId: 'rsi',
    description: 'Momentum oscillator measuring the speed and change of price moves',
  },
  {
    id: 'wma',
    name: 'Weighted Moving Average (WMA)',
    category: 'indicators',
    indicatorTypeId: 'wma',
    description: 'Linearly weighted moving average giving higher weight to recent prices',
  },
  {
    id: 'hma',
    name: 'Hull Moving Average (HMA)',
    category: 'indicators',
    indicatorTypeId: 'hma',
    description: 'Ultra-low lag responsive moving average combining WMA period reductions',
  },
  {
    id: 'macd',
    name: 'MACD (Moving Average Convergence Divergence)',
    category: 'indicators',
    indicatorTypeId: 'macd',
    description: 'Trend-following momentum oscillator with MACD line, signal line, and histogram',
  },
  {
    id: 'atr',
    name: 'Average True Range (ATR)',
    category: 'indicators',
    indicatorTypeId: 'atr',
    description: 'Market volatility indicator measuring price range fluctuations with Wilder smoothing',
  },
  {
    id: 'supertrend',
    name: 'Supertrend',
    category: 'indicators',
    indicatorTypeId: 'supertrend',
    description: 'Dynamic volatility trailing stop indicator based on ATR and median price',
  },
  {
    id: 'stoch',
    name: 'Stochastic Oscillator',
    category: 'indicators',
    indicatorTypeId: 'stoch',
    description: 'Momentum oscillator comparing closing price to high-low range over lookback',
  },
  {
    id: 'adx',
    name: 'Average Directional Index (ADX)',
    category: 'indicators',
    indicatorTypeId: 'adx',
    description: 'Quantifies trend strength and directional movement using +DI and -DI lines',
  },
  {
    id: 'ichimoku',
    name: 'Ichimoku Cloud (Kinko Hyo)',
    category: 'indicators',
    indicatorTypeId: 'ichimoku',
    description: 'Comprehensive indicator defining support/resistance, momentum, and trend',
  },
  {
    id: 'obv',
    name: 'On-Balance Volume (OBV)',
    category: 'indicators',
    indicatorTypeId: 'obv',
    description: 'Cumulative volume indicator relating volume flow to price changes',
  },
  {
    id: 'pivot',
    name: 'Floor Pivot Points',
    category: 'indicators',
    indicatorTypeId: 'pivot',
    description: 'Floor pivot levels (P, R1, S1, R2, S2) derived from daily price action',
  },
  {
    id: 'volume',
    name: 'Volume Histogram',
    category: 'indicators',
    indicatorTypeId: 'volume',
    description: 'Trading volume bars rendered beneath candles with 20-period MA',
  },
  {
    id: 'cvd',
    name: 'Cumulative Volume Delta (CVD with Auto-Divergence)',
    category: 'indicators',
    alsoInDeltaProfiles: true,
    indicatorTypeId: 'cvd',
    description: 'Cumulative aggressor delta tracking divergence against price highs/lows',
  },
  {
    id: 'bar_delta',
    name: 'Per-Bar Delta Oscillator (Max/Min Delta Wicks)',
    category: 'indicators',
    alsoInDeltaProfiles: true,
    indicatorTypeId: 'bar_delta',
    description: 'ATAS-style per-bar Delta candles anchored at 0 with intra-bar Max/Min Delta exhaustion wicks',
  },
  {
    id: 'bar_statistics',
    name: 'Bar Statistics Matrix (ATAS Orderflow Grid)',
    category: 'indicators',
    indicatorTypeId: 'bar_statistics',
    description: 'Per-bar table beneath the chart showing Delta, Delta %, Max/Min Delta & Cumulative Delta',
  },
  {
    id: 'volume_bubbles',
    name: 'Volume Bubbles (Trade Delta Circles)',
    category: 'indicators',
    isAction: 'volume_bubbles',
    description: 'Colored green/red circular volume & delta print bubbles directly on candles',
  },
  {
    id: 'atas_cluster_search',
    name: 'ATAS Cluster Search (Chart Markers)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'cluster_search_markers',
    description: 'Highlights institutional high-volume, delta, or imbalance clusters directly on any chart (Circle/Square/Diamond/Box)',
  },
  {
    id: 'atas_dynamic_levels',
    name: 'Dynamic Levels (Developing POC / VAH / VAL)',
    category: 'profiles',
    alsoInIndicators: true,
    isAction: 'dynamic_levels',
    description: 'ATAS-style bar-by-bar Developing POC, VAH, and VAL channel resetting cleanly each session',
  },
  {
    id: 'atas_iceberg_absorption',
    name: 'Passive Absorption Markers (Chart)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'iceberg_absorption_markers',
    description: 'Plots passive institutional limit absorption (ABS) zones directly on the price chart',
  },
  {
    id: 'atas_sweep_divergence',
    name: 'Delta Divergence Markers (On-Chart)',
    category: 'indicators',
    alsoInIndicators: true,
    alsoInDeltaProfiles: true,
    isAction: 'sweep_divergence_markers',
    description: 'Plots Swing Delta Divergences (DIV ↑ / DIV ↓) directly on the price chart for intraday & swing reversals',
  },
  {
    id: 'key_structural_levels',
    name: 'Key Structural Levels (PDH/PDL, PWH/PWL, CPR, Camarilla & ORB)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'key_structural_levels',
    description: 'Auto-plots Previous Day/Week/Month H/L/C, Narrow & Virgin CPR, Camarilla H3/H4/L3/L4, and Opening Range Breakout (ORB)',
  },
  {
    id: 'smart_money_concepts',
    name: 'Smart Money Concepts (BOS, CHoCH, FVG, Order Blocks, EQH/EQL)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'smart_money_concepts',
    description: 'Auto Market Structure (BOS/CHoCH), unmitigated Fair Value Gaps (FVG), Institutional Order Blocks, and Equal Highs/Lows liquidity pools',
  },
  {
    id: 'compare_symbol_overlay',
    name: 'Compare Symbol Overlay (Benchmark Curve)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'compare_symbol_overlay',
    description: 'Overlays a benchmark symbol (NIFTY, BTCUSDT, EURUSD, Gold) on the price chart in Rebased or % Change mode',
  },
  {
    id: 'mansfield_rs',
    name: 'Mansfield Relative Strength (RS Line vs Benchmark)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'mansfield_rs',
    description: 'Stan Weinstein institutional RS oscillator vs benchmark: above 0 = market leader outperforming, below 0 = laggard',
  },
];

const CATEGORY_TABS: Array<{
  id: IndicatorCategoryPill;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string; fill?: string; stroke?: string }>;
}> = [
  { id: 'favorites', label: 'Favorites', icon: Star },
  { id: 'indicators', label: 'Indicators', icon: BarChart2 },
  { id: 'profiles', label: 'Volume Profile', icon: Layers },
  { id: 'delta_profiles', label: 'Delta Profile', icon: Activity },
  { id: 'vwap', label: 'VWAP', icon: TrendingUp },
];

export const IndicatorsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isIndicatorsModalOpen);
  const setIndicatorsModalOpen = useAppStore((s) => s.setIndicatorsModalOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const isMidnight = appTheme === 'midnight';

  const indicators = useAppStore((s) => s.indicators);
  const addIndicator = useAppStore((s) => s.addIndicator);
  const toggleVolumeProfile = useAppStore((s) => s.toggleVolumeProfile);
  const volumeProfileSettings = useAppStore((s) => s.volumeProfileSettings);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const vdpSettings = useAppStore((s) => s.vdpSettings);
  const toggleSVP = useAppStore((s) => s.toggleSVP);
  const togglePVP = useAppStore((s) => s.togglePVP);
  const toggleVDP = useAppStore((s) => s.toggleVDP);
  const isMarketProfileActive = useAppStore((s) => s.isMarketProfileActive);
  const toggleMarketProfile = useAppStore((s) => s.toggleMarketProfile);
  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);
  const openMarketProfileSettingsModal = useAppStore((s) => s.openMarketProfileSettingsModal);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const openDeltaProfileSettingsModal = useAppStore((s) => s.openDeltaProfileSettingsModal);
  const openIndicatorSettingsModal = useAppStore((s) => s.openIndicatorSettingsModal);
  const setPythonStudioOpen = useAppStore((s) => s.setPythonStudioOpen);

  const favoriteIndicators = useAppStore((s) => s.favoriteIndicators);
  const toggleFavoriteIndicator = useAppStore((s) => s.toggleFavoriteIndicator);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const orderflowMarkersSettings = useAppStore((s) => s.orderflowMarkersSettings);
  const updateOrderflowMarkersSettings = useAppStore((s) => s.updateOrderflowMarkersSettings);
  const compareOverlayConfig = useAppStore((s) => s.compareOverlayConfig);
  const mansfieldRsConfig = useAppStore((s) => s.mansfieldRsConfig);
  const updateCompareOverlayConfig = useAppStore((s) => s.updateCompareOverlayConfig);
  const updateMansfieldRsConfig = useAppStore((s) => s.updateMansfieldRsConfig);
  const setCompareModalOpen = useAppStore((s) => s.setCompareModalOpen);
  const toggleOrderflowMarkerLayer = useAppStore((s) => s.toggleOrderflowMarkerLayer);
  const setOrderflowMarkersSettingsModalOpen = useAppStore(
    (s) => s.setOrderflowMarkersSettingsModalOpen,
  );
  const keyLevelsSettings = useAppStore((s) => s.keyLevelsSettings);
  const toggleKeyLevelsEnabled = useAppStore((s) => s.toggleKeyLevelsEnabled);
  const updateKeyLevelsSettings = useAppStore((s) => s.updateKeyLevelsSettings);
  const smcSettings = useAppStore((s) => s.smcSettings);
  const toggleSmcEnabled = useAppStore((s) => s.toggleSmcEnabled);
  const updateSmcSettings = useAppStore((s) => s.updateSmcSettings);
  const setStructuralSmcSettingsModalOpen = useAppStore(
    (s) => s.setStructuralSmcSettingsModalOpen,
  );
  const drawings = useAppStore((s) => s.drawings);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<IndicatorCategoryPill>('profiles');
  const [hoveredId, setHoveredId] = useState<string | null>('visible_range_vp');
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const themeColors = {
    cardBg: isMidnight ? '#0B101D' : isDark ? '#1E222D' : '#FFFFFF',
    sidebarBg: isMidnight ? '#080C15' : isDark ? '#141824' : '#F4F6FA',
    border: isMidnight ? '#1E293B' : isDark ? '#2A2E39' : '#E0E3EB',
    text: isDark ? '#E0E3EB' : '#131722',
    subText: isDark ? '#848E9C' : '#787B86',
    inputBg: isMidnight ? '#060A12' : isDark ? '#131722' : '#FFFFFF',
    inputBorder: isMidnight ? '#1E293B' : isDark ? '#2A2E39' : '#D1D4DC',
    inputText: isDark ? '#E0E3EB' : '#131722',
    tabActiveBg: '#2962FF',
    tabActiveText: '#FFFFFF',
    tabHoverBg: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.05)',
    rowHoverBg: isDark ? 'rgba(41, 98, 255, 0.14)' : '#EDF2FE',
    headerBg: isMidnight ? '#0E1525' : isDark ? '#181C27' : '#F8F9FD',
  };

  useEffect(() => {
    if (isOpen) {
      setPos(null);
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 50);
    } else {
      setSearchQuery('');
    }
  }, [isOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!useAppStore.getState().isIndicatorsModalOpen) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIndicatorsModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setIndicatorsModalOpen]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      const maxW = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const maxH = typeof window !== 'undefined' ? window.innerHeight : 800;
      const cardHeight = cardRef.current ? cardRef.current.offsetHeight : 540;
      const cardWidth = cardRef.current ? cardRef.current.offsetWidth : 660;
      const maxX = Math.max(10, maxW - cardWidth - 16);
      const maxY = Math.max(10, maxH - cardHeight - 16);
      setPos({
        x: Math.max(10, Math.min(maxX, dragRef.current.origX + dx)),
        y: Math.max(10, Math.min(maxY, dragRef.current.origY + dy)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return ALL_SCRIPTS.filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          (item.description && item.description.toLowerCase().includes(q)),
      );
    }
    if (activeCategory === 'favorites') {
      return ALL_SCRIPTS.filter((item) => favoriteIndicators.includes(item.id));
    }
    if (activeCategory === 'indicators') {
      return ALL_SCRIPTS.filter((item) => item.category === 'indicators' || item.alsoInIndicators);
    }
    if (activeCategory === 'delta_profiles') {
      return ALL_SCRIPTS.filter((item) => item.category === 'delta_profiles' || item.alsoInDeltaProfiles);
    }
    return ALL_SCRIPTS.filter((item) => item.category === activeCategory);
  }, [searchQuery, activeCategory, favoriteIndicators]);

  // Counts for tabs
  const counts = useMemo(() => {
    return {
      favorites: ALL_SCRIPTS.filter((i) => favoriteIndicators.includes(i.id)).length,
      indicators: ALL_SCRIPTS.filter((i) => i.category === 'indicators' || i.alsoInIndicators).length,
      profiles: ALL_SCRIPTS.filter((i) => i.category === 'profiles').length,
      delta_profiles: ALL_SCRIPTS.filter((i) => i.category === 'delta_profiles' || i.alsoInDeltaProfiles).length,
      vwap: ALL_SCRIPTS.filter((i) => i.category === 'vwap').length,
    };
  }, [favoriteIndicators]);

  if (!isOpen) return null;

  const handleItemClick = (item: ScriptItem) => {
    if (item.isAction === 'frvp') {
      setActiveDrawingTool('frvp');
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'avp') {
      setActiveDrawingTool('avp');
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'avwap') {
      setActiveDrawingTool('avwap');
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'adp') {
      setActiveDrawingTool('adp');
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'frdp') {
      setActiveDrawingTool('frdp');
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'vrvp') {
      toggleVolumeProfile();
      return;
    }
    if (item.isAction === 'svp') {
      toggleSVP();
      return;
    }
    if (item.isAction === 'pvp') {
      togglePVP();
      return;
    }
    if (item.isAction === 'vdp') {
      toggleVDP();
      return;
    }
    if (item.isAction === 'tpo') {
      toggleMarketProfile();
      return;
    }
    if (item.isAction === 'volume_bubbles') {
      updateChartSettings({ showLargeOrderBubbles: !chartSettings.showLargeOrderBubbles });
      return;
    }
    if (item.isAction === 'cluster_search_markers') {
      toggleOrderflowMarkerLayer('clusterSearch');
      return;
    }
    if (item.isAction === 'dynamic_levels') {
      toggleOrderflowMarkerLayer('dynamicLevels');
      return;
    }
    if (item.isAction === 'iceberg_absorption_markers') {
      updateOrderflowMarkersSettings({
        absorptionMarkersEnabled: !orderflowMarkersSettings.absorptionMarkersEnabled,
        icebergMarkersEnabled: false,
      });
      return;
    }
    if (item.isAction === 'sweep_divergence_markers') {
      updateOrderflowMarkersSettings({
        divergenceMarkersEnabled: !orderflowMarkersSettings.divergenceMarkersEnabled,
        sweepMarkersEnabled: false,
      });
      return;
    }
    if (item.isAction === 'key_structural_levels') {
      toggleKeyLevelsEnabled();
      return;
    }
    if (item.isAction === 'smart_money_concepts') {
      toggleSmcEnabled();
      return;
    }
    if (item.isAction === 'compare_symbol_overlay') {
      updateCompareOverlayConfig({ enabled: !compareOverlayConfig.enabled, hidden: false });
      return;
    }
    if (item.isAction === 'mansfield_rs') {
      updateMansfieldRsConfig({ enabled: !mansfieldRsConfig.enabled, hidden: false });
      return;
    }
    if (item.indicatorTypeId) {
      addIndicator(item.indicatorTypeId);
      return;
    }
  };

  const handleOpenSettings = (e: React.MouseEvent, item: ScriptItem) => {
    e.stopPropagation();
    if (item.isAction === 'tpo') {
      if (!isMarketProfileActive) {
        toggleMarketProfile();
      }
      openMarketProfileSettingsModal();
      return;
    }
    if (item.isAction === 'vrvp' || item.isAction === 'svp' || item.isAction === 'pvp') {
      if (item.isAction === 'vrvp' && !volumeProfileSettings.enabled) toggleVolumeProfile();
      if (item.isAction === 'svp' && !svpSettings.enabled) toggleSVP();
      if (item.isAction === 'pvp' && !pvpSettings.enabled) togglePVP();
      openFRVPSettingsModal(item.isAction);
      return;
    }
    if (item.isAction === 'frvp' || item.isAction === 'avp') {
      const existing = drawings.find((d) => d.tool === item.isAction);
      if (existing) {
        useAppStore.getState().setSelectedDrawingId(existing.id);
      }
      openFRVPSettingsModal(item.isAction);
      return;
    }
    if (item.isAction === 'vdp') {
      if (!vdpSettings.enabled) toggleVDP();
      openDeltaProfileSettingsModal('vdp');
      return;
    }
    if (item.isAction === 'adp' || item.isAction === 'frdp') {
      const existing = drawings.find((d) => d.tool === item.isAction);
      openDeltaProfileSettingsModal(item.isAction, existing?.id ?? null);
      return;
    }
    if (item.isAction === 'avwap') {
      const existingAvwap = drawings.find((d) => d.tool === 'avwap');
      if (existingAvwap) {
        setSelectedDrawingId(existingAvwap.id);
      } else {
        setActiveDrawingTool('avwap');
      }
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'volume_bubbles') {
      if (!chartSettings.showLargeOrderBubbles) {
        updateChartSettings({ showLargeOrderBubbles: true });
      }
      setIndicatorsModalOpen(false);
      setSettingsModalOpen(true, 'big-trades');
      return;
    }
    if (item.isAction === 'cluster_search_markers') {
      if (!orderflowMarkersSettings.clusterSearchEnabled) {
        toggleOrderflowMarkerLayer('clusterSearch');
      }
      setIndicatorsModalOpen(false);
      setOrderflowMarkersSettingsModalOpen(true);
      return;
    }
    if (item.isAction === 'dynamic_levels') {
      if (!orderflowMarkersSettings.dynamicLevelsEnabled) {
        toggleOrderflowMarkerLayer('dynamicLevels');
      }
      setIndicatorsModalOpen(false);
      setOrderflowMarkersSettingsModalOpen(true);
      return;
    }
    if (item.isAction === 'iceberg_absorption_markers') {
      updateOrderflowMarkersSettings({
        absorptionMarkersEnabled: true,
        icebergMarkersEnabled: false,
      });
      setIndicatorsModalOpen(false);
      setOrderflowMarkersSettingsModalOpen(true);
      return;
    }
    if (item.isAction === 'sweep_divergence_markers') {
      updateOrderflowMarkersSettings({
        divergenceMarkersEnabled: true,
        sweepMarkersEnabled: false,
      });
      setIndicatorsModalOpen(false);
      setOrderflowMarkersSettingsModalOpen(true);
      return;
    }
    if (item.isAction === 'key_structural_levels') {
      if (!keyLevelsSettings.enabled) {
        updateKeyLevelsSettings({ enabled: true });
      }
      setIndicatorsModalOpen(false);
      setStructuralSmcSettingsModalOpen(true, 'levels');
      return;
    }
    if (item.isAction === 'smart_money_concepts') {
      if (!smcSettings.enabled) {
        updateSmcSettings({ enabled: true });
      }
      setIndicatorsModalOpen(false);
      setStructuralSmcSettingsModalOpen(true, 'smc');
      return;
    }
    if (item.isAction === 'compare_symbol_overlay') {
      if (!compareOverlayConfig.enabled) {
        updateCompareOverlayConfig({ enabled: true, hidden: false });
      }
      setIndicatorsModalOpen(false);
      setCompareModalOpen(true);
      return;
    }
    if (item.isAction === 'mansfield_rs') {
      if (!mansfieldRsConfig.enabled) {
        updateMansfieldRsConfig({ enabled: true, hidden: false });
      }
      setIndicatorsModalOpen(false);
      setCompareModalOpen(true);
      return;
    }
    if (item.indicatorTypeId) {
      const existing = indicators.find((ind) => ind.typeId === item.indicatorTypeId);
      if (existing) {
        openIndicatorSettingsModal(existing.id);
      } else {
        addIndicator(item.indicatorTypeId);
        const state = useAppStore.getState();
        const newlyAdded =
          state.indicators.find((ind) => ind.typeId === item.indicatorTypeId) ||
          state.indicators[state.indicators.length - 1];
        if (newlyAdded) {
          openIndicatorSettingsModal(newlyAdded.id);
        }
      }
    }
  };

  const isItemActiveOnChart = (item: ScriptItem): boolean => {
    if (item.isAction === 'vrvp') {
      return Boolean(volumeProfileSettings.enabled);
    }
    if (item.isAction === 'svp') {
      return Boolean(svpSettings.enabled);
    }
    if (item.isAction === 'pvp') {
      return Boolean(pvpSettings.enabled);
    }
    if (item.isAction === 'vdp') {
      return Boolean(vdpSettings.enabled);
    }
    if (item.isAction === 'tpo') {
      return Boolean(isMarketProfileActive);
    }
    if (item.isAction === 'volume_bubbles') {
      return Boolean(chartSettings.showLargeOrderBubbles);
    }
    if (item.isAction === 'cluster_search_markers') {
      return Boolean(orderflowMarkersSettings.clusterSearchEnabled);
    }
    if (item.isAction === 'dynamic_levels') {
      return Boolean(orderflowMarkersSettings.dynamicLevelsEnabled);
    }
    if (item.isAction === 'iceberg_absorption_markers') {
      return Boolean(orderflowMarkersSettings.absorptionMarkersEnabled);
    }
    if (item.isAction === 'sweep_divergence_markers') {
      return Boolean(orderflowMarkersSettings.divergenceMarkersEnabled);
    }
    if (item.isAction === 'key_structural_levels') {
      return Boolean(keyLevelsSettings.enabled);
    }
    if (item.isAction === 'smart_money_concepts') {
      return Boolean(smcSettings.enabled);
    }
    if (item.isAction === 'compare_symbol_overlay') {
      return Boolean(compareOverlayConfig.enabled);
    }
    if (item.isAction === 'mansfield_rs') {
      return Boolean(mansfieldRsConfig.enabled);
    }
    if (item.isAction === 'frvp') {
      return drawings.some((d) => d.tool === 'frvp');
    }
    if (item.isAction === 'frdp') {
      return drawings.some((d) => d.tool === 'frdp');
    }
    if (item.isAction === 'adp') {
      return drawings.some((d) => d.tool === 'adp');
    }
    if (item.isAction === 'avp') {
      return drawings.some((d) => d.tool === 'avp');
    }
    if (item.isAction === 'avwap') {
      return drawings.some((d) => d.tool === 'avwap');
    }
    if (item.indicatorTypeId) {
      return indicators.some((ind) => ind.typeId === item.indicatorTypeId && ind.enabled);
    }
    return false;
  };

  return (
    <div
      data-testid="indicators-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          setIndicatorsModalOpen(false);
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(0, 0, 0, 0.55)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        ref={cardRef}
        data-testid="indicators-modal"
        style={{
          position: pos ? 'fixed' : 'relative',
          left: pos ? `${pos.x}px` : undefined,
          top: pos ? `${pos.y}px` : undefined,
          margin: pos ? 0 : 'auto',
          background: themeColors.cardBg,
          border: `1px solid ${themeColors.border}`,
          borderRadius: 12,
          boxShadow: isDark
            ? '0 20px 48px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255, 255, 255, 0.05)'
            : '0 20px 48px rgba(0, 0, 0, 0.16)',
          width: 660,
          maxWidth: '94vw',
          height: 520,
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          color: themeColors.text,
          fontFamily: 'var(--font-ui)',
          overflow: 'hidden',
          userSelect: 'none',
        }}
      >
        {/* Header (Draggable) */}
        <div
          data-testid="indicators-modal-header"
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).closest('button') || (e.target as HTMLElement).closest('input')) return;
            e.preventDefault();
            const rect = cardRef.current?.getBoundingClientRect();
            if (!rect) return;
            dragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: pos ? pos.x : rect.left,
              origY: pos ? pos.y : rect.top,
            };
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 20px 12px',
            borderBottom: `1px solid ${themeColors.border}`,
            background: themeColors.headerBg,
            cursor: 'move',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              data-testid="indicators-modal-title"
              style={{ fontSize: 16, fontWeight: 600, letterSpacing: -0.2, color: themeColors.text }}
            >
              Indicators, metrics, and strategies
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              data-testid="indicators-modal-close-btn"
              title="Close (Esc)"
              onClick={() => setIndicatorsModalOpen(false)}
            style={{
              background: 'transparent',
              border: 'none',
              color: themeColors.subText,
              cursor: 'pointer',
              padding: 5,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 6,
              transition: 'background-color 0.15s, color 0.15s',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)';
              e.currentTarget.style.color = themeColors.text;
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent';
              e.currentTarget.style.color = themeColors.subText;
            }}
          >
            <X size={18} />
          </button>
          </div>
        </div>

        {/* Modal Body: Left Sidebar (Tabs) + Right Content Area */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
          }}
        >
          {/* Left Sidebar: Categories Navigation */}
          <div
            data-testid="indicators-pill-row"
            style={{
              width: 175,
              minWidth: 175,
              background: themeColors.sidebarBg,
              borderRight: `1px solid ${themeColors.border}`,
              padding: '12px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              overflowY: 'auto',
            }}
          >
            <div
              style={{
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: '0.6px',
                textTransform: 'uppercase',
                color: themeColors.subText,
                padding: '4px 8px 6px',
              }}
            >
              Categories
            </div>

            {CATEGORY_TABS.map((tab) => {
              const isActive = activeCategory === tab.id;
              const count = counts[tab.id];
              const Icon = tab.icon;

              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`indicators-pill-${tab.id}`}
                  onClick={() => {
                    setActiveCategory(tab.id);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: 6,
                    border: 'none',
                    background: isActive ? themeColors.tabActiveBg : 'transparent',
                    color: isActive ? themeColors.tabActiveText : themeColors.text,
                    cursor: 'pointer',
                    fontSize: 13,
                    fontWeight: 600,
                    transition: 'all 0.12s ease',
                    textAlign: 'left',
                  }}
                  onMouseEnter={(e) => {
                    if (!isActive) {
                      e.currentTarget.style.backgroundColor = themeColors.tabHoverBg;
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (!isActive) {
                      e.currentTarget.style.backgroundColor = 'transparent';
                    }
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Icon
                      size={15}
                      fill={tab.id === 'favorites' ? (isActive ? '#FFFFFF' : '#FFB703') : 'none'}
                      stroke={tab.id === 'favorites' ? (isActive ? '#FFFFFF' : '#FFB703') : 'currentColor'}
                    />
                    <span>{tab.label}</span>
                  </div>

                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      padding: '1px 6px',
                      borderRadius: 10,
                      background: isActive
                        ? 'rgba(0, 0, 0, 0.22)'
                        : isDark
                          ? 'rgba(255, 255, 255, 0.08)'
                          : 'rgba(0, 0, 0, 0.06)',
                      color: isActive ? '#FFFFFF' : themeColors.subText,
                    }}
                  >
                    {count}
                  </span>
                </button>
              );
            })}

            <div
              style={{
                height: 1,
                background: themeColors.border,
                margin: '8px 4px 6px',
                opacity: 0.7,
              }}
            />

            <button
              type="button"
              data-testid="open-python-studio-btn"
              onClick={() => {
                setIndicatorsModalOpen(false);
                setPythonStudioOpen(true, 'indicator');
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                width: '100%',
                padding: '8px 10px',
                borderRadius: 6,
                border: '1px solid rgba(56, 189, 248, 0.35)',
                background: 'rgba(56, 189, 248, 0.12)',
                color: '#38BDF8',
                cursor: 'pointer',
                fontSize: 12.5,
                fontWeight: 600,
                transition: 'all 0.12s ease',
                textAlign: 'left',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'rgba(56, 189, 248, 0.2)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'rgba(56, 189, 248, 0.12)';
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Code2 size={15} />
                <span>Python Studio</span>
              </div>
            </button>
          </div>

          {/* Right Main Content Area: Search Bar + Column Header + Scripts List */}
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              minWidth: 0,
              overflow: 'hidden',
              background: themeColors.cardBg,
            }}
          >
            {/* Search Bar */}
            <div style={{ padding: '12px 18px 8px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  background: themeColors.inputBg,
                  border: `1px solid ${themeColors.inputBorder}`,
                  borderRadius: 8,
                  padding: '8px 12px',
                  gap: 10,
                  transition: 'border-color 0.15s, box-shadow 0.15s',
                }}
                onFocus={(e) => {
                  e.currentTarget.style.borderColor = '#2962FF';
                  e.currentTarget.style.boxShadow = '0 0 0 2px rgba(41, 98, 255, 0.2)';
                }}
                onBlur={(e) => {
                  e.currentTarget.style.borderColor = themeColors.inputBorder;
                  e.currentTarget.style.boxShadow = 'none';
                }}
              >
                <Search size={15} color={themeColors.subText} />
                <input
                  ref={searchInputRef}
                  type="text"
                  data-testid="indicators-search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search indicators, profiles, VWAP..."
                  style={{
                    background: 'transparent',
                    border: 'none',
                    outline: 'none',
                    color: themeColors.inputText,
                    fontSize: 13,
                    width: '100%',
                  }}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: themeColors.subText,
                      cursor: 'pointer',
                      padding: 2,
                      display: 'flex',
                      alignItems: 'center',
                    }}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>

            {/* Column Header: SCRIPT NAME */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '6px 18px',
                fontSize: 11,
                fontWeight: 600,
                color: themeColors.subText,
                letterSpacing: '0.6px',
                textTransform: 'uppercase',
                borderBottom: `1px solid ${themeColors.border}`,
                background: isDark ? 'rgba(0, 0, 0, 0.12)' : 'rgba(0, 0, 0, 0.02)',
              }}
            >
              <span>SCRIPT NAME</span>
              <span>STATUS</span>
            </div>

            {/* Script Items List */}
            <div
              data-testid="indicators-modal-list"
              style={{
                padding: '6px 12px',
                overflowY: 'auto',
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              {filteredItems.length === 0 ? (
                activeCategory === 'favorites' && !searchQuery ? (
                  <div
                    data-testid="no-favorites-state"
                    style={{
                      padding: '48px 24px',
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        width: 48,
                        height: 48,
                        borderRadius: '50%',
                        background: isDark ? 'rgba(255, 183, 3, 0.12)' : 'rgba(255, 183, 3, 0.16)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        marginBottom: 4,
                      }}
                    >
                      <Star size={24} fill="#FFB703" stroke="#FFB703" />
                    </div>
                    <div style={{ fontSize: 15, fontWeight: 600, color: themeColors.text }}>
                      No Favorite Scripts Yet
                    </div>
                    <div style={{ fontSize: 12, color: themeColors.subText, maxWidth: 320, lineHeight: '18px' }}>
                      Click the star icon next to any technical indicator or volume profile to add it to your favorites for quick access.
                    </div>
                  </div>
                ) : (
                  <div style={{ padding: '36px 16px', textAlign: 'center', color: themeColors.subText, fontSize: 13 }}>
                    No scripts found matching &ldquo;{searchQuery}&rdquo;
                  </div>
                )
              ) : (
                filteredItems.map((item) => {
                  const isHovered = hoveredId === item.id;
                  const isApplied = isItemActiveOnChart(item);
                  const isFav = favoriteIndicators.includes(item.id);

                  return (
                    <div
                      key={item.id}
                      data-testid={`script-row-${item.id}`}
                      onClick={() => handleItemClick(item)}
                      onMouseEnter={() => setHoveredId(item.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '8px 10px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        backgroundColor: isHovered ? themeColors.rowHoverBg : 'transparent',
                        transition: 'background-color 0.12s ease',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
                        {/* Favorite Star Button - always clean, gold when active */}
                        <button
                          type="button"
                          data-testid={`script-fav-btn-${item.id}`}
                          aria-label={isFav ? 'Remove from favorites' : 'Add to favorites'}
                          title={isFav ? 'Remove from favorites' : 'Add to favorites'}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFavoriteIndicator(item.id);
                          }}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            padding: 4,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderRadius: 4,
                            color: isFav ? '#FFB703' : isHovered ? themeColors.text : themeColors.subText,
                            transition: 'transform 0.15s ease, color 0.15s ease',
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.transform = 'scale(1.2)';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.transform = 'scale(1)';
                          }}
                        >
                          <Star
                            size={16}
                            fill={isFav ? '#FFB703' : 'none'}
                            stroke={isFav ? '#FFB703' : 'currentColor'}
                            strokeWidth={isFav ? 1 : 1.7}
                          />
                        </button>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1, flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span
                              style={{
                                fontSize: 13,
                                color: themeColors.text,
                                fontWeight: 600,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {item.name}
                            </span>
                            {(activeCategory === 'favorites' || searchQuery) && (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 600,
                                  textTransform: 'uppercase',
                                  letterSpacing: '0.4px',
                                  padding: '1px 6px',
                                  borderRadius: 4,
                                  background:
                                    item.category === 'profiles'
                                      ? 'rgba(168, 85, 247, 0.15)'
                                      : 'rgba(41, 98, 255, 0.15)',
                                  color: item.category === 'profiles' ? '#C084FC' : '#60A5FA',
                                }}
                              >
                                {item.category === 'profiles' ? 'Volume Profile' : 'Indicator'}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Right Action: Applied Status badge + Settings button */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 64, justifyContent: 'flex-end' }}>
                        {isApplied && (
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 11,
                              color: '#089981',
                              background: 'rgba(8, 153, 129, 0.12)',
                              border: '1px solid rgba(8, 153, 129, 0.25)',
                              borderRadius: 4,
                              padding: '2px 8px',
                              fontWeight: 600,
                            }}
                          >
                            <Check size={12} strokeWidth={2.5} />
                            Applied
                          </span>
                        )}

                        <button
                          type="button"
                          data-testid={`script-settings-btn-${item.id}`}
                          title={`Settings for ${item.name}`}
                          aria-label={`Settings for ${item.name}`}
                          onClick={(e) => handleOpenSettings(e, item)}
                          style={{
                            background: isHovered
                              ? isDark
                                ? 'rgba(255, 255, 255, 0.08)'
                                : 'rgba(0, 0, 0, 0.06)'
                              : 'transparent',
                            border: 'none',
                            borderRadius: 4,
                            padding: '4px',
                            cursor: 'pointer',
                            color: isHovered ? themeColors.text : themeColors.subText,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            transition: 'all 0.12s ease',
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.color = '#2962FF';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.color = isHovered ? themeColors.text : themeColors.subText;
                          }}
                        >
                          <Settings size={15} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
