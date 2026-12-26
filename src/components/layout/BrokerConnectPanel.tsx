import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  CheckCircle2,
  Database,
  Landmark,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Unplug,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { sharedCloudSyncClient, DEFAULT_CLOUD_SYNC_URL } from '../../services/cloudSyncClient';
import {
  fetchUserBrokerConnections,
  setPrimaryBrokerAccount,
  submitBrokerIntegrationRequest,
  type IndianBrokerId,
  type UserBrokerConnectionItem,
} from '../../services/userBrokerClient';
import { fetchDeltaLiveStatus, type DeltaLiveStatus } from '../../services/deltaExchangeClient';
import {
  BROKER_CATEGORY_META,
  BUILT_IN_DATA_FEEDS,
  PAPER_TRADING_BANNER,
  UNIFIED_BROKER_CATALOG,
  filterUnifiedBrokers,
  getBrokerStatusBadge,
  loadRequestedBrokers,
  saveRequestedBroker,
  type UnifiedBrokerBadge,
  type UnifiedBrokerCatalogItem,
  type UnifiedBrokerCategory,
  type UnifiedBrokerFilter,
  type UnifiedBrokerPlatform,
} from '../../services/trading/brokerCatalog';
import type { LiveBrokerId, TradingBrokerAccountSummary } from '../../types/market';

interface BrokerConnectPanelProps {
  colors: {
    bg: string;
    headerBg: string;
    border: string;
    borderSubtle: string;
    text: string;
    textMuted: string;
    textSecondary: string;
    inputBg: string;
    inputBorder: string;
    cardBg: string;
  };
}

function getBadgeVisual(
  badge: UnifiedBrokerBadge,
  isConnected: boolean,
  isLight: boolean,
): { label: string; bg: string; border: string; color: string } {
  if (isConnected) {
    return {
      label: 'CONNECTED',
      bg: isLight ? 'rgba(16, 185, 129, 0.12)' : 'rgba(16, 185, 129, 0.18)',
      border: 'rgba(16, 185, 129, 0.45)',
      color: isLight ? '#047857' : '#34D399',
    };
  }
  if (badge === 'LIVE') {
    return {
      label: 'LIVE',
      bg: isLight ? 'rgba(16, 185, 129, 0.12)' : 'rgba(16, 185, 129, 0.16)',
      border: 'rgba(16, 185, 129, 0.42)',
      color: isLight ? '#047857' : '#10B981',
    };
  }
  if (badge === 'DATA') {
    return {
      label: 'DATA',
      bg: isLight ? 'rgba(14, 165, 233, 0.12)' : 'rgba(56, 189, 248, 0.14)',
      border: 'rgba(56, 189, 248, 0.4)',
      color: isLight ? '#0369A1' : '#38BDF8',
    };
  }
  return {
    label: 'SOON',
    bg: isLight ? 'rgba(100, 116, 139, 0.1)' : 'rgba(148, 163, 184, 0.12)',
    border: isLight ? 'rgba(100, 116, 139, 0.25)' : 'rgba(148, 163, 184, 0.24)',
    color: isLight ? '#475569' : '#94A3B8',
  };
}

