import React, { memo, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  KeyRound,
  Landmark,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  BROKER_CATEGORY_META,
  BUILT_IN_DATA_FEEDS,
  PAPER_TRADING_BANNER,
  UNIFIED_BROKER_CATALOG,
  filterUnifiedBrokers,
  getBrokerStatusBadge,
  getUnifiedBrokerById,
  loadRequestedBrokers,
  saveRequestedBroker,
  type UnifiedBrokerBadge,
  type UnifiedBrokerCatalogItem,
  type UnifiedBrokerCategory,
  type UnifiedBrokerFilter,
  type UnifiedBrokerId,
} from '../services/trading/brokerCatalog';
import {
  setPrimaryBrokerAccount,
  submitBrokerIntegrationRequest,
  type IndianBrokerId,
  type UserBrokerConnectionItem,
} from '../services/userBrokerClient';
import {
  connectDeltaExchangeApi,
  disconnectDeltaExchangeApi,
  fetchDeltaLiveStatus,
  type DeltaEnvironment,
  type DeltaLiveStatus,
} from '../services/deltaExchangeClient';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../services/cloudSyncClient';
import type { CoinDcxLiveStatus } from '../services/coindcxLiveClient';
import {
  authenticateNativeBiometric,
  formatIntegrityReasonLabel,
  getNativeBiometricStatus,
  getNativeDeviceIntegrityStatus,
  openNativeExternalBrowser,
  triggerMobileHaptic,
} from './mobileNativeBridge';
import { useSheetSwipeDismiss } from './useSheetSwipeDismiss';
import type { MobilePalette } from './MobileScreens';

export interface MobileBrokerHubModalProps {
  open: boolean;
  palette: MobilePalette;
  workerUrl?: string;
  authToken?: string | null;
  activeSymbol?: string;
  activeProvider?: string;
  brokerConnections: UserBrokerConnectionItem[];
  allowCoinDcxRealTrading: boolean;
  coinDcxLiveStatus: CoinDcxLiveStatus | null;
  hapticsEnabled?: boolean;
  onSelectPaperTrading?: () => void;
  onSelectIndianBroker: (brokerId: IndianBrokerId) => void;
  onPrimaryBrokerChanged?: (brokerId: IndianBrokerId) => void;
  onOpenCoinDcxConnect?: () => void;
  onClose: () => void;
}

function getMobileBadgeColors(
  badge: UnifiedBrokerBadge,
  isConnected: boolean,
  P: MobilePalette,
): { label: string; bg: string; border: string; color: string } {
  if (isConnected) {
    return {
      label: 'CONNECTED',
      bg: 'rgba(16,185,129,0.16)',
      border: 'rgba(16,185,129,0.45)',
      color: P.green,
    };
  }
  if (badge === 'LIVE') {
    return {
      label: 'LIVE',
      bg: 'rgba(16,185,129,0.14)',
      border: 'rgba(16,185,129,0.4)',
      color: P.green,
    };
  }
  if (badge === 'DATA') {
    return {
      label: 'DATA',
      bg: 'rgba(56,189,248,0.14)',
      border: 'rgba(56,189,248,0.4)',
      color: P.accentText,
    };
  }
  return {
    label: 'SOON',
    bg: P.surfaceAlt,
    border: P.borderStrong,
    color: P.muted,
  };
}

