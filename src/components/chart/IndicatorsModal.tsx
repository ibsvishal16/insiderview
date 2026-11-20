import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart2, Check, Layers, Search, Star, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { IndicatorTypeId } from '../../types/market';

export type IndicatorCategoryPill = 'favorites' | 'indicators' | 'profiles';

interface ScriptItem {
  id: string;
  name: string;
  category: 'indicators' | 'profiles';
  indicatorTypeId?: IndicatorTypeId;
  isAction?: 'frvp' | 'vrvp' | 'svp' | 'pvp' | 'avp' | 'adp' | 'frdp';
  description?: string;
}

const ALL_SCRIPTS: ScriptItem[] = [
  // PROFILES (Genuinely Developed Volume & Delta Profiles)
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
    description: 'Custom two-point anchored volume profile drawn on chart',
  },
  {
    id: 'anchored_volume_profile',
    name: 'Anchored volume profile',
    category: 'profiles',
    isAction: 'avp',
    description: 'Single-point anchor calculating volume profile forward in time',
  },
  {
    id: 'anchored_delta_profile',
    name: 'Anchored delta profile',
    category: 'profiles',
    isAction: 'adp',
    description: 'Single-point anchor measuring delta (buyer vs seller aggressor volume)',
  },
  {
    id: 'fixed_range_delta_profile',
    name: 'Fixed range delta profile',
    category: 'profiles',
    isAction: 'frdp',
    description: 'Two-point anchor measuring cumulative delta across a chosen range',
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
    name: 'Session VWAP (UTC Day)',
    category: 'indicators',
    indicatorTypeId: 'vwap',
    description: 'Volume-Weighted Average Price resetting at each daily session open',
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
    indicatorTypeId: 'cvd',
    description: 'Cumulative aggressor delta tracking divergence against price highs/lows',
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
];

export const IndicatorsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isIndicatorsModalOpen);
  const setIndicatorsModalOpen = useAppStore((s) => s.setIndicatorsModalOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme === 'dark';

  const indicators = useAppStore((s) => s.indicators);
  const addIndicator = useAppStore((s) => s.addIndicator);
  const toggleVolumeProfile = useAppStore((s) => s.toggleVolumeProfile);
  const volumeProfileSettings = useAppStore((s) => s.volumeProfileSettings);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const toggleSVP = useAppStore((s) => s.toggleSVP);
  const togglePVP = useAppStore((s) => s.togglePVP);
  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);

  const favoriteIndicators = useAppStore((s) => s.favoriteIndicators);
  const toggleFavoriteIndicator = useAppStore((s) => s.toggleFavoriteIndicator);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<IndicatorCategoryPill>('profiles');
  const [hoveredId, setHoveredId] = useState<string | null>('visible_range_vp');
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const themeColors = {
    cardBg: isDark ? '#1E222D' : '#FFFFFF',
    sidebarBg: isDark ? '#141824' : '#F4F6FA',
    border: isDark ? '#2A2E39' : '#E0E3EB',
    text: isDark ? '#E0E3EB' : '#131722',
    subText: isDark ? '#848E9C' : '#787B86',
    inputBg: isDark ? '#131722' : '#FFFFFF',
    inputBorder: isDark ? '#2A2E39' : '#D1D4DC',
    inputText: isDark ? '#E0E3EB' : '#131722',
    tabActiveBg: '#2962FF',
    tabActiveText: '#FFFFFF',
    tabHoverBg: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.05)',
    rowHoverBg: isDark ? 'rgba(41, 98, 255, 0.12)' : '#EDF2FE',
    headerBg: isDark ? '#181C27' : '#F8F9FD',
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
    return ALL_SCRIPTS.filter((item) => item.category === activeCategory);
  }, [searchQuery, activeCategory, favoriteIndicators]);

  // Counts for tabs
  const counts = useMemo(() => {
    return {
      favorites: ALL_SCRIPTS.filter((i) => favoriteIndicators.includes(i.id)).length,
      indicators: ALL_SCRIPTS.filter((i) => i.category === 'indicators').length,
      profiles: ALL_SCRIPTS.filter((i) => i.category === 'profiles').length,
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
    if (item.indicatorTypeId) {
      addIndicator(item.indicatorTypeId);
      return;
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
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Trebuchet MS", sans-serif',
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
              style={{ fontSize: 16, fontWeight: 700, letterSpacing: -0.2, color: themeColors.text }}
            >
              Indicators, metrics, and strategies
            </span>
          </div>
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
                fontWeight: 700,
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
                    fontWeight: isActive ? 600 : 500,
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
                      fontWeight: 700,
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
                  placeholder="Search indicators and volume profiles..."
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
                fontWeight: 700,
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
                    <div style={{ fontSize: 15, fontWeight: 700, color: themeColors.text }}>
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
                                fontWeight: isApplied ? 600 : 500,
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
                                  fontWeight: 700,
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

                      {/* Right Action: Only Applied Status badge (No + Add button) */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 64, justifyContent: 'flex-end' }}>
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
                              fontWeight: 700,
                            }}
                          >
                            <Check size={12} strokeWidth={2.5} />
                            Applied
                          </span>
                        )}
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