export const BrokerConnectPanel: React.FC<BrokerConnectPanelProps> = () => {
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const connectTradingAccount = useAppStore((s) => s.connectTradingAccount);
  const disconnectTradingAccount = useAppStore((s) => s.disconnectTradingAccount);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);
  const openTradingBrokerLoginModal = useAppStore((s) => s.openTradingBrokerLoginModal);
  const openUnifiedBrokerModal = useAppStore((s) => s.openUnifiedBrokerModal);
  const activeDrilldownBroker = useAppStore((s) => s.unifiedBrokerModalId);
  const activeLegacyDrilldownBroker = useAppStore((s) => s.tradingBrokerLoginModalBroker);
  const tradingBrokerVaultVersion = useAppStore((s) => s.tradingBrokerVaultVersion);
  const paperAccount = useAppStore((s) => s.paperAccount);
  const paperPositionsCount = useAppStore((s) => s.paperPositions.length);
  const liveOrders = useAppStore((s) => s.liveOrders);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';

  const isDrilldownOpen = Boolean(activeDrilldownBroker || activeLegacyDrilldownBroker);
  const isDesktopRuntime = Boolean(
    typeof window !== 'undefined' && window.insiderview?.tradingBroker?.listAccounts,
  );
  const platform: UnifiedBrokerPlatform = isDesktopRuntime ? 'desktop' : 'web';

  const [vaultSummaries, setVaultSummaries] = useState<
    Partial<Record<LiveBrokerId, TradingBrokerAccountSummary>>
  >({});
  const [cloudConnections, setCloudConnections] = useState<UserBrokerConnectionItem[]>([]);
  const [deltaStatus, setDeltaStatus] = useState<DeltaLiveStatus | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [hubMode, setHubMode] = useState<'trading' | 'data'>('trading');
  const [activeFilter, setActiveFilter] = useState<UnifiedBrokerFilter>('all');
  const [dataFeedBusyId, setDataFeedBusyId] = useState<IndianBrokerId | null>(null);
  const [dataFeedMsg, setDataFeedMsg] = useState<string | null>(null);
  const [hoveredBrokerId, setHoveredBrokerId] = useState<string | null>(null);
  const [showCompareTable, setShowCompareTable] = useState(false);
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [requestInput, setRequestInput] = useState('');
  const [requestedList, setRequestedList] = useState<string[]>(() => loadRequestedBrokers());
  const [requestAck, setRequestAck] = useState<string | null>(null);

  const handleCloseHub = () => {
    setPaperBottomPanelOpen(false);
  };

  // Close Hub on Escape when drill-down modal is not open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDrilldownOpen) {
        setPaperBottomPanelOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDrilldownOpen, setPaperBottomPanelOpen]);

  useEffect(() => {
    let active = true;
    const loadVaults = async () => {
      try {
        if (window.insiderview?.tradingBroker?.listAccounts) {
          const list = await window.insiderview.tradingBroker.listAccounts();
          if (active && list) {
            setVaultSummaries(list);
          }
        }
      } catch {
        // Ignore bridge unavailable in headless tests
      }

      try {
        const cs = sharedCloudSyncClient.getState();
        const token = cs.token;
        if (token) {
          const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
          const [list, deltaSt] = await Promise.all([
            fetchUserBrokerConnections(base, token),
            fetchDeltaLiveStatus(base, token),
          ]);
          if (active) {
            setCloudConnections(list);
            setDeltaStatus(deltaSt);
          }
        }
      } catch {
        // Cloud connections optional
      }
    };
    void loadVaults();
    return () => {
      active = false;
    };
  }, [tradingBrokerVaultVersion]);

  const countActiveFor = (b: LiveBrokerId) =>
    liveOrders.filter((o) => o.broker === b && (o.status === 'OPEN' || o.status === 'FILLED')).length;

  const formatMoney = (val: number, curr = 'USD') =>
    new Intl.NumberFormat(curr === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency: curr,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(val);

  const activeAccountLabel =
    connectedTradingAccount === 'PAPER'
      ? 'Paper Trading'
      : connectedTradingAccount === 'FYERS'
        ? 'FYERS Live'
        : connectedTradingAccount === 'COINDCX'
          ? 'CoinDCX Live'
          : connectedTradingAccount === 'EXNESS'
            ? 'MT5 / Exness Live'
            : '';

  const primaryCloudDataFeed = cloudConnections.find((c) => c.connected && c.isPrimary) ?? null;
  const activeDataFeedLabel = primaryCloudDataFeed
    ? `${primaryCloudDataFeed.shortName} (Personal NSE)`
    : vaultSummaries.FYERS?.connected
      ? 'FYERS Data + Cloud'
      : 'Insiderview Cloud (Default)';

  const handleSetPrimaryDataFeed = async (brokerId: IndianBrokerId, brokerName: string) => {
    const cs = sharedCloudSyncClient.getState();
    if (!cs.token) {
      setDataFeedMsg('Sign in to Cloud Sync to switch your personal NSE chart data feed.');
      return;
    }
    setDataFeedBusyId(brokerId);
    setDataFeedMsg(null);
    try {
      const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
      const res = await setPrimaryBrokerAccount(base, cs.token, brokerId);
      if (res.ok) {
        const refreshed = await fetchUserBrokerConnections(base, cs.token);
        setCloudConnections(refreshed);
        setDataFeedMsg(`${brokerName} set as your active personal NSE chart data feed.`);
      } else {
        setDataFeedMsg(res.error || `Could not set ${brokerName} as primary data feed.`);
      }
    } finally {
      setDataFeedBusyId(null);
    }
  };

  const filteredBrokers = useMemo(
    () =>
      filterUnifiedBrokers({
        query: searchQuery,
        filter: activeFilter,
      }),
    [searchQuery, activeFilter],
  );

  const groupedBrokers = useMemo(() => {
    const map: Record<UnifiedBrokerCategory, UnifiedBrokerCatalogItem[]> = {
      indian: [],
      crypto: [],
      forex: [],
    };
    for (const item of filteredBrokers) {
      map[item.category].push(item);
    }
    return map;
  }, [filteredBrokers]);

  const isBrokerLinked = (broker: UnifiedBrokerCatalogItem): boolean => {
    if (broker.desktopLiveBrokerId) {
      if (connectedTradingAccount === broker.desktopLiveBrokerId) return true;
      if (vaultSummaries[broker.desktopLiveBrokerId]?.connected) return true;
    }
    if (broker.id === 'delta' && deltaStatus?.connected) {
      return true;
    }
    if (broker.cloudIndianBrokerId) {
      const cloud = cloudConnections.find((c) => c.brokerId === broker.cloudIndianBrokerId);
      if (cloud?.connected) return true;
    }
    return false;
  };

  const handleBrokerCardAction = (broker: UnifiedBrokerCatalogItem) => {
    if (broker.desktopLiveBrokerId) {
      const summary = vaultSummaries[broker.desktopLiveBrokerId];
      if (summary?.connected) {
        connectTradingAccount(broker.desktopLiveBrokerId);
        return;
      }
      openTradingBrokerLoginModal(broker.desktopLiveBrokerId);
      return;
    }
    openUnifiedBrokerModal(broker.id);
  };

  const handleBrokerConfigure = (e: React.MouseEvent, broker: UnifiedBrokerCatalogItem) => {
    e.stopPropagation();
    if (broker.desktopLiveBrokerId) {
      openTradingBrokerLoginModal(broker.desktopLiveBrokerId);
      return;
    }
    openUnifiedBrokerModal(broker.id);
  };

  const getPrimaryTestId = (broker: UnifiedBrokerCatalogItem): string => {
    if (broker.id === 'fyers') return 'broker-connect-fyers-btn';
    if (broker.id === 'mt5') return 'broker-connect-exness-btn';
    if (broker.id === 'coindcx') return 'broker-login-coindcx-btn';
    return `broker-connect-${broker.id}-btn`;
  };

  const handleSubmitRequest = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = requestInput.trim();
    if (!clean) return;
    const next = saveRequestedBroker(clean);
    setRequestedList(next);
    setRequestInput('');
    setRequestAck(`Added "${clean}" to your broker priority list.`);
    const cs = sharedCloudSyncClient.getState();
    const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
    void submitBrokerIntegrationRequest(
      base,
      { brokerName: clean, platform },
      cs.token,
    ).then((res) => {
      if (res.ok && res.message) {
        setRequestAck(res.message);
      }
    });
  };

  const filterPills: Array<{ id: UnifiedBrokerFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'indian', label: 'Indian Brokers' },
    { id: 'crypto', label: 'Crypto' },
    { id: 'forex', label: 'Forex & CFDs' },
  ];

  const isPaperConnected = connectedTradingAccount === 'PAPER';
  const isNebula = appTheme === 'nebula';

  // Vela Obsidian Dark / Nebula Cosmic Indigo / Crisp Pure-White Light Modal Palette
  const modalTheme = {
    overlay: isLight ? 'rgba(15, 23, 42, 0.45)' : isNebula ? 'rgba(3, 5, 16, 0.78)' : 'rgba(3, 5, 10, 0.74)',
    bg: isLight ? '#FFFFFF' : isNebula ? '#090D1F' : '#13151B',
    surface: isLight ? '#F8FAFC' : isNebula ? '#10162E' : '#181B22',
    cardBg: isLight ? '#FFFFFF' : isNebula ? '#0C1229' : '#161920',
    cardHoverBg: isLight ? '#F8FAFC' : isNebula ? '#151D3D' : '#1D212B',
    inputBg: isLight ? '#F8FAFC' : isNebula ? '#070B1C' : '#1A1D26',
    border: isLight ? '#E2E8F0' : isNebula ? '#1B2342' : '#262A36',
    borderSubtle: isLight ? '#F1F5F9' : isNebula ? '#141B36' : '#1E222D',
    text: isLight ? '#0F172A' : isNebula ? '#E5ECFF' : '#F3F4F6',
    textSecondary: isLight ? '#475569' : isNebula ? '#BAC5E2' : '#B4BAC6',
    textMuted: isLight ? '#64748B' : isNebula ? '#7C89AC' : '#7E8696',
  };

  const modalContent = (
    <div
      data-testid="broker-hub-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Trade with your broker"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isDrilldownOpen) {
          handleCloseHub();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: modalTheme.overlay,
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: isDrilldownOpen ? 'none' : 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        data-testid="broker-connect-panel"
        style={{
          width: 'min(880px, 94vw)',
          maxHeight: 'min(700px, 88vh)',
          display: 'flex',
          flexDirection: 'column',
          background: modalTheme.bg,
          color: modalTheme.text,
          border: `1px solid ${modalTheme.border}`,
          borderRadius: 16,
          boxShadow: isLight
            ? '0 28px 80px rgba(15, 23, 42, 0.22)'
            : '0 32px 96px rgba(0, 0, 0, 0.78)',
          overflow: 'hidden',
        }}
      >
        {/* Top Bar — Exact Vela "Trade with your broker" + Rounded Search + Close [×] */}
        <div
          data-testid="bottom-panel-header"
          style={{
            padding: '18px 22px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 14,
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span
              style={{
                fontWeight: 800,
                fontSize: '18px',
                letterSpacing: '-0.02em',
                color: modalTheme.text,
                whiteSpace: 'nowrap',
              }}
            >
              Trade with your broker
            </span>
            {activeAccountLabel && (
              <span
                data-testid="broker-hub-active-account-badge"
                style={{
                  fontSize: '10.5px',
                  fontWeight: 700,
                  padding: '2.5px 9px',
                  borderRadius: 999,
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.36)',
                  color: isLight ? '#047857' : '#34D399',
                  whiteSpace: 'nowrap',
                }}
              >
                Active: {activeAccountLabel}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            {/* Vela Rounded Search Box */}
            <div
              style={{
                position: 'relative',
                display: 'inline-flex',
                alignItems: 'center',
                width: 'min(290px, 46vw)',
              }}
            >
              <Search
                size={14}
                color={modalTheme.textMuted}
                style={{ position: 'absolute', left: 11, pointerEvents: 'none' }}
              />
              <input
                type="text"
                data-testid="broker-hub-search-input"
                aria-label="Search brokers and exchanges"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search brokers and exchanges"
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 28px 8px 34px',
                  borderRadius: 10,
                  border: `1px solid ${modalTheme.border}`,
                  background: modalTheme.inputBg,
                  color: modalTheme.text,
                  fontSize: 12.5,
                  outline: 'none',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear broker search"
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: 8,
                    background: 'transparent',
                    border: 'none',
                    color: modalTheme.textMuted,
                    cursor: 'pointer',
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {connectedTradingAccount !== 'NONE' && (
              <button
                type="button"
                data-testid="broker-hub-disconnect-btn"
                title="Disconnect active trading account"
                onClick={() => disconnectTradingAccount()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '6px 10px',
                  borderRadius: 8,
                  border: `1px solid ${modalTheme.border}`,
                  background: 'transparent',
                  color: '#FB7185',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Unplug size={12} />
                <span>Disconnect</span>
              </button>
            )}

            <button
              type="button"
              data-testid="broker-hub-close-btn"
              aria-label="Close broker modal"
              title="Close (Esc)"
              onClick={handleCloseHub}
              style={{
                background: 'transparent',
                border: 'none',
                color: modalTheme.textMuted,
                cursor: 'pointer',
                padding: 6,
                borderRadius: 8,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Dual-Role Active Status Strip + Mode Switcher (Live Trading | Data Feeds) */}
        <div
          data-testid="broker-hub-dual-status-strip"
          style={{
            padding: '0 22px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          {/* 2 Clean Top-Level Role Tabs */}
          <div
            role="tablist"
            aria-label="Broker hub mode"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: 3,
              borderRadius: 10,
              background: modalTheme.surface,
              border: `1px solid ${modalTheme.border}`,
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={hubMode === 'trading'}
              data-testid="broker-hub-tab-trading"
              onClick={() => setHubMode('trading')}
              style={{
                padding: '5px 12px',
                borderRadius: 7,
                border: 'none',
                background: hubMode === 'trading' ? (isLight ? '#0F172A' : isNebula ? '#7C5CFF' : '#262B38') : 'transparent',
                color: hubMode === 'trading' ? '#FFFFFF' : modalTheme.textSecondary,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Activity size={13} />
              <span>Live Trading</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={hubMode === 'data'}
              data-testid="broker-hub-tab-data"
              onClick={() => setHubMode('data')}
              style={{
                padding: '5px 12px',
                borderRadius: 7,
                border: 'none',
                background: hubMode === 'data' ? (isLight ? '#0F172A' : isNebula ? '#7C5CFF' : '#262B38') : 'transparent',
                color: hubMode === 'data' ? '#FFFFFF' : modalTheme.textSecondary,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Database size={13} />
              <span>Data Feeds</span>
            </button>
          </div>

          {/* Independent Order Execution & Chart Data Feed Pills */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="broker-hub-exec-status-pill"
              onClick={() => setHubMode('trading')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 999,
                border: `1px solid ${modalTheme.border}`,
                background: modalTheme.surface,
                color: modalTheme.textSecondary,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <span style={{ color: modalTheme.textMuted }}>Execution:</span>
              <strong style={{ color: isLight ? '#047857' : '#36D6B8' }}>
                {activeAccountLabel || 'Not Selected'}
              </strong>
            </button>

            <button
              type="button"
              data-testid="broker-hub-data-status-pill"
              onClick={() => setHubMode('data')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 999,
                border: `1px solid ${modalTheme.border}`,
                background: modalTheme.surface,
                color: modalTheme.textSecondary,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <span style={{ color: modalTheme.textMuted }}>Chart Data:</span>
              <strong style={{ color: isLight ? '#0369A1' : '#38BDF8' }}>
                {activeDataFeedLabel}
              </strong>
            </button>
          </div>
        </div>

        {/* Category Filter Pills Row — Shown in Live Trading Mode */}
        {hubMode === 'trading' && (
          <div
            style={{
              padding: '0 22px 14px',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              flexShrink: 0,
            }}
          >
            {filterPills.map((pill) => {
              const selected = activeFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  data-testid={`broker-filter-${pill.id}`}
                  aria-pressed={selected}
                  onClick={() => setActiveFilter(pill.id)}
                  style={{
                    padding: '5px 13px',
                    borderRadius: 999,
                    border: `1px solid ${selected ? (isLight ? '#0F172A' : '#F3F4F6') : 'transparent'}`,
                    background: selected
                      ? isLight
                        ? '#0F172A'
                        : '#F3F4F6'
                      : 'transparent',
                    color: selected
                      ? isLight
                        ? '#FFFFFF'
                        : '#0F1117'
                      : modalTheme.textSecondary,
                    fontSize: 12,
                    fontWeight: selected ? 700 : 600,
                    cursor: 'pointer',
                    transition: 'all 0.12s ease',
                  }}
                >
                  {pill.label}
                </button>
              );
            })}
            <span
              style={{
                marginLeft: 'auto',
                fontSize: 11,
                color: modalTheme.textMuted,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <ShieldCheck size={13} color="#10B981" />
              <span>{UNIFIED_BROKER_CATALOG.length} Brokers · Encrypted Vault</span>
            </span>
          </div>
        )}

        {/* Scrollable Modal Body */}
        <div
          style={{
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            padding: '0 22px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 18,
          }}
        >
          {hubMode === 'data' ? (
            /* Dedicated Chart Data Feeds Tab (Independent from Execution Broker) */
            <div data-testid="broker-hub-data-feeds-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 10,
                  border: `1px solid ${modalTheme.border}`,
                  background: modalTheme.surface,
                  fontSize: 12,
                  color: modalTheme.textSecondary,
                  lineHeight: 1.5,
                }}
              >
                <strong style={{ color: modalTheme.text }}>Independent Chart Data &amp; Order Execution:</strong>{' '}
                Crypto &amp; Forex stream live out-of-the-box. For NSE India, you can run{' '}
                <strong style={{ color: modalTheme.text }}>Data from one broker</strong> (e.g. FYERS or Dhan) while placing{' '}
                <strong style={{ color: modalTheme.text }}>Live Orders on another</strong> (e.g. Zerodha, Angel One, or Groww).
              </div>

              {dataFeedMsg && (
                <div
                  data-testid="broker-hub-data-feed-msg"
                  style={{
                    padding: '8px 12px',
                    borderRadius: 8,
                    background: 'rgba(56, 189, 248, 0.12)',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    color: isLight ? '#0369A1' : '#38BDF8',
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  {dataFeedMsg}
                </div>
              )}

              {/* Built-in Live Chart Feeds */}
              <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.07em',
                    color: modalTheme.textMuted,
                  }}
                >
                  Built-In Market Data Feeds (Zero Setup)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
                  {BUILT_IN_DATA_FEEDS.map((feed) => (
                    <div
                      key={feed.id}
                      data-testid={`data-feed-builtin-${feed.id}`}
                      style={{
                        padding: '12px 14px',
                        borderRadius: 11,
                        border: `1px solid ${modalTheme.border}`,
                        background: modalTheme.cardBg,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 800, color: modalTheme.text }}>{feed.name}</span>
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: 5,
                            background: 'rgba(16, 185, 129, 0.16)',
                            border: '1px solid rgba(16, 185, 129, 0.42)',
                            color: isLight ? '#047857' : '#34D399',
                          }}
                        >
                          ACTIVE
                        </span>
                      </div>
                      <div style={{ fontSize: 11, fontWeight: 600, color: feed.accentColor }}>{feed.markets}</div>
                      <div style={{ fontSize: 11, color: modalTheme.textMuted }}>{feed.capability}</div>
                    </div>
                  ))}
                </div>
              </section>

              {/* Personal BYO Indian Broker Data Feeds */}
              <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.07em',
                    color: modalTheme.textMuted,
                  }}
                >
                  Personal NSE Broker Data Feeds (Connect Once · Works for Both Data &amp; Execution)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
                  {UNIFIED_BROKER_CATALOG.filter((b) => Boolean(b.cloudIndianBrokerId)).map((broker) => {
                    const indId = broker.cloudIndianBrokerId!;
                    const conn = cloudConnections.find((c) => c.brokerId === indId);
                    const isLinked = Boolean(conn?.connected);
                    const isPrimary = Boolean(conn?.connected && conn.isPrimary);
                    return (
                      <div
                        key={broker.id}
                        data-testid={`data-feed-broker-${broker.id}`}
                        style={{
                          padding: '12px 14px',
                          borderRadius: 11,
                          border: `1px solid ${isPrimary ? 'rgba(56, 189, 248, 0.55)' : modalTheme.border}`,
                          background: isPrimary ? 'rgba(56, 189, 248, 0.08)' : modalTheme.cardBg,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                          <div
                            style={{
                              width: 32,
                              height: 32,
                              borderRadius: 8,
                              background: `${broker.accentColor}22`,
                              border: `1px solid ${broker.accentColor}55`,
                              color: broker.accentColor,
                              display: 'grid',
                              placeItems: 'center',
                              fontWeight: 900,
                              fontSize: 12,
                              flexShrink: 0,
                            }}
                          >
                            {broker.monogram}
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 800, color: modalTheme.text }}>{broker.name}</div>
                            <div style={{ fontSize: 10.5, color: modalTheme.textMuted }}>
                              {isPrimary
                                ? 'Active Primary NSE Feed'
                                : isLinked
                                  ? 'Connected · Ready for quotes'
                                  : broker.apiLabel}
                            </div>
                          </div>
                        </div>

                        {isPrimary ? (
                          <span
                            data-testid={`data-feed-primary-badge-${broker.id}`}
                            style={{
                              fontSize: 9.5,
                              fontWeight: 800,
                              padding: '3px 8px',
                              borderRadius: 999,
                              background: 'rgba(56, 189, 248, 0.16)',
                              border: '1px solid rgba(56, 189, 248, 0.45)',
                              color: isLight ? '#0369A1' : '#38BDF8',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            PRIMARY FEED
                          </span>
                        ) : isLinked ? (
                          <button
                            type="button"
                            data-testid={`data-feed-set-primary-${broker.id}`}
                            disabled={dataFeedBusyId === indId}
                            onClick={() => void handleSetPrimaryDataFeed(indId, broker.name)}
                            style={{
                              padding: '5px 9px',
                              borderRadius: 7,
                              border: `1px solid ${modalTheme.border}`,
                              background: modalTheme.surface,
                              color: modalTheme.text,
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {dataFeedBusyId === indId ? 'Setting...' : 'Use for Data'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            data-testid={`data-feed-connect-${broker.id}`}
                            onClick={() => handleBrokerCardAction(broker)}
                            style={{
                              padding: '5px 9px',
                              borderRadius: 7,
                              border: `1px solid ${modalTheme.border}`,
                              background: 'transparent',
                              color: modalTheme.textSecondary,
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            Connect
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          ) : (
            <>
              {/* Featured Paper Trading Simulator Banner — Exact Vela Banner Card */}
          <div
            data-testid="broker-card-paper"
            style={{
              padding: '14px 16px',
              borderRadius: 12,
              border: `1px solid ${isPaperConnected ? 'rgba(16, 185, 129, 0.5)' : modalTheme.border}`,
              background: isPaperConnected
                ? isLight
                  ? 'rgba(16, 185, 129, 0.06)'
                  : 'rgba(16, 185, 129, 0.08)'
                : modalTheme.surface,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 14,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: '1 1 320px' }}>
              <div
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 9,
                  background: 'linear-gradient(135deg, #2962FF, #38BDF8)',
                  color: '#FFFFFF',
                  display: 'grid',
                  placeItems: 'center',
                  fontWeight: 900,
                  fontSize: 13.5,
                  flexShrink: 0,
                }}
              >
                Pa
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13.5, fontWeight: 800, color: modalTheme.text }}>
                    {PAPER_TRADING_BANNER.title}
                  </span>
                  <span
                    style={{
                      fontSize: 9.5,
                      fontWeight: 800,
                      padding: '1.5px 6px',
                      borderRadius: 5,
                      background: 'rgba(16, 185, 129, 0.16)',
                      border: '1px solid rgba(16, 185, 129, 0.42)',
                      color: isLight ? '#047857' : '#10B981',
                      letterSpacing: '0.04em',
                    }}
                  >
                    LIVE
                  </span>
                  <span style={{ fontSize: 11, color: modalTheme.textMuted, fontWeight: 600 }}>
                    Equity: {formatMoney(paperAccount.equity, paperAccount.currency || 'USD')}
                    {paperPositionsCount > 0 ? ` · ${paperPositionsCount} open` : ''}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: modalTheme.textMuted, marginTop: 3 }}>
                  {PAPER_TRADING_BANNER.subtitle}
                </div>
              </div>
            </div>

            <button
              type="button"
              data-testid="broker-connect-paper-btn"
              onClick={() => connectTradingAccount('PAPER')}
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: `1px solid ${isPaperConnected ? 'rgba(16, 185, 129, 0.5)' : modalTheme.border}`,
                background: isPaperConnected
                  ? isLight
                    ? 'rgba(16, 185, 129, 0.14)'
                    : 'rgba(16, 185, 129, 0.18)'
                  : modalTheme.cardHoverBg,
                color: isPaperConnected
                  ? isLight
                    ? '#047857'
                    : '#34D399'
                  : modalTheme.text,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                flexShrink: 0,
              }}
            >
              {isPaperConnected ? (
                <>
                  <CheckCircle2 size={14} />
                  <span>Connected</span>
                </>
              ) : (
                <span>{PAPER_TRADING_BANNER.ctaLabel}</span>
              )}
            </button>
          </div>

          {/* Grouped 4-Column Broker Grid (Vela card style + HeatCharting honest badges) */}
          {filteredBrokers.length === 0 ? (
            <div
              data-testid="broker-hub-empty-state"
              style={{
                padding: '32px 16px',
                textAlign: 'center',
                borderRadius: 12,
                border: `1px dashed ${modalTheme.border}`,
                color: modalTheme.textMuted,
                fontSize: 12.5,
              }}
            >
              No brokers match &ldquo;{searchQuery}&rdquo;. Try Angel One, Dhan, Zerodha, Motilal Oswal, Groww, Sahi, CoinDCX, Delta Exchange, MT5, Samco, 5paisa, Upstox, or FYERS.
            </div>
          ) : (
            BROKER_CATEGORY_META.map((cat) => {
              const items = groupedBrokers[cat.id];
              if (items.length === 0) return null;
              return (
                <section
                  key={cat.id}
                  data-testid={`broker-section-${cat.id}`}
                  style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.07em',
                      color: modalTheme.textMuted,
                    }}
                  >
                    {cat.label}
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(185px, 1fr))',
                      gap: 11,
                    }}
                  >
                    {items.map((broker) => {
                      const badge = getBrokerStatusBadge(broker, platform);
                      const linked = isBrokerLinked(broker);
                      const isActiveLive = Boolean(
                        broker.desktopLiveBrokerId && connectedTradingAccount === broker.desktopLiveBrokerId,
                      );
                      const liveOrderCount = broker.desktopLiveBrokerId
                        ? countActiveFor(broker.desktopLiveBrokerId)
                        : 0;
                      const badgeStyle = getBadgeVisual(badge, linked, isLight);
                      const cloudConn = broker.cloudIndianBrokerId
                        ? cloudConnections.find((c) => c.brokerId === broker.cloudIndianBrokerId)
                        : undefined;
                      const isRequested =
                        requestedList.includes(broker.id) || requestedList.includes(broker.name);
                      const isHovered = hoveredBrokerId === broker.id;

                      return (
                        <div
                          key={broker.id}
                          data-testid={`broker-card-${broker.id}`}
                          onMouseEnter={() => setHoveredBrokerId(broker.id)}
                          onMouseLeave={() => setHoveredBrokerId(null)}
                          onClick={() => handleBrokerCardAction(broker)}
                          style={{
                            padding: '18px 14px 14px',
                            borderRadius: 12,
                            border: `1px solid ${
                              isActiveLive
                                ? broker.accentColor
                                : isHovered
                                  ? `${broker.accentColor}88`
                                  : linked
                                    ? 'rgba(16, 185, 129, 0.45)'
                                    : modalTheme.border
                            }`,
                            background: isActiveLive
                              ? `${broker.accentColor}14`
                              : isHovered
                                ? modalTheme.cardHoverBg
                                : modalTheme.cardBg,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            textAlign: 'center',
                            gap: 6,
                            position: 'relative',
                            cursor: 'pointer',
                            transition: 'border-color 0.14s ease, background 0.14s ease, transform 0.14s ease',
                            opacity: badge === 'SOON' ? 0.88 : 1,
                          }}
                        >
                          {/* Top-left Honest Capability Badge */}
                          <span
                            data-testid={`broker-badge-${broker.id}`}
                            style={{
                              position: 'absolute',
                              top: 9,
                              left: 9,
                              fontSize: 9,
                              fontWeight: 800,
                              padding: '2px 6px',
                              borderRadius: 5,
                              background: badgeStyle.bg,
                              border: `1px solid ${badgeStyle.border}`,
                              color: badgeStyle.color,
                              letterSpacing: '0.04em',
                            }}
                          >
                            {badgeStyle.label}
                          </span>

                          {/* Centered Brand Monogram Tile (Vela / HeatCharting style) */}
                          <div
                            style={{
                              width: 40,
                              height: 40,
                              marginTop: 10,
                              borderRadius: 10,
                              background: `${broker.accentColor}22`,
                              border: `1px solid ${broker.accentColor}55`,
                              color: broker.accentColor,
                              display: 'grid',
                              placeItems: 'center',
                              fontWeight: 900,
                              fontSize: 14.5,
                              letterSpacing: '-0.02em',
                            }}
                          >
                            {broker.monogram}
                          </div>

                          <div
                            style={{
                              fontSize: 13.5,
                              fontWeight: 800,
                              color: modalTheme.text,
                              marginTop: 4,
                              lineHeight: 1.25,
                            }}
                          >
                            {broker.name}
                          </div>

                          <div style={{ fontSize: 11, color: modalTheme.textMuted, lineHeight: 1.3 }}>
                            {linked && cloudConn?.clientLabel
                              ? `${cloudConn.clientLabel}${cloudConn.isPrimary ? ' · Primary' : ''}`
                              : liveOrderCount > 0
                                ? `${broker.apiLabel} · ${liveOrderCount} orders`
                                : broker.apiLabel}
                          </div>

                          {/* Subtle Vela Action Line / Button */}
                          <button
                            type="button"
                            data-testid={getPrimaryTestId(broker)}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleBrokerCardAction(broker);
                            }}
                            style={{
                              marginTop: 4,
                              background: 'transparent',
                              border: 'none',
                              color:
                                badge === 'SOON'
                                  ? modalTheme.textMuted
                                  : linked
                                    ? isLight
                                      ? '#047857'
                                      : '#34D399'
                                    : modalTheme.textSecondary,
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                              padding: '2px 6px',
                            }}
                          >
                            {badge === 'SOON'
                              ? isRequested
                                ? 'Priority requested ✓'
                                : 'Coming soon'
                              : isActiveLive
                                ? 'Open Live Desk'
                                : linked
                                  ? 'Manage / Switch'
                                  : broker.actionHint}
                          </button>

                          {linked && broker.desktopLiveBrokerId && (
                            <button
                              type="button"
                              onClick={(e) => handleBrokerConfigure(e, broker)}
                              style={{
                                background: 'transparent',
                                border: 'none',
                                color: modalTheme.textMuted,
                                fontSize: 10,
                                cursor: 'pointer',
                                padding: 0,
                                textDecoration: 'underline',
                              }}
                            >
                              Manage keys
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })
          )}
            </>
          )}
        </div>

        {/* Instant Docked Drawers Above Footer — Always Visible on BOTH Live Trading & Data Feeds Tabs */}
        {showCompareTable && (
          <div
            data-testid="broker-hub-compare-table"
            style={{
              maxHeight: '250px',
              overflowY: 'auto',
              borderTop: `1px solid ${modalTheme.border}`,
              background: modalTheme.surface,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                position: 'sticky',
                top: 0,
                zIndex: 2,
                padding: '8px 18px',
                background: modalTheme.surface,
                borderBottom: `1px solid ${modalTheme.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 800, color: modalTheme.text }}>
                Compare All {UNIFIED_BROKER_CATALOG.length} Brokers — Fees, Segments &amp; APIs
              </span>
              <button
                type="button"
                aria-label="Close broker comparison"
                onClick={() => setShowCompareTable(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: modalTheme.textMuted,
                  cursor: 'pointer',
                  padding: 2,
                  display: 'inline-flex',
                }}
              >
                <X size={14} />
              </button>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${modalTheme.border}`, color: modalTheme.textMuted, textAlign: 'left' }}>
                  <th style={{ padding: '7px 14px' }}>Broker</th>
                  <th style={{ padding: '7px 10px' }}>Status</th>
                  <th style={{ padding: '7px 10px' }}>API</th>
                  <th style={{ padding: '7px 14px' }}>Brokerage / Fees</th>
                </tr>
              </thead>
              <tbody>
                {UNIFIED_BROKER_CATALOG.map((b) => {
                  const badge = getBrokerStatusBadge(b, platform);
                  return (
                    <tr
                      key={b.id}
                      onClick={() => handleBrokerCardAction(b)}
                      style={{
                        borderBottom: `1px solid ${modalTheme.borderSubtle}`,
                        cursor: 'pointer',
                      }}
                    >
                      <td style={{ padding: '7px 14px', fontWeight: 700, color: modalTheme.text }}>{b.name}</td>
                      <td style={{ padding: '7px 10px', fontWeight: 800, color: badge === 'LIVE' ? '#36D6B8' : '#38BDF8' }}>
                        {badge}
                      </td>
                      <td style={{ padding: '7px 10px', color: modalTheme.textMuted }}>{b.apiLabel}</td>
                      <td style={{ padding: '7px 14px', color: modalTheme.textSecondary }}>
                        {b.termsAndFees.brokerageSummary}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {showRequestForm && (
          <form
            data-testid="broker-hub-request-form"
            onSubmit={handleSubmitRequest}
            style={{
              padding: '10px 18px',
              borderTop: `1px solid ${modalTheme.border}`,
              background: modalTheme.surface,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              flexShrink: 0,
            }}
          >
            <Sparkles size={14} color="#38BDF8" />
            <input
              type="text"
              data-testid="broker-hub-request-input"
              value={requestInput}
              onChange={(e) => setRequestInput(e.target.value)}
              placeholder="Enter broker or exchange name (e.g. Kotak Neo, Shoonya, Interactive Brokers)..."
              autoFocus
              style={{
                flex: '1 1 240px',
                padding: '7px 10px',
                borderRadius: 8,
                border: `1px solid ${modalTheme.border}`,
                background: modalTheme.inputBg,
                color: modalTheme.text,
                fontSize: 12,
                outline: 'none',
              }}
            />
            <button
              type="submit"
              data-testid="broker-hub-request-submit"
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: 'none',
                background: isNebula ? '#7C5CFF' : '#2962FF',
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Submit Request
            </button>
            <button
              type="button"
              aria-label="Close request broker form"
              onClick={() => setShowRequestForm(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: modalTheme.textMuted,
                cursor: 'pointer',
                padding: 3,
                display: 'inline-flex',
              }}
            >
              <X size={14} />
            </button>
            {requestAck && (
              <span style={{ fontSize: 11.5, color: '#36D6B8', fontWeight: 600, width: '100%' }}>
                {requestAck}
              </span>
            )}
          </form>
        )}

        {/* Footer Bar — Exact Vela "Browse all & compare" | "Request a broker" */}
        <div
          style={{
            padding: '12px 22px',
            borderTop: `1px solid ${modalTheme.border}`,
            background: modalTheme.bg,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 24,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            data-testid="broker-hub-compare-btn"
            aria-expanded={showCompareTable}
            onClick={() => setShowCompareTable((v) => !v)}
            style={{
              background: showCompareTable ? modalTheme.surface : 'transparent',
              border: `1px solid ${showCompareTable ? modalTheme.border : 'transparent'}`,
              borderRadius: 8,
              padding: '5px 10px',
              color: showCompareTable ? (isNebula ? '#A78BFA' : '#38BDF8') : modalTheme.textSecondary,
              fontSize: 12.5,
              fontWeight: showCompareTable ? 700 : 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Landmark size={14} />
            <span>{showCompareTable ? 'Hide comparison' : 'Browse all & compare'}</span>
          </button>

          <button
            type="button"
            data-testid="broker-hub-request-btn"
            aria-expanded={showRequestForm}
            onClick={() => {
              setShowRequestForm((v) => !v);
              setRequestAck(null);
            }}
            style={{
              background: showRequestForm ? modalTheme.surface : 'transparent',
              border: `1px solid ${showRequestForm ? modalTheme.border : 'transparent'}`,
              borderRadius: 8,
              padding: '5px 10px',
              color: showRequestForm ? (isNebula ? '#A78BFA' : '#38BDF8') : modalTheme.textSecondary,
              fontSize: 12.5,
              fontWeight: showRequestForm ? 700 : 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Send size={14} />
            <span>{showRequestForm ? 'Close request' : 'Request a broker'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};