export const MobileBrokerHubModal: React.FC<MobileBrokerHubModalProps> = memo(({
  open,
  palette: P,
  workerUrl,
  authToken,
  activeSymbol,
  activeProvider,
  brokerConnections,
  allowCoinDcxRealTrading,
  coinDcxLiveStatus,
  hapticsEnabled = true,
  onSelectPaperTrading,
  onSelectIndianBroker,
  onPrimaryBrokerChanged,
  onOpenCoinDcxConnect,
  onClose,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [hubMode, setHubMode] = useState<'trading' | 'data'>('trading');
  const [activeFilter, setActiveFilter] = useState<UnifiedBrokerFilter>('all');
  const [mobilePrimaryOverride, setMobilePrimaryOverride] = useState<IndianBrokerId | null>(null);
  const [mobileDataFeedBusy, setMobileDataFeedBusy] = useState<IndianBrokerId | null>(null);
  const [mobileDataFeedMsg, setMobileDataFeedMsg] = useState<string | null>(null);
  const [previewBrokerId, setPreviewBrokerId] = useState<UnifiedBrokerId | null>(null);
  const [previewTab, setPreviewTab] = useState<'connect' | 'terms'>('connect');
  const [whereOpen, setWhereOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestInput, setRequestInput] = useState('');
  const [requestedBrokers, setRequestedBrokers] = useState<string[]>(() => loadRequestedBrokers());
  const [requestAck, setRequestAck] = useState<string | null>(null);

  // Mobile Delta Exchange Live Connect state (enabled only when allowCoinDcxRealTrading === true)
  const [deltaConnectOpen, setDeltaConnectOpen] = useState(false);
  const [deltaTab, setDeltaTab] = useState<'connect' | 'terms'>('connect');
  const [deltaWhereOpen, setDeltaWhereOpen] = useState(false);
  const [deltaStatus, setDeltaStatus] = useState<DeltaLiveStatus | null>(null);
  const [deltaEnv, setDeltaEnv] = useState<DeltaEnvironment>('india');
  const [deltaApiKey, setDeltaApiKey] = useState('');
  const [deltaApiSecret, setDeltaApiSecret] = useState('');
  const [deltaLeverage, setDeltaLeverage] = useState('5');
  const [deltaBusy, setDeltaBusy] = useState(false);
  const [deltaFeedback, setDeltaFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const resolveFreshWorkerContext = async (): Promise<{ baseUrl: string; token: string | null }> => {
    const cs = sharedCloudSyncClient.getState();
    const baseUrl = (workerUrl || cs.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
    const freshToken =
      cs.token || cs.refreshToken
        ? await sharedCloudSyncClient.ensureFreshAccessToken()
        : authToken ?? null;
    return {
      baseUrl,
      token: freshToken ?? authToken ?? cs.token ?? null,
    };
  };

  const sheetSwipe = useSheetSwipeDismiss(
    () => onClose(),
    {
      resetKey: `mobile-broker-hub:${open}:${previewBrokerId ?? (deltaConnectOpen ? 'delta' : 'root')}`,
      onWillDismiss: () => triggerMobileHaptic('light', hapticsEnabled),
    },
  );

  useEffect(() => {
    if (!open) return;
    setPreviewBrokerId(null);
    setPreviewTab('connect');
    setWhereOpen(false);
    setDeltaConnectOpen(false);
    setDeltaTab('connect');
    setDeltaWhereOpen(false);
    setDeltaApiKey('');
    setDeltaApiSecret('');
    setDeltaFeedback(null);
    setCompareOpen(false);
    setRequestOpen(false);
    setRequestAck(null);
    setHubMode('trading');
    setMobilePrimaryOverride(null);
    setMobileDataFeedMsg(null);

    if (!allowCoinDcxRealTrading) return;
    let active = true;
    void resolveFreshWorkerContext().then(async ({ baseUrl, token }) => {
      if (!active || !baseUrl || !token) return;
      const st = await fetchDeltaLiveStatus(baseUrl, token);
      if (!active || !st) return;
      setDeltaStatus(st);
      if (st.environment) setDeltaEnv(st.environment);
      if (st.defaultLeverage) setDeltaLeverage(String(st.defaultLeverage));
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, allowCoinDcxRealTrading, workerUrl, authToken]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deltaConnectOpen) setDeltaConnectOpen(false);
        else if (previewBrokerId) setPreviewBrokerId(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, deltaConnectOpen, previewBrokerId, onClose]);

  const filteredBrokers = useMemo(
    () =>
      filterUnifiedBrokers({
        query: searchQuery,
        filter: activeFilter,
        activeSymbol,
        activeProvider,
      }),
    [searchQuery, activeFilter, activeSymbol, activeProvider],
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

  if (!open) return null;

  const previewBroker = getUnifiedBrokerById(previewBrokerId);
  const deltaMeta = getUnifiedBrokerById('delta');

  const isBrokerConnected = (broker: UnifiedBrokerCatalogItem): boolean => {
    if (broker.id === 'coindcx') {
      return Boolean(allowCoinDcxRealTrading && coinDcxLiveStatus?.connected);
    }
    if (broker.id === 'delta') {
      return Boolean(allowCoinDcxRealTrading && deltaStatus?.connected);
    }
    if (broker.cloudIndianBrokerId) {
      return Boolean(brokerConnections.find((c) => c.brokerId === broker.cloudIndianBrokerId)?.connected);
    }
    return false;
  };

  const handleCardTap = (broker: UnifiedBrokerCatalogItem) => {
    triggerMobileHaptic('light', hapticsEnabled);
    const badge = getBrokerStatusBadge(broker, 'mobile', { allowCoinDcxRealTrading });

    if (broker.id === 'coindcx' && badge === 'LIVE' && onOpenCoinDcxConnect) {
      onClose();
      onOpenCoinDcxConnect();
      return;
    }
    if (broker.id === 'delta' && badge === 'LIVE' && allowCoinDcxRealTrading) {
      setDeltaConnectOpen(true);
      setDeltaTab('connect');
      setDeltaWhereOpen(false);
      setDeltaFeedback(null);
      return;
    }
    if (broker.cloudIndianBrokerId && (badge === 'DATA' || badge === 'LIVE')) {
      onClose();
      onSelectIndianBroker(broker.cloudIndianBrokerId);
      return;
    }
    // SOON / Play-restricted broker -> open honest Vela preview card
    setPreviewBrokerId(broker.id);
    setPreviewTab('connect');
    setWhereOpen(false);
  };

  const handleDeltaConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowCoinDcxRealTrading || deltaBusy) return;
    const cleanKey = deltaApiKey.trim();
    const cleanSecret = deltaApiSecret.trim();
    if (!cleanKey || !cleanSecret) {
      setDeltaFeedback({ ok: false, text: 'Enter both Delta Exchange API Key and API Secret.' });
      return;
    }
    setDeltaBusy(true);
    setDeltaFeedback(null);
    try {
      // Tier-2 Device Integrity Gate (block live API credential vaulting on rooted/hooked/debugged devices)
      const integrity = await getNativeDeviceIntegrityStatus();
      if (integrity && (!integrity.ok || integrity.liveTradingBlocked)) {
        const why = (integrity.reasons || []).map(formatIntegrityReasonLabel).join(', ') || 'device integrity check failed';
        setDeltaFeedback({ ok: false, text: `Live trading blocked on this device (${why}).` });
        return;
      }
      // Tier-1 Biometric / Device PIN confirmation
      const bioStatus = await getNativeBiometricStatus();
      if (bioStatus?.available) {
        const bioRes = await authenticateNativeBiometric({
          title: 'Confirm Delta Exchange API Connection',
          subtitle: 'Verify your identity to store encrypted live API keys.',
        });
        if (!bioRes.authenticated) {
          setDeltaFeedback({ ok: false, text: bioRes.errorMessage || 'Biometric verification cancelled.' });
          return;
        }
      }
      const { baseUrl, token } = await resolveFreshWorkerContext();
      if (!token) {
        setDeltaFeedback({ ok: false, text: 'Sign in to Insiderview Cloud Sync first to store Delta API keys.' });
        return;
      }
      const levNum = Math.min(100, Math.max(1, Math.round(Number(deltaLeverage) || 5)));
      const res = await connectDeltaExchangeApi(baseUrl, token, {
        apiKey: cleanKey,
        apiSecret: cleanSecret,
        environment: deltaEnv,
        defaultLeverage: levNum,
      });
      if (!res.ok) {
        setDeltaFeedback({ ok: false, text: res.error || 'Delta Exchange API verification failed.' });
        return;
      }
      if (res.status) setDeltaStatus(res.status);
      setDeltaApiKey('');
      setDeltaApiSecret('');
      setDeltaFeedback({
        ok: true,
        text: res.message || `Delta Exchange (${deltaEnv === 'india' ? 'India' : 'Global'}) connected & encrypted.`,
      });
    } finally {
      setDeltaBusy(false);
    }
  };

  const handleDeltaDisconnect = async () => {
    if (deltaBusy) return;
    setDeltaBusy(true);
    setDeltaFeedback(null);
    try {
      const bioStatus = await getNativeBiometricStatus();
      if (bioStatus?.available) {
        const bioRes = await authenticateNativeBiometric({
          title: 'Disconnect Delta Exchange API',
          subtitle: 'Verify your identity to wipe encrypted live API keys.',
        });
        if (!bioRes.authenticated) {
          setDeltaFeedback({ ok: false, text: bioRes.errorMessage || 'Biometric verification cancelled.' });
          return;
        }
      }
      const { baseUrl, token } = await resolveFreshWorkerContext();
      if (!token) return;
      const res = await disconnectDeltaExchangeApi(baseUrl, token);
      if (res.ok) {
        setDeltaStatus(null);
        setDeltaFeedback({ ok: true, text: 'Delta Exchange API keys wiped from cloud vault.' });
      } else {
        setDeltaFeedback({ ok: false, text: res.error || 'Disconnect failed.' });
      }
    } finally {
      setDeltaBusy(false);
    }
  };

  const syncBrokerRequestToCloud = (brokerName: string) => {
    void resolveFreshWorkerContext().then(({ baseUrl, token }) => {
      if (!baseUrl) return;
      void submitBrokerIntegrationRequest(
        baseUrl,
        { brokerName, platform: 'mobile' },
        token,
      ).then((res) => {
        if (res.ok && res.message) {
          setRequestAck(res.message);
        }
      });
    });
  };

  const handleVoteBroker = (id: string, label: string) => {
    const next = saveRequestedBroker(id);
    setRequestedBrokers(next);
    setRequestAck(`${label} added to priority roadmap.`);
    syncBrokerRequestToCloud(label);
  };

  const handleCustomRequest = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = requestInput.trim();
    if (!clean) return;
    const next = saveRequestedBroker(clean);
    setRequestedBrokers(next);
    setRequestInput('');
    setRequestAck(`Requested "${clean}" for upcoming integration.`);
    syncBrokerRequestToCloud(clean);
  };

  const pills: Array<{ id: UnifiedBrokerFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'indian', label: 'Indian' },
    { id: 'crypto', label: 'Crypto' },
    { id: 'forex', label: 'Forex & CFDs' },
  ];

  return (
    <div
      data-testid="mobile-broker-hub-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Trade with your broker"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 98,
        backgroundColor: 'rgba(2, 6, 15, 0.78)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        className="iv-sheet-enter"
        onClick={(e) => e.stopPropagation()}
        {...sheetSwipe.containerTouchHandlers}
        style={{
          width: '100%',
          maxWidth: 520,
          maxHeight: '90dvh',
          backgroundColor: P.surface,
          borderTop: `1px solid ${P.borderStrong}`,
          borderRadius: '18px 18px 0 0',
          padding: '6px 14px calc(18px + env(safe-area-inset-bottom, 0px))',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          overflow: 'hidden',
          boxShadow: '0 -18px 46px rgba(0,0,0,0.6)',
          ...sheetSwipe.dragStyle,
        }}
      >
        {/* Drag Handle */}
        <div
          {...sheetSwipe.handleTouchHandlers}
          style={{ padding: '4px 0 2px', cursor: 'grab', touchAction: 'none', flexShrink: 0 }}
        >
          <div
            aria-hidden="true"
            style={{
              width: 38,
              height: 4,
              borderRadius: 999,
              backgroundColor: P.borderStrong,
              margin: '0 auto',
            }}
          />
        </div>

        {/* Inline Mobile Delta Exchange Connect View (Direct APK / Non-Play Build Only) */}
        {deltaConnectOpen && allowCoinDcxRealTrading && deltaMeta ? (
          <div
            data-testid="mobile-delta-connect-view"
            style={{ display: 'flex', flexDirection: 'column', gap: 11, overflowY: 'auto', flex: 1 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="mobile-delta-back-btn"
                  aria-label="Back to brokers"
                  onClick={() => setDeltaConnectOpen(false)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={15} />
                </button>
                <span
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 9,
                    backgroundColor: `${deltaMeta.accentColor}22`,
                    border: `1px solid ${deltaMeta.accentColor}66`,
                    color: deltaMeta.accentColor,
                    display: 'grid',
                    placeItems: 'center',
                    fontSize: 12,
                    fontWeight: 900,
                  }}
                >
                  {deltaMeta.monogram}
                </span>
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: P.textStrong }}>
                    {deltaMeta.name}
                  </div>
                  <div style={{ fontSize: 10.5, color: deltaStatus?.connected ? P.green : P.muted, fontWeight: 600 }}>
                    {deltaStatus?.connected
                      ? `Connected · ${deltaStatus.maskedKey || 'Verified'} (${deltaStatus.environment === 'global' ? 'Global' : 'India'})`
                      : `${deltaMeta.apiLabel} · HMAC-SHA256`}
                  </div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close Broker Hub"
                onClick={onClose}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Connect | Terms & Fees Tabs */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 4,
                padding: 3,
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              <button
                type="button"
                data-testid="mobile-delta-tab-connect"
                onClick={() => setDeltaTab('connect')}
                style={{
                  padding: '7px 8px',
                  borderRadius: 8,
                  border: deltaTab === 'connect' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                  backgroundColor: deltaTab === 'connect' ? P.surfaceAlt : 'transparent',
                  color: deltaTab === 'connect' ? P.textStrong : P.muted,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Connect
              </button>
              <button
                type="button"
                data-testid="mobile-delta-tab-terms"
                onClick={() => setDeltaTab('terms')}
                style={{
                  padding: '7px 8px',
                  borderRadius: 8,
                  border: deltaTab === 'terms' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                  backgroundColor: deltaTab === 'terms' ? P.surfaceAlt : 'transparent',
                  color: deltaTab === 'terms' ? P.textStrong : P.muted,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Terms &amp; Fees
              </button>
            </div>

            {deltaTab === 'terms' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: P.text }}>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    Brokerage &amp; Fees
                  </div>
                  <div>{deltaMeta.termsAndFees.brokerageSummary}</div>
                </div>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    Markets &amp; Session
                  </div>
                  <div>{deltaMeta.termsAndFees.segments}</div>
                  <div style={{ fontSize: 11, color: P.muted, marginTop: 4 }}>{deltaMeta.termsAndFees.sessionPolicy}</div>
                </div>
                <div
                  style={{
                    padding: 11,
                    borderRadius: 10,
                    backgroundColor: 'rgba(245,158,11,0.12)',
                    border: '1px solid rgba(245,158,11,0.35)',
                    color: '#FCD34D',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  {deltaMeta.termsAndFees.riskNotice}
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => void handleDeltaConnect(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    padding: '9px 10px',
                    borderRadius: 10,
                    backgroundColor: 'rgba(14,165,233,0.1)',
                    border: '1px solid rgba(14,165,233,0.35)',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    fontSize: 11,
                    color: P.text,
                    lineHeight: 1.45,
                  }}
                >
                  <ShieldAlert size={15} color="#0EA5E9" style={{ flexShrink: 0, marginTop: 1 }} />
                  <div>
                    Enable <strong>Read + Trading</strong> only on Delta Exchange API Keys. Keep <strong>Withdrawals OFF</strong>. Keys are stored per-user AES-256-GCM encrypted.
                  </div>
                </div>

                {/* Environment Toggle */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  {(['india', 'global'] as const).map((envKey) => {
                    const active = deltaEnv === envKey;
                    return (
                      <button
                        key={envKey}
                        type="button"
                        data-testid={`mobile-delta-env-${envKey}`}
                        onClick={() => setDeltaEnv(envKey)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 8,
                          border: `1px solid ${active ? deltaMeta.accentColor : P.borderStrong}`,
                          backgroundColor: active ? `${deltaMeta.accentColor}20` : P.inputBg,
                          color: active ? deltaMeta.accentColor : P.text,
                          fontSize: 11.5,
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        {envKey === 'india' ? 'Delta India (INR)' : 'Delta Global (USD)'}
                      </button>
                    );
                  })}
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>Delta API Key</span>
                  <input
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="mobile-delta-api-key"
                    placeholder="Paste Delta Exchange API Key"
                    value={deltaApiKey}
                    onChange={(e) => setDeltaApiKey(e.target.value)}
                    style={{
                      padding: '9px 10px',
                      borderRadius: 9,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.inputBg,
                      color: P.textStrong,
                      fontSize: 12.5,
                    }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>Delta API Secret</span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="mobile-delta-api-secret"
                    placeholder="Paste Delta Exchange API Secret"
                    value={deltaApiSecret}
                    onChange={(e) => setDeltaApiSecret(e.target.value)}
                    style={{
                      padding: '9px 10px',
                      borderRadius: 9,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.inputBg,
                      color: P.textStrong,
                      fontSize: 12.5,
                    }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>Default Leverage (1x – 100x)</span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    data-testid="mobile-delta-leverage"
                    value={deltaLeverage}
                    onChange={(e) => setDeltaLeverage(e.target.value)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 9,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.inputBg,
                      color: P.textStrong,
                      fontSize: 12.5,
                    }}
                  />
                </label>

                {/* Collapsible Where do I find my key? */}
                <div
                  style={{
                    borderRadius: 9,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    data-testid="mobile-delta-where-key-btn"
                    onClick={() => setDeltaWhereOpen((v) => !v)}
                    style={{
                      width: '100%',
                      padding: '9px 11px',
                      background: 'transparent',
                      border: 'none',
                      color: P.textStrong,
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <span>Where do I find my key?</span>
                    {deltaWhereOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  {deltaWhereOpen && (
                    <div style={{ padding: '0 11px 10px', fontSize: 11, color: P.muted, lineHeight: 1.5 }}>
                      <ol style={{ margin: 0, paddingLeft: 16 }}>
                        {deltaMeta.whereToFindKeySteps.map((s, idx) => (
                          <li key={idx} style={{ marginBottom: 3 }}>
                            {s}
                          </li>
                        ))}
                      </ol>
                      <button
                        type="button"
                        onClick={() => void openNativeExternalBrowser(deltaMeta.portalUrl)}
                        style={{
                          marginTop: 6,
                          background: 'transparent',
                          border: 'none',
                          color: deltaMeta.accentColor,
                          fontSize: 11.5,
                          fontWeight: 700,
                          padding: 0,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          cursor: 'pointer',
                        }}
                      >
                        <ExternalLink size={12} />
                        <span>{deltaMeta.portalLabel}</span>
                      </button>
                    </div>
                  )}
                </div>

                {deltaFeedback && (
                  <div
                    data-testid="mobile-delta-feedback"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 9,
                      backgroundColor: deltaFeedback.ok ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)',
                      border: `1px solid ${deltaFeedback.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
                      color: deltaFeedback.ok ? P.green : P.red,
                      fontSize: 11.5,
                      fontWeight: 700,
                    }}
                  >
                    {deltaFeedback.text}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="submit"
                    data-testid="mobile-delta-connect-btn"
                    disabled={deltaBusy}
                    style={{
                      flex: 1,
                      padding: '10px 14px',
                      borderRadius: 10,
                      border: 'none',
                      backgroundColor: deltaMeta.accentColor,
                      color: '#FFFFFF',
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: deltaBusy ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                    }}
                  >
                    <KeyRound size={14} />
                    <span>
                      {deltaBusy
                        ? 'Verifying with Delta...'
                        : deltaStatus?.connected
                          ? 'Update & Re-Verify Delta Keys'
                          : 'Verify & Connect Delta Exchange'}
                    </span>
                  </button>
                  {deltaStatus?.connected && (
                    <button
                      type="button"
                      data-testid="mobile-delta-disconnect-btn"
                      disabled={deltaBusy}
                      onClick={() => void handleDeltaDisconnect()}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        border: '1px solid rgba(239,68,68,0.45)',
                        backgroundColor: 'rgba(239,68,68,0.12)',
                        color: P.red,
                        fontSize: 12,
                        fontWeight: 800,
                        cursor: deltaBusy ? 'wait' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <Trash2 size={14} />
                      Wipe
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>
        ) : previewBroker ? (
          <div
            data-testid="mobile-broker-hub-preview"
            style={{ display: 'flex', flexDirection: 'column', gap: 11, overflowY: 'auto', flex: 1 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="mobile-broker-hub-preview-back"
                  aria-label="Back to brokers"
                  onClick={() => setPreviewBrokerId(null)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={15} />
                </button>
                <span
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 9,
                    backgroundColor: `${previewBroker.accentColor}22`,
                    border: `1px solid ${previewBroker.accentColor}66`,
                    color: previewBroker.accentColor,
                    display: 'grid',
                    placeItems: 'center',
                    fontSize: 12,
                    fontWeight: 900,
                  }}
                >
                  {previewBroker.monogram}
                </span>
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: P.textStrong }}>{previewBroker.name}</div>
                  <div style={{ fontSize: 10.5, color: P.muted }}>{previewBroker.apiLabel}</div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close Broker Hub"
                onClick={onClose}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Connect | Terms & Fees Pill Tabs */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 4,
                padding: 3,
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              <button
                type="button"
                data-testid="mobile-preview-tab-connect"
                onClick={() => setPreviewTab('connect')}
                style={{
                  padding: '7px 8px',
                  borderRadius: 8,
                  border: previewTab === 'connect' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                  backgroundColor: previewTab === 'connect' ? P.surfaceAlt : 'transparent',
                  color: previewTab === 'connect' ? P.textStrong : P.muted,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Connect
              </button>
              <button
                type="button"
                data-testid="mobile-preview-tab-terms"
                onClick={() => setPreviewTab('terms')}
                style={{
                  padding: '7px 8px',
                  borderRadius: 8,
                  border: previewTab === 'terms' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                  backgroundColor: previewTab === 'terms' ? P.surfaceAlt : 'transparent',
                  color: previewTab === 'terms' ? P.textStrong : P.muted,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Terms &amp; Fees
              </button>
            </div>

            {previewTab === 'terms' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: P.text }}>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    Brokerage &amp; Fees
                  </div>
                  <div>{previewBroker.termsAndFees.brokerageSummary}</div>
                </div>
                <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                    Markets &amp; Session
                  </div>
                  <div>{previewBroker.termsAndFees.segments}</div>
                  <div style={{ fontSize: 11, color: P.muted, marginTop: 4 }}>{previewBroker.termsAndFees.sessionPolicy}</div>
                </div>
                <div
                  style={{
                    padding: 11,
                    borderRadius: 10,
                    backgroundColor: 'rgba(245,158,11,0.12)',
                    border: '1px solid rgba(245,158,11,0.35)',
                    color: '#FCD34D',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  {previewBroker.termsAndFees.riskNotice}
                </div>
              </div>
            ) : (
              <>
                <div
                  style={{
                    padding: 12,
                    borderRadius: 11,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.border}`,
                    fontSize: 12,
                    color: P.text,
                    lineHeight: 1.5,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, marginBottom: 4 }}>
                    <Sparkles size={14} color={previewBroker.accentColor} />
                    <span>
                      {(previewBroker.id === 'coindcx' || previewBroker.id === 'delta') && !allowCoinDcxRealTrading
                        ? 'Google Play Build — Simulated Paper Only'
                        : `${previewBroker.name} (${previewBroker.apiLabel}) — Coming Soon`}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: P.muted }}>
                    {(previewBroker.id === 'coindcx' || previewBroker.id === 'delta') && !allowCoinDcxRealTrading
                      ? 'Real-money crypto execution is disabled on Google Play builds. Practice risk-free in Paper Trading or use Insiderview Desktop / Direct APK.'
                      : previewBroker.id === 'mt5'
                        ? 'MetaTrader 5 (Exness Bridge) live trading is currently live on Insiderview Desktop. Mobile bridge support is on the roadmap.'
                        : previewBroker.permissionNote}
                  </div>
                </div>

                {/* Where do I find my key? Accordion */}
                <div
                  style={{
                    borderRadius: 9,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setWhereOpen((v) => !v)}
                    style={{
                      width: '100%',
                      padding: '9px 11px',
                      background: 'transparent',
                      border: 'none',
                      color: P.textStrong,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <span>Where do I find my key?</span>
                    {whereOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  {whereOpen && (
                    <div style={{ padding: '0 11px 10px', fontSize: 11, color: P.muted, lineHeight: 1.5 }}>
                      <ol style={{ margin: 0, paddingLeft: 16 }}>
                        {previewBroker.whereToFindKeySteps.map((s, idx) => (
                          <li key={idx} style={{ marginBottom: 3 }}>
                            {s}
                          </li>
                        ))}
                      </ol>
                      <button
                        type="button"
                        onClick={() => void openNativeExternalBrowser(previewBroker.portalUrl)}
                        style={{
                          marginTop: 6,
                          background: 'transparent',
                          border: 'none',
                          color: previewBroker.accentColor,
                          fontSize: 11.5,
                          fontWeight: 700,
                          padding: 0,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          cursor: 'pointer',
                        }}
                      >
                        <ExternalLink size={12} />
                        <span>{previewBroker.portalLabel}</span>
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="mobile-broker-hub-request-priority-btn"
                  onClick={() => handleVoteBroker(previewBroker.id, previewBroker.name)}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: 'none',
                    backgroundColor: requestedBrokers.includes(previewBroker.id)
                      ? 'rgba(16,185,129,0.18)'
                      : previewBroker.accentColor,
                    color: requestedBrokers.includes(previewBroker.id) ? P.green : '#FFFFFF',
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  {requestedBrokers.includes(previewBroker.id)
                    ? `Priority Requested for ${previewBroker.name} ✓`
                    : `Request ${previewBroker.name} Priority Access`}
                </button>
                {requestAck && (
                  <div style={{ fontSize: 11, color: P.green, fontWeight: 700, textAlign: 'center' }}>{requestAck}</div>
                )}
              </>
            )}
          </div>
        ) : (
          /* Root Hub View — Vela + HeatCharting Hybrid */
          <>
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexShrink: 0 }}>
              <div>
                <div style={{ fontSize: 15.5, fontWeight: 900, color: P.textStrong }}>Trade with your broker</div>
                <div style={{ fontSize: 10.5, color: P.muted }}>
                  {UNIFIED_BROKER_CATALOG.length} Brokers + Paper Simulator · Encrypted Vault
                </div>
              </div>
              <button
                type="button"
                data-testid="mobile-broker-hub-close-btn"
                aria-label="Close Broker Hub"
                onClick={onClose}
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 9,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  color: P.muted,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={16} />
              </button>
            </div>

            {/* Dual-Role Status Strip + Live Trading / Data Feeds Switcher */}
            <div
              data-testid="mobile-broker-hub-dual-status-strip"
              style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 4,
                  padding: 3,
                  borderRadius: 10,
                  backgroundColor: P.inputBg,
                  border: `1px solid ${P.border}`,
                }}
              >
                <button
                  type="button"
                  data-testid="mobile-broker-hub-tab-trading"
                  onClick={() => setHubMode('trading')}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 8,
                    border: hubMode === 'trading' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                    backgroundColor: hubMode === 'trading' ? P.surfaceAlt : 'transparent',
                    color: hubMode === 'trading' ? P.textStrong : P.muted,
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                  }}
                >
                  <Activity size={12} />
                  <span>Live Trading</span>
                </button>
                <button
                  type="button"
                  data-testid="mobile-broker-hub-tab-data"
                  onClick={() => setHubMode('data')}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 8,
                    border: hubMode === 'data' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                    backgroundColor: hubMode === 'data' ? P.surfaceAlt : 'transparent',
                    color: hubMode === 'data' ? P.textStrong : P.muted,
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                  }}
                >
                  <Database size={12} />
                  <span>Data Feeds</span>
                </button>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 10, color: P.muted }}>
                <span
                  style={{
                    padding: '3px 8px',
                    borderRadius: 999,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.border}`,
                  }}
                >
                  Execution:{' '}
                  <strong style={{ color: P.green }}>
                    {allowCoinDcxRealTrading && coinDcxLiveStatus?.connected
                      ? 'CoinDCX Live'
                      : allowCoinDcxRealTrading && deltaStatus?.connected
                        ? 'Delta Live'
                        : 'Paper / BYO'}
                  </strong>
                </span>
                <span
                  style={{
                    padding: '3px 8px',
                    borderRadius: 999,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.border}`,
                  }}
                >
                  Chart Data:{' '}
                  <strong style={{ color: P.accentText }}>
                    {(() => {
                      const activePrimary =
                        (mobilePrimaryOverride &&
                          brokerConnections.find((c) => c.brokerId === mobilePrimaryOverride && c.connected)) ||
                        brokerConnections.find((c) => c.connected && c.isPrimary);
                      return activePrimary ? `${activePrimary.shortName} (NSE)` : 'Insiderview Cloud';
                    })()}
                  </strong>
                </span>
              </div>
            </div>

            {hubMode === 'trading' && (
              <>
                {/* Search Input */}
                <div style={{ position: 'relative', flexShrink: 0 }}>
                  <Search
                    size={14}
                    color={P.muted}
                    style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
                  />
                  <input
                    type="text"
                    data-testid="mobile-broker-hub-search"
                    aria-label="Search brokers and exchanges"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search brokers and exchanges"
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: '8px 30px 8px 32px',
                      borderRadius: 10,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.inputBg,
                      color: P.textStrong,
                      fontSize: 12.5,
                      outline: 'none',
                    }}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setSearchQuery('')}
                      style={{
                        position: 'absolute',
                        right: 8,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        background: 'transparent',
                        border: 'none',
                        color: P.muted,
                        cursor: 'pointer',
                        padding: 2,
                        display: 'grid',
                        placeItems: 'center',
                      }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                {/* Filter Pills */}
                <div
                  style={{
                    display: 'flex',
                    gap: 6,
                    overflowX: 'auto',
                    paddingBottom: 2,
                    flexShrink: 0,
                  }}
                >
                  {pills.map((pill) => {
                    const selected = activeFilter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        data-testid={`mobile-broker-filter-${pill.id}`}
                        onClick={() => setActiveFilter(pill.id)}
                        style={{
                          padding: '5px 11px',
                          borderRadius: 999,
                          border: `1px solid ${selected ? P.textStrong : P.border}`,
                          backgroundColor: selected ? P.textStrong : P.inputBg,
                          color: selected ? P.bg : P.muted,
                          fontSize: 11,
                          fontWeight: 800,
                          whiteSpace: 'nowrap',
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        {pill.label}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {/* Scrollable Body */}
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12, paddingRight: 2 }}>
              {hubMode === 'data' ? (
                <div data-testid="mobile-broker-hub-data-feeds-view" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {mobileDataFeedMsg && (
                    <div
                      style={{
                        padding: '7px 10px',
                        borderRadius: 8,
                        backgroundColor: 'rgba(56,189,248,0.14)',
                        border: '1px solid rgba(56,189,248,0.38)',
                        color: P.accentText,
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    >
                      {mobileDataFeedMsg}
                    </div>
                  )}
                  <div style={{ fontSize: 10.5, fontWeight: 800, color: P.muted, textTransform: 'uppercase' }}>
                    Built-In Live Feeds
                  </div>
                  {BUILT_IN_DATA_FEEDS.map((feed) => (
                    <div
                      key={feed.id}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 10,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.inputBg,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 12, color: P.textStrong }}>{feed.name}</strong>
                        <span style={{ fontSize: 9, fontWeight: 800, color: P.green }}>ACTIVE</span>
                      </div>
                      <span style={{ fontSize: 10.5, color: feed.accentColor, fontWeight: 700 }}>{feed.markets}</span>
                      <span style={{ fontSize: 10.5, color: P.muted }}>{feed.capability}</span>
                    </div>
                  ))}
                  <div style={{ fontSize: 10.5, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginTop: 4 }}>
                    Personal NSE Broker Data Feeds
                  </div>
                  {UNIFIED_BROKER_CATALOG.filter((b) => Boolean(b.cloudIndianBrokerId)).map((broker) => {
                    const indId = broker.cloudIndianBrokerId!;
                    const conn = brokerConnections.find((c) => c.brokerId === indId);
                    const linked = Boolean(conn?.connected);
                    const isPrimary = Boolean(
                      linked && (mobilePrimaryOverride ? mobilePrimaryOverride === indId : conn?.isPrimary),
                    );
                    return (
                      <div
                        key={broker.id}
                        data-testid={`mobile-data-feed-broker-${broker.id}`}
                        style={{
                          padding: '9px 11px',
                          borderRadius: 10,
                          border: `1px solid ${isPrimary ? P.accent : P.border}`,
                          backgroundColor: P.inputBg,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12, fontWeight: 800, color: P.textStrong }}>{broker.name}</div>
                          <div style={{ fontSize: 10, color: P.muted }}>
                            {isPrimary ? 'Active Primary NSE Feed' : linked ? 'Connected' : broker.apiLabel}
                          </div>
                        </div>
                        {isPrimary ? (
                          <span style={{ fontSize: 9.5, fontWeight: 800, color: P.accentText }}>PRIMARY</span>
                        ) : linked ? (
                          <button
                            type="button"
                            disabled={mobileDataFeedBusy === indId}
                            onClick={async () => {
                              setMobileDataFeedBusy(indId);
                              try {
                                const { baseUrl, token } = await resolveFreshWorkerContext();
                                if (!token) return;
                                const res = await setPrimaryBrokerAccount(baseUrl, token, indId);
                                if (res.ok) {
                                  setMobilePrimaryOverride(indId);
                                  onPrimaryBrokerChanged?.(indId);
                                  setMobileDataFeedMsg(`${broker.name} set as Primary NSE Chart Data Feed.`);
                                }
                              } finally {
                                setMobileDataFeedBusy(null);
                              }
                            }}
                            style={{
                              padding: '5px 8px',
                              borderRadius: 7,
                              border: `1px solid ${P.borderStrong}`,
                              backgroundColor: P.surfaceAlt,
                              color: P.textStrong,
                              fontSize: 10.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            Use for Data
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onSelectIndianBroker(indId);
                            }}
                            style={{
                              padding: '5px 8px',
                              borderRadius: 7,
                              border: `1px solid ${P.border}`,
                              backgroundColor: 'transparent',
                              color: P.muted,
                              fontSize: 10.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            Connect
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <>
                  {/* Paper Trading Featured Banner */}
              <div
                data-testid="mobile-broker-hub-paper-banner"
                style={{
                  padding: '10px 11px',
                  borderRadius: 12,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                  <div
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 9,
                      background: 'linear-gradient(135deg, #2962FF, #38BDF8)',
                      color: '#FFFFFF',
                      display: 'grid',
                      placeItems: 'center',
                      fontWeight: 900,
                      fontSize: 12,
                      flexShrink: 0,
                    }}
                  >
                    Pa
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>Paper Trading</span>
                      <span
                        style={{
                          fontSize: 9,
                          fontWeight: 800,
                          padding: '1px 5px',
                          borderRadius: 4,
                          backgroundColor: 'rgba(16,185,129,0.16)',
                          color: P.green,
                        }}
                      >
                        LIVE
                      </span>
                    </div>
                    <div style={{ fontSize: 10.5, color: P.muted, marginTop: 1 }}>
                      {PAPER_TRADING_BANNER.ctaLabel} · 4 isolated wallets
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="mobile-broker-hub-paper-btn"
                  onClick={() => {
                    onClose();
                    onSelectPaperTrading?.();
                  }}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.textStrong,
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  Practice free
                </button>
              </div>

              {/* Grouped Broker Grids */}
              {filteredBrokers.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', fontSize: 12, color: P.muted }}>
                  No brokers match &ldquo;{searchQuery}&rdquo;.
                </div>
              ) : (
                BROKER_CATEGORY_META.map((cat) => {
                  const items = groupedBrokers[cat.id];
                  if (items.length === 0) return null;
                  return (
                    <div key={cat.id} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                      <div
                        style={{
                          fontSize: 10.5,
                          fontWeight: 800,
                          color: P.muted,
                          textTransform: 'uppercase',
                          letterSpacing: '0.05em',
                        }}
                      >
                        {cat.label} ({items.length})
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                        {items.map((broker) => {
                          const badge = getBrokerStatusBadge(broker, 'mobile', { allowCoinDcxRealTrading });
                          const linked = isBrokerConnected(broker);
                          const badgeColors = getMobileBadgeColors(badge, linked, P);
                          return (
                            <button
                              key={broker.id}
                              type="button"
                              data-testid={`mobile-hub-broker-card-${broker.id}`}
                              onClick={() => handleCardTap(broker)}
                              style={{
                                padding: '10px 9px',
                                borderRadius: 12,
                                border: `1px solid ${linked ? broker.accentColor : P.border}`,
                                backgroundColor: linked ? `${broker.accentColor}16` : P.inputBg,
                                color: P.textStrong,
                                textAlign: 'center',
                                cursor: 'pointer',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                gap: 5,
                                position: 'relative',
                                opacity: badge === 'SOON' ? 0.86 : 1,
                              }}
                            >
                              <span
                                data-testid={`mobile-hub-badge-${broker.id}`}
                                style={{
                                  position: 'absolute',
                                  top: 7,
                                  left: 7,
                                  fontSize: 8.5,
                                  fontWeight: 800,
                                  padding: '1px 5px',
                                  borderRadius: 4,
                                  backgroundColor: badgeColors.bg,
                                  border: `1px solid ${badgeColors.border}`,
                                  color: badgeColors.color,
                                }}
                              >
                                {badgeColors.label}
                              </span>
                              <span
                                style={{
                                  width: 32,
                                  height: 32,
                                  marginTop: 11,
                                  borderRadius: 9,
                                  backgroundColor: `${broker.accentColor}22`,
                                  border: `1px solid ${broker.accentColor}55`,
                                  color: broker.accentColor,
                                  display: 'grid',
                                  placeItems: 'center',
                                  fontWeight: 900,
                                  fontSize: 12,
                                }}
                              >
                                {broker.monogram}
                              </span>
                              <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>{broker.name}</div>
                              <div style={{ fontSize: 10, color: linked ? P.green : P.muted, fontWeight: linked ? 700 : 500 }}>
                                {linked ? 'Connected' : broker.apiLabel}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
                </>
              )}
            </div>

            {/* Instant Docked Compare & Request Drawers Above Footer (Works on BOTH Live Trading & Data Feeds Tabs) */}
            {compareOpen && (
              <div
                data-testid="mobile-broker-hub-compare-table"
                style={{
                  maxHeight: '190px',
                  overflowY: 'auto',
                  borderRadius: 10,
                  border: `1px solid ${P.border}`,
                  backgroundColor: P.inputBg,
                  padding: 8,
                  fontSize: 10.5,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  flexShrink: 0,
                }}
              >
                {UNIFIED_BROKER_CATALOG.map((b) => (
                  <div
                    key={b.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 8,
                      borderBottom: `1px solid ${P.border}`,
                      paddingBottom: 4,
                    }}
                  >
                    <strong style={{ color: P.textStrong }}>{b.name}</strong>
                    <span style={{ color: P.muted, textAlign: 'right' }}>{b.termsAndFees.brokerageSummary}</span>
                  </div>
                ))}
              </div>
            )}

            {requestOpen && (
              <form onSubmit={handleCustomRequest} style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <input
                  type="text"
                  data-testid="mobile-broker-hub-request-input"
                  value={requestInput}
                  onChange={(e) => setRequestInput(e.target.value)}
                  placeholder="Broker name to request..."
                  style={{
                    flex: 1,
                    padding: '7px 9px',
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    fontSize: 12,
                  }}
                />
                <button
                  type="submit"
                  data-testid="mobile-broker-hub-request-submit"
                  style={{
                    padding: '7px 11px',
                    borderRadius: 8,
                    border: 'none',
                    backgroundColor: P.accent,
                    color: '#FFFFFF',
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  Send
                </button>
              </form>
            )}
            {requestAck && (
              <div style={{ fontSize: 11, color: P.green, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                <CheckCircle2 size={12} />
                <span>{requestAck}</span>
              </div>
            )}

            {/* Footer */}
            <div
              style={{
                borderTop: `1px solid ${P.border}`,
                paddingTop: 8,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                onClick={() => setCompareOpen((v) => !v)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: P.muted,
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  cursor: 'pointer',
                }}
              >
                <Landmark size={13} />
                <span>{compareOpen ? 'Hide compare' : 'Compare fees'}</span>
              </button>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: P.muted }}>
                <ShieldCheck size={12} color={P.green} />
                <span>AES-256-GCM</span>
              </div>
              <button
                type="button"
                data-testid="mobile-broker-hub-request-toggle"
                onClick={() => setRequestOpen((v) => !v)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: P.muted,
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  cursor: 'pointer',
                }}
              >
                <Send size={13} />
                <span>Request broker</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
});

MobileBrokerHubModal.displayName = 'MobileBrokerHubModal';
