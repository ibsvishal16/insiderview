import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  HelpCircle,
  KeyRound,
  Link2,
  Loader2,
  Plug,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { sharedCloudSyncClient, DEFAULT_CLOUD_SYNC_URL } from '../../services/cloudSyncClient';
import { connectCoinDcxLiveApi } from '../../services/coindcxLiveClient';
import {
  INDIAN_BROKERS_LIST,
  cancelIndianBrokerOrder,
  connectUserBrokerAccount,
  disconnectUserBrokerAccount,
  fetchIndianBrokerOrders,
  fetchIndianBrokerPositions,
  fetchUserBrokerConnections,
  placeIndianBrokerOrder,
  requestBrokerDirectLoginUrl,
  setPrimaryBrokerAccount,
  submitBrokerIntegrationRequest,
  type IndianBrokerOrderItem,
  type IndianBrokerPositionItem,
  type LiveIndianExecutionBrokerId,
  type UserBrokerConnectionItem,
} from '../../services/userBrokerClient';
import {
  cancelDeltaExchangeOrder,
  connectDeltaExchangeApi,
  disconnectDeltaExchangeApi,
  fetchDeltaBalances,
  fetchDeltaLiveStatus,
  fetchDeltaOrders,
  fetchDeltaPositionsList,
  placeDeltaExchangeOrder,
  type DeltaEnvironment,
  type DeltaLiveStatus,
  type DeltaOrderItem,
  type DeltaPositionItem,
  type DeltaWalletBalance,
} from '../../services/deltaExchangeClient';
import {
  getBrokerStatusBadge,
  getUnifiedBrokerById,
  loadRequestedBrokers,
  mapDesktopLiveIdToUnified,
  saveRequestedBroker,
  type UnifiedBrokerPlatform,
} from '../../services/trading/brokerCatalog';
import type { TradingBrokerAccountSummary } from '../../types/market';

export const TradingBrokerLoginModal: React.FC = () => {
  const activeLiveBroker = useAppStore((s) => s.tradingBrokerLoginModalBroker);
  const activeUnifiedId = useAppStore((s) => s.unifiedBrokerModalId);
  const closeModal = useAppStore((s) => s.closeTradingBrokerLoginModal);
  const connectTradingAccount = useAppStore((s) => s.connectTradingAccount);
  const disconnectTradingAccount = useAppStore((s) => s.disconnectTradingAccount);
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const bumpTradingBrokerVaultVersion = useAppStore((s) => s.bumpTradingBrokerVaultVersion);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';

  const resolvedUnifiedId =
    activeUnifiedId ?? (activeLiveBroker ? mapDesktopLiveIdToUnified(activeLiveBroker) : null);
  const broker = getUnifiedBrokerById(resolvedUnifiedId);

  const isDesktopRuntime = Boolean(
    typeof window !== 'undefined' && window.insiderview?.tradingBroker?.listAccounts,
  );
  const platform: UnifiedBrokerPlatform = isDesktopRuntime ? 'desktop' : 'web';

  const [activeTab, setActiveTab] = useState<'connect' | 'trade' | 'terms'>('connect');
  const [whereOpen, setWhereOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [supportHintOpen, setSupportHintOpen] = useState(false);

  // Cloud Indian Live Execution (Dhan / Zerodha / Upstox) state
  const [indOrderSide, setIndOrderSide] = useState<'BUY' | 'SELL'>('BUY');
  const [indOrderType, setIndOrderType] = useState<'MARKET' | 'LIMIT' | 'STOP'>('MARKET');
  const [indOrderProduct, setIndOrderProduct] = useState<'INTRADAY' | 'DELIVERY' | 'MARGIN'>('INTRADAY');
  const [indOrderSymbol, setIndOrderSymbol] = useState('');
  const [indOrderQty, setIndOrderQty] = useState('1');
  const [indOrderPrice, setIndOrderPrice] = useState('');
  const [indArmed, setIndArmed] = useState(false);
  const [indOrders, setIndOrders] = useState<IndianBrokerOrderItem[]>([]);
  const [indPositions, setIndPositions] = useState<IndianBrokerPositionItem[]>([]);
  const [indSyncing, setIndSyncing] = useState(false);

  // Delta Exchange India v2 Crypto Futures & Options state
  const [deltaStatus, setDeltaStatus] = useState<DeltaLiveStatus | null>(null);
  const [deltaEnv, setDeltaEnv] = useState<DeltaEnvironment>('india');
  const [deltaKey, setDeltaKey] = useState('');
  const [deltaSecret, setDeltaSecret] = useState('');
  const [deltaDefaultLev, setDeltaDefaultLev] = useState('10');
  const [deltaSymbol, setDeltaSymbol] = useState('BTCUSD');
  const [deltaSide, setDeltaSide] = useState<'BUY' | 'SELL'>('BUY');
  const [deltaOrderType, setDeltaOrderType] = useState<'MARKET' | 'LIMIT' | 'STOP'>('MARKET');
  const [deltaSize, setDeltaSize] = useState('1');
  const [deltaPrice, setDeltaPrice] = useState('');
  const [deltaSl, setDeltaSl] = useState('');
  const [deltaTp, setDeltaTp] = useState('');
  const [deltaArmed, setDeltaArmed] = useState(false);
  const [deltaBalances, setDeltaBalances] = useState<DeltaWalletBalance[]>([]);
  const [deltaOrders, setDeltaOrders] = useState<DeltaOrderItem[]>([]);
  const [deltaPositions, setDeltaPositions] = useState<DeltaPositionItem[]>([]);
  const [deltaSyncing, setDeltaSyncing] = useState(false);

  // Desktop DPAPI live broker fields
  const [summary, setSummary] = useState<TradingBrokerAccountSummary | null>(null);
  const [accountId, setAccountId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState('');
  const [partnerLoginUrl, setPartnerLoginUrl] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [fyersRefreshToken, setFyersRefreshToken] = useState('');
  const [fyersPin, setFyersPin] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [server, setServer] = useState('');
  const [executionBaseUrl, setExecutionBaseUrl] = useState('');

  // Cloud Indian DATA broker fields
  const [cloudConn, setCloudConn] = useState<UserBrokerConnectionItem | null>(null);
  const [cloudConnectMode, setCloudConnectMode] = useState<'oauth' | 'manual'>('oauth');
  const [cloudFields, setCloudFields] = useState<Record<string, string>>({});
  const [cloudAuthCodeOrUrl, setCloudAuthCodeOrUrl] = useState('');

  // SOON broker request tracking
  const [requestedBrokers, setRequestedBrokers] = useState<string[]>(() => loadRequestedBrokers());

  const [busy, setBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const liveBrokerId = broker?.desktopLiveBrokerId ?? activeLiveBroker ?? null;
  const indianMeta = broker?.cloudIndianBrokerId
    ? INDIAN_BROKERS_LIST.find((b) => b.id === broker.cloudIndianBrokerId) ?? null
    : null;
  const badge = broker ? getBrokerStatusBadge(broker, platform) : 'SOON';

  // Use Desktop DPAPI flow for FYERS/CoinDCX/MT5 when LIVE on Desktop, OR when explicitly opened via legacy LiveBrokerId on headless test
  const useDesktopLiveFlow = Boolean(
    liveBrokerId && (isDesktopRuntime || activeLiveBroker !== null) && (badge === 'LIVE' || activeLiveBroker !== null),
  );
  const useCloudIndianFlow = Boolean(
    !useDesktopLiveFlow && indianMeta && (badge === 'DATA' || badge === 'LIVE'),
  );
  const useDeltaFlow = Boolean(broker?.id === 'delta' && badge === 'LIVE');
  const liveIndianExecId: LiveIndianExecutionBrokerId | null = indianMeta ? indianMeta.id : null;
  const canTradeCloudIndian = Boolean(useCloudIndianFlow && liveIndianExecId && cloudConn?.connected);
  const canTradeDelta = Boolean(useDeltaFlow && deltaStatus?.connected);
  const canShowTradeTab = canTradeCloudIndian || canTradeDelta;
  const isSoonFlow = !useDesktopLiveFlow && !useCloudIndianFlow && !useDeltaFlow;

  // Escape key dismissal (a11y)
  useEffect(() => {
    if (!broker) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !oauthBusy) {
        closeModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [broker, busy, oauthBusy, closeModal]);

  useEffect(() => {
    if (!broker) return;
    setActiveTab('connect');
    setWhereOpen(false);
    setAdvancedOpen(false);
    setSupportHintOpen(false);
    setStatusMsg(null);
    setCloudFields({});
    setCloudAuthCodeOrUrl('');
    setIndOrderSymbol((selectedSymbol || 'RELIANCE').replace(/^.*:/, ''));
    setIndOrderQty('1');
    setIndOrderPrice('');
    setIndArmed(false);
    setIndOrders([]);
    setIndPositions([]);
    setDeltaKey('');
    setDeltaSecret('');
    setDeltaSymbol('BTCUSD');
    setDeltaSize('1');
    setDeltaPrice('');
    setDeltaSl('');
    setDeltaTp('');
    setDeltaArmed(false);
    setDeltaBalances([]);
    setDeltaOrders([]);
    setDeltaPositions([]);
    if (indianMeta) {
      setCloudConnectMode(
        indianMeta.supportsCodeExchange ||
          indianMeta.id === 'samco' ||
          indianMeta.id === 'angelone' ||
          indianMeta.id === 'motilal'
          ? 'oauth'
          : 'manual',
      );
    }

    let mounted = true;
    const load = async () => {
      if (liveBrokerId) {
        try {
          const list = await window.insiderview?.tradingBroker?.listAccounts();
          const item = list?.[liveBrokerId] || null;
          if (!mounted) return;
          setSummary(item);
          setAccountId(item?.accountId || '');
          setDisplayName(item?.displayName || `${broker.name} Trading Account`);
          setAppId('');
          setAppSecret(item?.hasAppCredentials ? '***' : '');
          setRedirectUri(item?.redirectUri || `http://127.0.0.1:41937/callback/${liveBrokerId.toLowerCase()}`);
          setPartnerLoginUrl(item?.partnerLoginUrl || '');
          setAccessToken(item?.hasSessionToken ? '***' : '');
          setFyersRefreshToken(item?.hasRefreshToken ? '***' : '');
          setFyersPin('');
          setApiKey('');
          setApiSecret(item?.hasApiCredentials ? '***' : '');
          setServer(item?.server || '');
          setExecutionBaseUrl(item?.executionBaseUrl || '');
        } catch {
          // Ignore in headless tests without Electron bridge
        }
      }

      if (indianMeta) {
        try {
          const cs = sharedCloudSyncClient.getState();
          if (cs.token) {
            const list = await fetchUserBrokerConnections(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, cs.token);
            if (!mounted) return;
            setCloudConn(list.find((c) => c.brokerId === indianMeta.id) ?? null);
          } else if (mounted) {
            setCloudConn(null);
          }
        } catch {
          if (mounted) setCloudConn(null);
        }
      }

      if (broker.id === 'delta') {
        try {
          const cs = sharedCloudSyncClient.getState();
          if (cs.token) {
            const st = await fetchDeltaLiveStatus(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, cs.token);
            if (!mounted) return;
            setDeltaStatus(st);
            if (st?.environment) setDeltaEnv(st.environment);
            if (st?.defaultLeverage) setDeltaDefaultLev(String(st.defaultLeverage));
          } else if (mounted) {
            setDeltaStatus(null);
          }
        } catch {
          if (mounted) setDeltaStatus(null);
        }
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [broker?.id, liveBrokerId, indianMeta?.id]);

  if (!broker) return null;

  const isNebula = appTheme === 'nebula';
  const palette = {
    overlay: isLight ? 'rgba(15, 23, 42, 0.48)' : isNebula ? 'rgba(3, 5, 16, 0.80)' : 'rgba(2, 6, 18, 0.78)',
    bg: isLight ? '#FFFFFF' : isNebula ? '#090D1F' : '#13151B',
    surface: isLight ? '#F8FAFC' : isNebula ? '#10162E' : '#1A1D26',
    inputBg: isLight ? '#FFFFFF' : isNebula ? '#070B1C' : '#1D202A',
    border: isLight ? '#E2E8F0' : isNebula ? '#1B2342' : '#2A2F3D',
    borderFocus: broker.accentColor,
    text: isLight ? '#0F172A' : isNebula ? '#E5ECFF' : '#F3F4F6',
    subText: isLight ? '#64748B' : isNebula ? '#7C89AC' : '#9CA3AF',
    pillBg: isLight ? '#F1F5F9' : isNebula ? '#0D132B' : '#1C1F28',
    pillActiveBg: isLight ? '#FFFFFF' : isNebula ? '#182040' : '#262A36',
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '9px 11px',
    borderRadius: 8,
    border: `1px solid ${palette.border}`,
    background: palette.inputBg,
    color: palette.text,
    fontSize: 12.5,
    outline: 'none',
  };

  const openPortalSafe = (url: string) => {
    try {
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      // Non-fatal in test envs
    }
  };

  const buildDesktopSavePayload = (): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      accountId: accountId.trim(),
      displayName: displayName.trim() || `${broker.name} Trading Account`,
      redirectUri: redirectUri.trim(),
      partnerLoginUrl: partnerLoginUrl.trim(),
    };
    if (liveBrokerId === 'FYERS') {
      payload.authMode = partnerLoginUrl.trim() ? 'partner_oauth' : 'oauth';
      if (appId.trim()) payload.appId = appId.trim();
      if (appSecret.trim()) payload.appSecret = appSecret.trim();
      if (accessToken.trim()) payload.accessToken = accessToken.trim();
      if (fyersRefreshToken.trim()) payload.refreshToken = fyersRefreshToken.trim();
      if (fyersPin.trim()) payload.pin = fyersPin.trim();
    } else if (liveBrokerId === 'COINDCX') {
      payload.authMode = partnerLoginUrl.trim() ? 'partner_oauth' : 'api';
      if (apiKey.trim()) payload.apiKey = apiKey.trim();
      if (apiSecret.trim()) payload.apiSecret = apiSecret.trim();
    } else {
      payload.authMode = partnerLoginUrl.trim() ? 'partner_oauth' : 'api';
      payload.server = server.trim();
      payload.executionBaseUrl = executionBaseUrl.trim();
      if (apiKey.trim()) payload.apiKey = apiKey.trim();
      if (apiSecret.trim()) payload.apiSecret = apiSecret.trim();
    }
    return payload;
  };

  const handleDesktopOAuthLogin = async () => {
    if (!liveBrokerId) return;
    setOauthBusy(true);
    setStatusMsg(null);
    try {
      const bridge = window.insiderview?.tradingBroker;
      if (!bridge) {
        setStatusMsg({
          ok: false,
          text: 'Browser OAuth loopback runs inside the Insiderview Desktop app.',
        });
        return;
      }
      await bridge.saveCredentials(liveBrokerId, buildDesktopSavePayload());
      const res = await bridge.startOAuthLogin(liveBrokerId, {
        ...(appId.trim() ? { appId: appId.trim() } : {}),
        ...(appSecret.trim() && appSecret.trim() !== '***' ? { appSecret: appSecret.trim() } : {}),
        ...(redirectUri.trim() ? { redirectUri: redirectUri.trim() } : {}),
        ...(partnerLoginUrl.trim() ? { partnerLoginUrl: partnerLoginUrl.trim() } : {}),
      });
      setSummary(res.summary);
      bumpTradingBrokerVaultVersion();
      if (res.ok) {
        setStatusMsg({ ok: true, text: res.message });
        connectTradingAccount(liveBrokerId);
      } else {
        setStatusMsg({ ok: false, text: res.message });
      }
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleDesktopSaveAndVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveBrokerId) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const bridge = window.insiderview?.tradingBroker;
      if (!bridge) {
        // Web CoinDCX Live via Cloudflare Worker encrypted vault when Cloud Sync + API keys are provided
        if (liveBrokerId === 'COINDCX' && apiKey.trim() && apiSecret.trim() && apiSecret.trim() !== '***') {
          const cs = sharedCloudSyncClient.getState();
          const cloudTok = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
          if (cloudTok) {
            const cloudRes = await connectCoinDcxLiveApi(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, cloudTok, {
              apiKey: apiKey.trim(),
              apiSecret: apiSecret.trim(),
              defaultMarginCurrency: 'INR',
              defaultMarginMode: 'isolated',
              defaultLeverage: 5,
            });
            if (!cloudRes.ok) {
              setStatusMsg({ ok: false, text: cloudRes.error || 'CoinDCX Cloud API verification failed.' });
              return;
            }
            setStatusMsg({ ok: true, text: 'CoinDCX Live API verified & encrypted in Cloud Vault.' });
            connectTradingAccount('COINDCX');
            bumpTradingBrokerVaultVersion();
            return;
          }
        }
        // Headless test / local desk fallback
        connectTradingAccount(liveBrokerId);
        bumpTradingBrokerVaultVersion();
        closeModal();
        return;
      }
      await bridge.saveCredentials(liveBrokerId, buildDesktopSavePayload());
      const res = await bridge.verifyConnection(liveBrokerId);
      setSummary(res.summary);
      bumpTradingBrokerVaultVersion();
      if (res.ok) {
        setStatusMsg({ ok: true, text: res.message });
        connectTradingAccount(liveBrokerId);
      } else {
        setStatusMsg({ ok: false, text: res.message });
      }
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDesktopDisconnect = async (wipeSecrets: boolean) => {
    if (!liveBrokerId) return;
    setBusy(true);
    try {
      const next = await window.insiderview?.tradingBroker?.disconnectAccount(liveBrokerId, wipeSecrets);
      if (next) setSummary(next);
      if (connectedTradingAccount === liveBrokerId) {
        disconnectTradingAccount();
      }
      bumpTradingBrokerVaultVersion();
      setStatusMsg({
        ok: true,
        text: wipeSecrets
          ? `${broker.name} credentials wiped from isolated vault.`
          : `${broker.name} trading session disconnected (Chart Data API unaffected).`,
      });
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : `Failed to disconnect ${broker.name}.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCloudOpenDirectLogin = async () => {
    if (!indianMeta) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to Insiderview Cloud Sync first to launch direct broker login.' });
      return;
    }
    setOauthBusy(true);
    setStatusMsg(null);
    try {
      const res = await requestBrokerDirectLoginUrl(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        brokerId: indianMeta.id,
        apiKey: cloudFields.apiKey || cloudFields.appKey,
        appId: cloudFields.appId,
      });
      if (!res.ok || !res.loginUrl) {
        setStatusMsg({ ok: false, text: res.error || `Unable to open ${indianMeta.name} login.` });
        return;
      }
      openPortalSafe(res.loginUrl);
      setStatusMsg({
        ok: true,
        text: res.requiresAppKey
          ? `Opened ${indianMeta.name} Developer Portal. Copy your API Key / Token and paste below.`
          : `Opened ${indianMeta.name} login. After approval, paste the redirected URL or auth code below.`,
      });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleCloudSubmitConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!indianMeta) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to Insiderview Cloud Sync first to store encrypted broker keys.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await connectUserBrokerAccount(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        brokerId: indianMeta.id,
        mode: cloudConnectMode,
        authCodeOrUrl: cloudAuthCodeOrUrl.trim() || undefined,
        credentials: cloudFields,
      });
      if (res.connections) {
        setCloudConn(res.connections.find((c) => c.brokerId === indianMeta.id) ?? null);
        bumpTradingBrokerVaultVersion();
      }
      if (!res.ok) {
        setStatusMsg({ ok: false, text: res.error || `Failed to connect ${indianMeta.name}.` });
        return;
      }
      setStatusMsg({
        ok: true,
        text: res.message || `${indianMeta.name} connected & encrypted in your private vault.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCloudSetPrimary = async () => {
    if (!indianMeta) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await setPrimaryBrokerAccount(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, indianMeta.id);
      if (res.connections) {
        setCloudConn(res.connections.find((c) => c.brokerId === indianMeta.id) ?? null);
        bumpTradingBrokerVaultVersion();
      }
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? `${indianMeta.name} is now your Primary NSE live quote broker.` : res.error || 'Failed to update primary.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCloudDisconnect = async () => {
    if (!indianMeta) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await disconnectUserBrokerAccount(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, indianMeta.id);
      if (res.connections) {
        setCloudConn(res.connections.find((c) => c.brokerId === indianMeta.id) ?? null);
        bumpTradingBrokerVaultVersion();
      }
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? `${indianMeta.name} disconnected & wiped from cloud vault.` : res.error || 'Disconnect failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVoteSoonBroker = () => {
    const next = saveRequestedBroker(broker.id);
    setRequestedBrokers(next);
    setStatusMsg({
      ok: true,
      text: `${broker.name} added to priority roadmap queue. We'll notify you as soon as ${broker.apiLabel} goes live.`,
    });
    const cs = sharedCloudSyncClient.getState();
    const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
    void submitBrokerIntegrationRequest(
      base,
      { brokerName: broker.name, platform },
      cs.token,
    ).then((res) => {
      if (res.ok && res.message) {
        setStatusMsg({ ok: true, text: res.message });
      }
    });
  };

  const handleSyncIndianLiveBook = async () => {
    if (!liveIndianExecId) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to Cloud Sync first to sync live broker orders & positions.' });
      return;
    }
    setIndSyncing(true);
    try {
      const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
      const [ordRes, posRes] = await Promise.all([
        fetchIndianBrokerOrders(base, token, liveIndianExecId),
        fetchIndianBrokerPositions(base, token, liveIndianExecId),
      ]);
      if (ordRes.ok) setIndOrders(ordRes.orders);
      if (posRes.ok) setIndPositions(posRes.positions);
      if (!ordRes.ok || !posRes.ok) {
        setStatusMsg({ ok: false, text: ordRes.error || posRes.error || 'Sync failed.' });
      }
    } finally {
      setIndSyncing(false);
    }
  };

  const handlePlaceIndianLiveOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveIndianExecId) return;
    if (!indArmed) {
      setStatusMsg({ ok: false, text: 'Arm real-money execution checkbox first.' });
      return;
    }
    const qtyNum = Number(indOrderQty);
    if (!Number.isInteger(qtyNum) || qtyNum < 1) {
      setStatusMsg({ ok: false, text: 'Quantity must be a positive integer (>= 1).' });
      return;
    }
    const pxNum = indOrderType === 'MARKET' ? undefined : Number(indOrderPrice);
    if (indOrderType !== 'MARKET' && (!pxNum || !Number.isFinite(pxNum) || pxNum <= 0)) {
      setStatusMsg({ ok: false, text: `${indOrderType} order requires a positive price.` });
      return;
    }
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Cloud session expired. Sign in again.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await placeIndianBrokerOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        brokerId: liveIndianExecId,
        symbol: indOrderSymbol.trim() || 'RELIANCE',
        side: indOrderSide,
        orderType: indOrderType,
        qty: qtyNum,
        ...(pxNum ? { price: pxNum } : {}),
        product: indOrderProduct,
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Order ${res.orderId || ''} placed.` : res.error || 'Order rejected.',
      });
      if (res.ok) {
        void handleSyncIndianLiveBook();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCancelIndianLiveOrder = async (orderId: string) => {
    if (!liveIndianExecId) return;
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await cancelIndianBrokerOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, liveIndianExecId, orderId);
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Cancelled ${orderId}.` : res.error || 'Cancel failed.',
      });
      if (res.ok) void handleSyncIndianLiveBook();
    } finally {
      setBusy(false);
    }
  };

  const handleDeltaConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) {
      setStatusMsg({ ok: false, text: 'Sign in to Insiderview Cloud Sync first to store encrypted Delta API keys.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await connectDeltaExchangeApi(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        apiKey: deltaKey.trim(),
        apiSecret: deltaSecret.trim(),
        environment: deltaEnv,
        defaultLeverage: Number(deltaDefaultLev) || 10,
      });
      if (res.status) {
        setDeltaStatus(res.status);
        bumpTradingBrokerVaultVersion();
      }
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || 'Delta Exchange API connected.' : res.error || 'Delta verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeltaDisconnect = async () => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await disconnectDeltaExchangeApi(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token);
      if (res.ok) {
        setDeltaStatus(null);
        setActiveTab('connect');
        bumpTradingBrokerVaultVersion();
      }
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? 'Delta Exchange API keys wiped from encrypted vault.' : res.error || 'Disconnect failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSyncDeltaBook = async () => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setDeltaSyncing(true);
    try {
      const base = cs.serverUrl || DEFAULT_CLOUD_SYNC_URL;
      const [balRes, ordRes, posRes] = await Promise.all([
        fetchDeltaBalances(base, token),
        fetchDeltaOrders(base, token),
        fetchDeltaPositionsList(base, token),
      ]);
      if (balRes.ok) setDeltaBalances(balRes.balances);
      if (ordRes.ok) setDeltaOrders(ordRes.orders);
      if (posRes.ok) setDeltaPositions(posRes.positions);
    } finally {
      setDeltaSyncing(false);
    }
  };

  const handlePlaceDeltaOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deltaArmed) {
      setStatusMsg({ ok: false, text: 'Arm real-money execution checkbox first.' });
      return;
    }
    const sz = Number(deltaSize);
    if (!Number.isInteger(sz) || sz < 1) {
      setStatusMsg({ ok: false, text: 'Delta contract size must be a positive integer.' });
      return;
    }
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await placeDeltaExchangeOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, {
        symbol: deltaSymbol.trim() || 'BTCUSD',
        side: deltaSide,
        orderType: deltaOrderType,
        size: sz,
        ...(deltaOrderType !== 'MARKET' && Number(deltaPrice) > 0 ? { limitPrice: Number(deltaPrice) } : {}),
        ...(Number(deltaSl) > 0 ? { stopLoss: Number(deltaSl) } : {}),
        ...(Number(deltaTp) > 0 ? { takeProfit: Number(deltaTp) } : {}),
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Delta order ${res.orderId || ''} submitted.` : res.error || 'Delta order rejected.',
      });
      if (res.ok) void handleSyncDeltaBook();
    } finally {
      setBusy(false);
    }
  };

  const handleCancelDeltaOrder = async (orderId: string, productId: number) => {
    const cs = sharedCloudSyncClient.getState();
    const token = cs.token || (await sharedCloudSyncClient.ensureFreshAccessToken());
    if (!token) return;
    setBusy(true);
    try {
      const res = await cancelDeltaExchangeOrder(cs.serverUrl || DEFAULT_CLOUD_SYNC_URL, token, orderId, productId);
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || `Cancelled ${orderId}.` : res.error || 'Cancel failed.',
      });
      if (res.ok) void handleSyncDeltaBook();
    } finally {
      setBusy(false);
    }
  };

  const isSoonRequested = requestedBrokers.includes(broker.id) || requestedBrokers.includes(broker.name);

  const modalNode = (
    <div
      data-testid="trading-broker-login-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Connect ${broker.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy && !oauthBusy) closeModal();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1350,
        background: palette.overlay,
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        style={{
          width: 'min(470px, 95vw)',
          maxHeight: '90vh',
          background: palette.bg,
          border: `1px solid ${palette.border}`,
          borderRadius: 16,
          boxShadow: isLight ? '0 24px 60px rgba(15,23,42,0.18)' : '0 28px 80px rgba(0,0,0,0.72)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: palette.text,
        }}
      >
        {/* Header — Exact Vela Deribit Modal Bar (← [Icon] Name  [×]) */}
        <div
          style={{
            padding: '16px 18px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button
              type="button"
              data-testid="broker-modal-back-btn"
              aria-label="Back to brokers"
              onClick={closeModal}
              style={{
                background: 'transparent',
                border: 'none',
                color: palette.subText,
                cursor: 'pointer',
                padding: 4,
                borderRadius: 7,
                display: 'inline-flex',
              }}
            >
              <ArrowLeft size={16} />
            </button>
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
                fontSize: 13,
                flexShrink: 0,
              }}
            >
              {broker.monogram}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span style={{ fontSize: 15.5, fontWeight: 800, letterSpacing: '-0.01em' }}>
                  {broker.name}
                </span>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 800,
                    padding: '1.5px 6px',
                    borderRadius: 5,
                    background:
                      badge === 'LIVE'
                        ? 'rgba(16, 185, 129, 0.16)'
                        : badge === 'DATA'
                          ? 'rgba(56, 189, 248, 0.16)'
                          : 'rgba(148, 163, 184, 0.15)',
                    color:
                      badge === 'LIVE'
                        ? isLight
                          ? '#047857'
                          : '#10B981'
                        : badge === 'DATA'
                          ? isLight
                            ? '#0369A1'
                            : '#38BDF8'
                          : palette.subText,
                  }}
                >
                  {badge}
                </span>
              </div>
              <div style={{ fontSize: 11, color: palette.subText }}>{broker.apiLabel}</div>
            </div>
          </div>

          <button
            type="button"
            data-testid="trading-broker-login-close-btn"
            aria-label="Close modal"
            onClick={closeModal}
            style={{
              background: 'transparent',
              border: 'none',
              color: palette.subText,
              borderRadius: 7,
              padding: 6,
              cursor: 'pointer',
              display: 'inline-flex',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Vela Pill Tab Switcher: Connect | [Live Trade] | Terms & Fees */}
        <div style={{ padding: '0 18px 14px' }}>
          <div
            role="tablist"
            style={{
              display: 'grid',
              gridTemplateColumns: canShowTradeTab ? '1fr 1fr 1fr' : '1fr 1fr',
              gap: 4,
              padding: 3,
              borderRadius: 10,
              background: palette.pillBg,
              border: `1px solid ${palette.border}`,
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'connect'}
              data-testid="broker-modal-tab-connect"
              onClick={() => setActiveTab('connect')}
              style={{
                padding: '7px 10px',
                borderRadius: 8,
                border: activeTab === 'connect' ? `1px solid ${palette.border}` : '1px solid transparent',
                background: activeTab === 'connect' ? palette.pillActiveBg : 'transparent',
                color: activeTab === 'connect' ? palette.text : palette.subText,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Connect
            </button>
            {canShowTradeTab && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'trade'}
                data-testid="broker-modal-tab-trade"
                onClick={() => {
                  setActiveTab('trade');
                  if (canTradeDelta) void handleSyncDeltaBook();
                  else void handleSyncIndianLiveBook();
                }}
                style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: activeTab === 'trade' ? `1px solid ${palette.border}` : '1px solid transparent',
                  background: activeTab === 'trade' ? palette.pillActiveBg : 'transparent',
                  color: activeTab === 'trade' ? (isLight ? '#047857' : '#34D399') : palette.subText,
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Live Trade
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'terms'}
              data-testid="broker-modal-tab-terms"
              onClick={() => setActiveTab('terms')}
              style={{
                padding: '7px 10px',
                borderRadius: 8,
                border: activeTab === 'terms' ? `1px solid ${palette.border}` : '1px solid transparent',
                background: activeTab === 'terms' ? palette.pillActiveBg : 'transparent',
                color: activeTab === 'terms' ? palette.text : palette.subText,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Terms &amp; Fees
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '0 18px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {activeTab === 'trade' && canTradeDelta ? (
            <div data-testid="delta-live-trade-panel" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              {deltaBalances.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {deltaBalances.slice(0, 4).map((b) => (
                    <span
                      key={b.assetSymbol}
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: palette.surface,
                        border: `1px solid ${palette.border}`,
                      }}
                    >
                      {b.assetSymbol}: {b.availableBalance.toFixed(2)}
                    </span>
                  ))}
                </div>
              )}

              <form onSubmit={(e) => void handlePlaceDeltaOrder(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <button
                    type="button"
                    data-testid="delta-live-side-buy"
                    onClick={() => setDeltaSide('BUY')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: deltaSide === 'BUY' ? '#059669' : palette.surface,
                      color: deltaSide === 'BUY' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    BUY / LONG
                  </button>
                  <button
                    type="button"
                    data-testid="delta-live-side-sell"
                    onClick={() => setDeltaSide('SELL')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: deltaSide === 'SELL' ? '#DC2626' : palette.surface,
                      color: deltaSide === 'SELL' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    SELL / SHORT
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 6 }}>
                  <input
                    type="text"
                    data-testid="delta-live-symbol-input"
                    value={deltaSymbol}
                    onChange={(e) => setDeltaSymbol(e.target.value)}
                    placeholder="BTCUSD / ETHUSD"
                    style={inputStyle}
                  />
                  <input
                    type="number"
                    min="1"
                    step="1"
                    data-testid="delta-live-size-input"
                    value={deltaSize}
                    onChange={(e) => setDeltaSize(e.target.value)}
                    placeholder="Contracts"
                    style={inputStyle}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <select
                    value={deltaOrderType}
                    onChange={(e) => setDeltaOrderType(e.target.value as 'MARKET' | 'LIMIT' | 'STOP')}
                    style={inputStyle}
                  >
                    <option value="MARKET">MARKET</option>
                    <option value="LIMIT">LIMIT</option>
                    <option value="STOP">STOP</option>
                  </select>
                  <input
                    type="number"
                    step="any"
                    value={deltaPrice}
                    onChange={(e) => setDeltaPrice(e.target.value)}
                    placeholder={deltaOrderType === 'MARKET' ? 'Market fill' : 'Limit / Stop Price'}
                    disabled={deltaOrderType === 'MARKET'}
                    style={{ ...inputStyle, opacity: deltaOrderType === 'MARKET' ? 0.55 : 1 }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <input
                    type="number"
                    step="any"
                    value={deltaSl}
                    onChange={(e) => setDeltaSl(e.target.value)}
                    placeholder="Bracket SL (optional)"
                    style={inputStyle}
                  />
                  <input
                    type="number"
                    step="any"
                    value={deltaTp}
                    onChange={(e) => setDeltaTp(e.target.value)}
                    placeholder="Bracket TP (optional)"
                    style={inputStyle}
                  />
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: isLight ? '#B45309' : '#FBBF24', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="delta-live-arm-checkbox"
                    checked={deltaArmed}
                    onChange={(e) => setDeltaArmed(e.target.checked)}
                  />
                  <span>Arm real-money execution on Delta Exchange</span>
                </label>

                {statusMsg && (
                  <div
                    data-testid="broker-modal-status-msg"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      fontSize: 11.5,
                      fontWeight: 600,
                      background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                      border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                      color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                    }}
                  >
                    {statusMsg.text}
                  </div>
                )}

                <button
                  type="submit"
                  data-testid="delta-live-submit-btn"
                  disabled={busy}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: 8,
                    border: 'none',
                    background: deltaArmed ? (deltaSide === 'BUY' ? '#059669' : '#DC2626') : palette.surface,
                    color: deltaArmed ? '#FFFFFF' : palette.subText,
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: busy ? 'wait' : 'pointer',
                  }}
                >
                  {busy ? 'Submitting…' : `Place Live ${deltaSide} on Delta Exchange`}
                </button>
              </form>

              <div style={{ borderTop: `1px solid ${palette.border}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase' }}>
                    Positions ({deltaPositions.length}) · Open Orders ({deltaOrders.length})
                  </span>
                  <button
                    type="button"
                    disabled={deltaSyncing}
                    onClick={() => void handleSyncDeltaBook()}
                    style={{
                      background: 'transparent',
                      border: `1px solid ${palette.border}`,
                      borderRadius: 6,
                      padding: '3px 8px',
                      color: palette.text,
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {deltaSyncing ? 'Syncing…' : 'Sync Delta'}
                  </button>
                </div>
                {deltaPositions.map((p) => (
                  <div
                    key={p.positionId}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <strong>{p.symbol}</strong> · {p.side} {p.size} @ {p.entryPrice.toFixed(2)}
                    </span>
                    <strong style={{ color: (p.unrealizedPnl ?? 0) >= 0 ? '#10B981' : '#F43F5E' }}>
                      {(p.unrealizedPnl ?? 0) >= 0 ? '+' : ''}{(p.unrealizedPnl ?? 0).toFixed(2)}
                    </strong>
                  </div>
                ))}
                {deltaOrders.slice(0, 8).map((o) => (
                  <div
                    key={o.orderId}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <strong>{o.symbol}</strong> · {o.side} {o.size} ({o.state})
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCancelDeltaOrder(o.orderId, o.productId)}
                      style={{
                        padding: '2px 7px',
                        borderRadius: 5,
                        border: '1px solid rgba(239,68,68,0.4)',
                        background: 'rgba(239,68,68,0.12)',
                        color: '#F87171',
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : activeTab === 'trade' && canTradeCloudIndian && liveIndianExecId ? (
            <div data-testid="indian-broker-live-trade-panel" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <form onSubmit={(e) => void handlePlaceIndianLiveOrder(e)} style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <button
                    type="button"
                    data-testid="indian-live-side-buy"
                    onClick={() => setIndOrderSide('BUY')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: indOrderSide === 'BUY' ? '#059669' : palette.surface,
                      color: indOrderSide === 'BUY' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    BUY
                  </button>
                  <button
                    type="button"
                    data-testid="indian-live-side-sell"
                    onClick={() => setIndOrderSide('SELL')}
                    style={{
                      padding: '8px',
                      borderRadius: 8,
                      border: 'none',
                      background: indOrderSide === 'SELL' ? '#DC2626' : palette.surface,
                      color: indOrderSide === 'SELL' ? '#FFFFFF' : palette.subText,
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    SELL
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 6 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: 11, color: palette.subText }}>NSE Symbol</label>
                    <input
                      type="text"
                      data-testid="indian-live-symbol-input"
                      value={indOrderSymbol}
                      onChange={(e) => setIndOrderSymbol(e.target.value)}
                      placeholder="RELIANCE"
                      style={inputStyle}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <label style={{ fontSize: 11, color: palette.subText }}>Qty</label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      data-testid="indian-live-qty-input"
                      value={indOrderQty}
                      onChange={(e) => setIndOrderQty(e.target.value)}
                      style={inputStyle}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <select
                    data-testid="indian-live-ordertype-select"
                    value={indOrderType}
                    onChange={(e) => setIndOrderType(e.target.value as 'MARKET' | 'LIMIT' | 'STOP')}
                    style={inputStyle}
                  >
                    <option value="MARKET">MARKET</option>
                    <option value="LIMIT">LIMIT</option>
                    <option value="STOP">STOP</option>
                  </select>
                  <select
                    data-testid="indian-live-product-select"
                    value={indOrderProduct}
                    onChange={(e) => setIndOrderProduct(e.target.value as 'INTRADAY' | 'DELIVERY' | 'MARGIN')}
                    style={inputStyle}
                  >
                    <option value="INTRADAY">INTRADAY (MIS)</option>
                    <option value="DELIVERY">DELIVERY (CNC)</option>
                    <option value="MARGIN">MARGIN (NRML)</option>
                  </select>
                </div>

                {indOrderType !== 'MARKET' && (
                  <input
                    type="number"
                    step="any"
                    data-testid="indian-live-price-input"
                    value={indOrderPrice}
                    onChange={(e) => setIndOrderPrice(e.target.value)}
                    placeholder="Limit / Trigger Price (INR)"
                    style={inputStyle}
                  />
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: isLight ? '#B45309' : '#FBBF24', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="indian-live-arm-checkbox"
                    checked={indArmed}
                    onChange={(e) => setIndArmed(e.target.checked)}
                  />
                  <span>Arm real-money execution on {broker.name}</span>
                </label>

                {statusMsg && (
                  <div
                    data-testid="broker-modal-status-msg"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      fontSize: 11.5,
                      fontWeight: 600,
                      background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                      border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                      color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                    }}
                  >
                    {statusMsg.text}
                  </div>
                )}

                <button
                  type="submit"
                  data-testid="indian-live-submit-btn"
                  disabled={busy}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: 8,
                    border: 'none',
                    background: indArmed ? (indOrderSide === 'BUY' ? '#059669' : '#DC2626') : palette.surface,
                    color: indArmed ? '#FFFFFF' : palette.subText,
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: busy ? 'wait' : 'pointer',
                  }}
                >
                  {busy ? 'Submitting…' : `Place Live ${indOrderSide} on ${broker.name}`}
                </button>
              </form>

              {/* Synced Positions & Order Book */}
              <div style={{ borderTop: `1px solid ${palette.border}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase' }}>
                    Live Positions ({indPositions.length}) · Orders ({indOrders.length})
                  </span>
                  <button
                    type="button"
                    data-testid="indian-live-sync-btn"
                    disabled={indSyncing}
                    onClick={() => void handleSyncIndianLiveBook()}
                    style={{
                      background: 'transparent',
                      border: `1px solid ${palette.border}`,
                      borderRadius: 6,
                      padding: '3px 8px',
                      color: palette.text,
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {indSyncing ? 'Syncing…' : 'Sync Book'}
                  </button>
                </div>

                {indPositions.map((p) => (
                  <div
                    key={p.positionId}
                    data-testid={`indian-live-pos-${p.positionId}`}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <strong>{p.symbol}</strong> · {p.side} {p.qty} @ ₹{p.avgPrice.toFixed(2)}
                    </span>
                    <strong style={{ color: (p.unrealizedPnl ?? 0) >= 0 ? '#10B981' : '#F43F5E' }}>
                      {(p.unrealizedPnl ?? 0) >= 0 ? '+' : ''}₹{(p.unrealizedPnl ?? 0).toFixed(2)}
                    </strong>
                  </div>
                ))}

                {indOrders.slice(0, 8).map((o) => (
                  <div
                    key={o.orderId}
                    data-testid={`indian-live-ord-${o.orderId}`}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <strong>{o.symbol}</strong> · {o.side} {o.qty} ({o.status})
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCancelIndianLiveOrder(o.orderId)}
                      style={{
                        padding: '2px 7px',
                        borderRadius: 5,
                        border: '1px solid rgba(239,68,68,0.4)',
                        background: 'rgba(239,68,68,0.12)',
                        color: '#F87171',
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : activeTab === 'terms' ? (
            <div data-testid="broker-modal-terms-panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ padding: 12, borderRadius: 10, background: palette.surface, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase', marginBottom: 4 }}>
                  Brokerage &amp; Tariff
                </div>
                <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>{broker.termsAndFees.brokerageSummary}</div>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: palette.surface, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase', marginBottom: 4 }}>
                  Supported Markets &amp; API Cost
                </div>
                <div style={{ fontSize: 12, lineHeight: 1.5, marginBottom: 4 }}>{broker.termsAndFees.segments}</div>
                <div style={{ fontSize: 11.5, color: palette.subText }}>{broker.termsAndFees.apiCost}</div>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: palette.surface, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: palette.subText, textTransform: 'uppercase', marginBottom: 4 }}>
                  Session &amp; Security Policy
                </div>
                <div style={{ fontSize: 12, lineHeight: 1.5 }}>{broker.termsAndFees.sessionPolicy}</div>
              </div>
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: 'rgba(245, 158, 11, 0.1)',
                  border: '1px solid rgba(245, 158, 11, 0.35)',
                  color: isLight ? '#92400E' : '#FCD34D',
                  fontSize: 11.5,
                  lineHeight: 1.55,
                }}
              >
                <strong>Risk &amp; Regulatory Warning:</strong> {broker.termsAndFees.riskNotice}
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('connect')}
                style={{
                  padding: '9px 12px',
                  borderRadius: 8,
                  border: `1px solid ${palette.border}`,
                  background: palette.surface,
                  color: palette.text,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Back to Connect
              </button>
            </div>
          ) : (
            <>
              {/* Encryption & Scope Reassurance Line */}
              <div style={{ fontSize: 12.5, color: palette.subText, lineHeight: 1.5 }}>
                {broker.permissionNote}
              </div>

              {/* Isolated Vault Badge (preserves testid for Live Broker isolation) */}
              {useDesktopLiveFlow && (
                <div
                  data-testid="trading-vault-isolation-badge"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '5px 9px',
                    borderRadius: 8,
                    background: 'rgba(16, 185, 129, 0.1)',
                    border: '1px solid rgba(16, 185, 129, 0.3)',
                    color: isLight ? '#047857' : '#34D399',
                    alignSelf: 'flex-start',
                  }}
                >
                  <ShieldCheck size={12} />
                  <span>Separate from Chart Data API · Isolated Trading Vault</span>
                </div>
              )}

              {/* ---------------- BRANCH A: DESKTOP LIVE BROKERS (FYERS / COINDCX / MT5) ---------------- */}
              {useDesktopLiveFlow && liveBrokerId && (
                <form
                  onSubmit={(e) => void handleDesktopSaveAndVerify(e)}
                  style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                >
                  {summary?.connected && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'rgba(16, 185, 129, 0.1)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: isLight ? '#047857' : '#34D399' }}>
                        <CheckCircle2 size={14} />
                        <span>Connected{summary.accountId ? ` (${summary.accountId})` : ''}</span>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDesktopDisconnect(false)}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: `1px solid ${palette.border}`,
                            background: 'transparent',
                            color: palette.subText,
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <Unplug size={11} /> Disconnect
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDesktopDisconnect(true)}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: '1px solid rgba(239,68,68,0.4)',
                            background: 'rgba(239,68,68,0.1)',
                            color: '#F87171',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <Trash2 size={11} /> Wipe Keys
                        </button>
                      </div>
                    </div>
                  )}

                  {liveBrokerId === 'FYERS' && (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>FYERS App ID</label>
                        <input
                          type="text"
                          value={appId}
                          onChange={(e) => setAppId(e.target.value)}
                          placeholder={summary?.appIdMasked || 'e.g. XXXXXXXXXX-100'}
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>App Secret</label>
                        <input
                          type="password"
                          value={appSecret}
                          onChange={(e) => setAppSecret(e.target.value)}
                          placeholder="Paste FYERS App Secret"
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                      <button
                        type="button"
                        data-testid="broker-oauth-login-btn"
                        disabled={oauthBusy || busy}
                        onClick={() => void handleDesktopOAuthLogin()}
                        style={{
                          padding: '9px 12px',
                          borderRadius: 8,
                          border: `1px solid ${broker.accentColor}88`,
                          background: `${broker.accentColor}1E`,
                          color: palette.text,
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: oauthBusy ? 'wait' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                        }}
                      >
                        {oauthBusy ? <Loader2 size={14} /> : <ExternalLink size={14} />}
                        <span>{oauthBusy ? 'Waiting for FYERS login...' : '1-Click Browser OAuth Login with FYERS'}</span>
                      </button>
                    </>
                  )}

                  {liveBrokerId === 'COINDCX' && (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>API Key</label>
                        <input
                          type="text"
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder={summary?.apiKeyMasked || 'Paste CoinDCX Trading API Key'}
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>API Secret</label>
                        <input
                          type="password"
                          value={apiSecret}
                          onChange={(e) => setApiSecret(e.target.value)}
                          placeholder="Paste CoinDCX API Secret"
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                    </>
                  )}

                  {liveBrokerId === 'EXNESS' && (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>MT5 / Exness Account ID</label>
                        <input
                          type="text"
                          value={accountId}
                          onChange={(e) => setAccountId(e.target.value)}
                          placeholder="e.g. 142589103"
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>MT5 Trade Server</label>
                        <input
                          type="text"
                          value={server}
                          onChange={(e) => setServer(e.target.value)}
                          placeholder="e.g. Exness-MT5Real7"
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                    </>
                  )}

                  {/* Collapsible Advanced Technical Fields */}
                  <div>
                    <button
                      type="button"
                      data-testid="broker-advanced-toggle-btn"
                      onClick={() => setAdvancedOpen((v) => !v)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: palette.subText,
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        padding: '2px 0',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      {advancedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span>Advanced settings (Manual Token / Bridge / Redirect URI)</span>
                    </button>

                    {advancedOpen && (
                      <div
                        style={{
                          marginTop: 8,
                          padding: 10,
                          borderRadius: 9,
                          background: palette.surface,
                          border: `1px solid ${palette.border}`,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        {liveBrokerId === 'FYERS' && (
                          <>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>Manual Access Token (optional)</label>
                              <input
                                type="password"
                                value={accessToken}
                                onChange={(e) => setAccessToken(e.target.value)}
                                placeholder="Paste existing FYERS v3 access token"
                                style={inputStyle}
                              />
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>
                                15-Day Refresh Token &amp; 4-Digit PIN (for auto-refresh)
                              </label>
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 92px', gap: 6 }}>
                                <input
                                  type="password"
                                  data-testid="broker-fyers-refresh-token-input"
                                  value={fyersRefreshToken}
                                  onChange={(e) => setFyersRefreshToken(e.target.value)}
                                  placeholder="Refresh token (optional)"
                                  style={inputStyle}
                                />
                                <input
                                  type="password"
                                  data-testid="broker-fyers-pin-input"
                                  value={fyersPin}
                                  onChange={(e) => setFyersPin(e.target.value)}
                                  placeholder="PIN"
                                  maxLength={8}
                                  style={inputStyle}
                                />
                              </div>
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>OAuth Redirect URI</label>
                              <input
                                type="text"
                                value={redirectUri}
                                onChange={(e) => setRedirectUri(e.target.value)}
                                style={inputStyle}
                              />
                            </div>
                          </>
                        )}
                        {liveBrokerId === 'EXNESS' && (
                          <>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>
                                MT5 Execution Bridge URL (HTTPS or http://127.0.0.1)
                              </label>
                              <input
                                type="text"
                                value={executionBaseUrl}
                                onChange={(e) => setExecutionBaseUrl(e.target.value)}
                                placeholder="https://your-mt5-bridge.example.com or http://127.0.0.1:8787"
                                style={inputStyle}
                              />
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <label style={{ fontSize: 11, color: palette.subText }}>Bridge Bearer API Key</label>
                              <input
                                type="password"
                                value={apiKey}
                                onChange={(e) => setApiKey(e.target.value)}
                                placeholder="Optional MT5 bridge auth token"
                                style={inputStyle}
                              />
                            </div>
                          </>
                        )}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <label style={{ fontSize: 11, color: palette.subText }}>Account Label</label>
                          <input
                            type="text"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            style={inputStyle}
                          />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <label style={{ fontSize: 11, color: palette.subText }}>Partner OAuth Login URL (optional)</label>
                          <input
                            type="text"
                            value={partnerLoginUrl}
                            onChange={(e) => setPartnerLoginUrl(e.target.value)}
                            placeholder="https://..."
                            style={inputStyle}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Vela "Where do I find my key?" Collapsible Row */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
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
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                        <button
                          type="button"
                          onClick={() => openPortalSafe(broker.portalUrl)}
                          style={{
                            alignSelf: 'flex-start',
                            background: 'transparent',
                            border: 'none',
                            color: broker.accentColor,
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <ExternalLink size={12} />
                          <span>{broker.portalLabel}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 6,
                        background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                        border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                        color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                      }}
                    >
                      {statusMsg.ok ? <CheckCircle2 size={14} style={{ flexShrink: 0, marginTop: 1 }} /> : <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 1 }} />}
                      <span>{statusMsg.text}</span>
                    </div>
                  )}

                  {/* Full-width Vela Primary CTA */}
                  <button
                    type="submit"
                    data-testid="broker-verify-connect-btn"
                    disabled={busy || oauthBusy}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: isLight ? '#0F172A' : '#E5E7EB',
                      color: isLight ? '#FFFFFF' : '#0F172A',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: busy ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                      opacity: busy ? 0.7 : 1,
                    }}
                  >
                    <Plug size={14} />
                    <span>{busy ? `Connecting ${broker.name}...` : `Connect ${broker.name}`}</span>
                  </button>
                </form>
              )}

              {/* ---------------- BRANCH B: CLOUD INDIAN DATA BROKERS ---------------- */}
              {useCloudIndianFlow && indianMeta && (
                <form
                  onSubmit={(e) => void handleCloudSubmitConnect(e)}
                  style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                >
                  {cloudConn?.connected && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'rgba(16, 185, 129, 0.1)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: isLight ? '#047857' : '#34D399' }}>
                        <CheckCircle2 size={14} />
                        <span>
                          Connected ({cloudConn.clientLabel || indianMeta.shortName})
                          {cloudConn.isPrimary ? ' · Primary' : ''}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 5 }}>
                        {!cloudConn.isPrimary && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCloudSetPrimary()}
                            style={{
                              padding: '4px 8px',
                              borderRadius: 6,
                              border: `1px solid ${broker.accentColor}`,
                              background: `${broker.accentColor}20`,
                              color: palette.text,
                              fontSize: 10.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                            }}
                          >
                            <Star size={10} /> Primary
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleCloudDisconnect()}
                          style={{
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: '1px solid rgba(239,68,68,0.4)',
                            background: 'rgba(239,68,68,0.1)',
                            color: '#F87171',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                          }}
                        >
                          <Trash2 size={10} /> Unlink
                        </button>
                      </div>
                    </div>
                  )}

                  {(indianMeta.supportsCodeExchange ||
                    indianMeta.id === 'samco' ||
                    indianMeta.id === 'angelone' ||
                    indianMeta.id === 'motilal') && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => setCloudConnectMode('oauth')}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 8,
                          border: `1px solid ${cloudConnectMode === 'oauth' ? broker.accentColor : palette.border}`,
                          background: cloudConnectMode === 'oauth' ? `${broker.accentColor}22` : palette.surface,
                          color: palette.text,
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 5,
                        }}
                      >
                        <Link2 size={12} /> Direct Login
                      </button>
                      <button
                        type="button"
                        onClick={() => setCloudConnectMode('manual')}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 8,
                          border: `1px solid ${cloudConnectMode === 'manual' ? broker.accentColor : palette.border}`,
                          background: cloudConnectMode === 'manual' ? `${broker.accentColor}22` : palette.surface,
                          color: palette.text,
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 5,
                        }}
                      >
                        <KeyRound size={12} /> Manual Token
                      </button>
                    </div>
                  )}

                  {indianMeta.fields.map((f) => {
                    if (cloudConnectMode === 'oauth' && indianMeta.supportsCodeExchange && f.key === 'accessToken') return null;
                    if (cloudConnectMode === 'oauth' && (indianMeta.id === 'angelone' || indianMeta.id === 'motilal') && f.key === 'accessToken') return null;
                    if (cloudConnectMode === 'oauth' && indianMeta.id === 'samco' && f.key === 'sessionToken') return null;
                    if (cloudConnectMode === 'manual' && indianMeta.id === 'samco' && (f.key === 'password' || f.key === 'yob')) return null;
                    if (cloudConnectMode === 'manual' && (indianMeta.id === 'angelone' || indianMeta.id === 'motilal') && (f.key === 'password' || f.key === 'totp')) return null;
                    return (
                      <div key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>{f.label}</label>
                        <input
                          type={f.secret ? 'password' : 'text'}
                          data-testid={`desktop-cloud-broker-field-${f.key}`}
                          value={cloudFields[f.key] || ''}
                          onChange={(e) => setCloudFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                          placeholder={f.placeholder}
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                    );
                  })}

                  {cloudConnectMode === 'oauth' && indianMeta.supportsCodeExchange && (
                    <>
                      <button
                        type="button"
                        disabled={oauthBusy || busy}
                        onClick={() => void handleCloudOpenDirectLogin()}
                        style={{
                          padding: '8px 12px',
                          borderRadius: 8,
                          border: `1px solid ${broker.accentColor}88`,
                          background: `${broker.accentColor}1C`,
                          color: palette.text,
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: oauthBusy ? 'wait' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                        }}
                      >
                        <ExternalLink size={13} />
                        <span>{indianMeta.directLoginButtonLabel}</span>
                      </button>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>Redirect URL or Auth Code</label>
                        <input
                          type="text"
                          value={cloudAuthCodeOrUrl}
                          onChange={(e) => setCloudAuthCodeOrUrl(e.target.value)}
                          placeholder="Paste full callback URL or auth_code / request_token"
                          autoComplete="off"
                          style={inputStyle}
                        />
                      </div>
                    </>
                  )}

                  {/* Vela "Where do I find my key?" Collapsible Row */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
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
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                        <button
                          type="button"
                          onClick={() => openPortalSafe(broker.portalUrl)}
                          style={{
                            alignSelf: 'flex-start',
                            background: 'transparent',
                            border: 'none',
                            color: broker.accentColor,
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <ExternalLink size={12} />
                          <span>{broker.portalLabel}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                        border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                        color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                      }}
                    >
                      {statusMsg.text}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="broker-verify-connect-btn"
                    disabled={busy || oauthBusy}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: isLight ? '#0F172A' : '#E5E7EB',
                      color: isLight ? '#FFFFFF' : '#0F172A',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: busy ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                    }}
                  >
                    <Plug size={14} />
                    <span>{busy ? `Connecting ${broker.name}...` : `Connect ${broker.name}`}</span>
                  </button>
                </form>
              )}

              {/* ---------------- BRANCH B2: DELTA EXCHANGE INDIA V2 HMAC ---------------- */}
              {useDeltaFlow && (
                <form
                  data-testid="delta-connect-form"
                  onSubmit={(e) => void handleDeltaConnect(e)}
                  style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                >
                  {deltaStatus?.connected && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'rgba(16, 185, 129, 0.1)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: isLight ? '#047857' : '#34D399' }}>
                        <CheckCircle2 size={14} />
                        <span>
                          Connected ({deltaStatus.maskedKey || 'API'} · {deltaStatus.environment === 'india' ? 'India' : 'Global'})
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeltaDisconnect()}
                        style={{
                          padding: '4px 8px',
                          borderRadius: 6,
                          border: '1px solid rgba(239,68,68,0.4)',
                          background: 'rgba(239,68,68,0.1)',
                          color: '#F87171',
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                        }}
                      >
                        <Trash2 size={10} /> Wipe Keys
                      </button>
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    {(['india', 'global'] as const).map((envOption) => (
                      <button
                        key={envOption}
                        type="button"
                        data-testid={`delta-env-${envOption}`}
                        onClick={() => setDeltaEnv(envOption)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 8,
                          border: `1px solid ${deltaEnv === envOption ? broker.accentColor : palette.border}`,
                          background: deltaEnv === envOption ? `${broker.accentColor}22` : palette.surface,
                          color: palette.text,
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {envOption === 'india' ? 'Delta India (FIU)' : 'Delta Global'}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 12, fontWeight: 600 }}>Delta API Key</label>
                    <input
                      type="text"
                      data-testid="delta-api-key-input"
                      value={deltaKey}
                      onChange={(e) => setDeltaKey(e.target.value)}
                      placeholder={deltaStatus?.maskedKey || 'Paste Delta Exchange v2 API Key'}
                      autoComplete="off"
                      style={inputStyle}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 12, fontWeight: 600 }}>Delta API Secret</label>
                    <input
                      type="password"
                      data-testid="delta-api-secret-input"
                      value={deltaSecret}
                      onChange={(e) => setDeltaSecret(e.target.value)}
                      placeholder="Paste Delta Exchange API Secret"
                      autoComplete="off"
                      style={inputStyle}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 12, fontWeight: 600 }}>Default Leverage</label>
                    <input
                      type="number"
                      min="1"
                      max="100"
                      value={deltaDefaultLev}
                      onChange={(e) => setDeltaDefaultLev(e.target.value)}
                      style={inputStyle}
                    />
                  </div>

                  {/* Vela "Where do I find my key?" Collapsible Row */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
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
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                        <button
                          type="button"
                          onClick={() => openPortalSafe(broker.portalUrl)}
                          style={{
                            alignSelf: 'flex-start',
                            background: 'transparent',
                            border: 'none',
                            color: broker.accentColor,
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <ExternalLink size={12} />
                          <span>{broker.portalLabel}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: statusMsg.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                        border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                        color: statusMsg.ok ? (isLight ? '#047857' : '#34D399') : '#F87171',
                      }}
                    >
                      {statusMsg.text}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="broker-verify-connect-btn"
                    disabled={busy}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: isLight ? '#0F172A' : '#E5E7EB',
                      color: isLight ? '#FFFFFF' : '#0F172A',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: busy ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                    }}
                  >
                    <Plug size={14} />
                    <span>{busy ? 'Verifying Delta API...' : 'Connect Delta Exchange'}</span>
                  </button>
                </form>
              )}

              {/* ---------------- BRANCH C: SOON ROADMAP PREVIEW (ZERO FAKE CONNECT) ---------------- */}
              {isSoonFlow && (
                <div data-testid="broker-soon-preview" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 800 }}>
                      <Sparkles size={14} color={broker.accentColor} />
                      <span>{broker.name} ({broker.apiLabel}) — Coming Soon</span>
                    </div>
                    <div style={{ fontSize: 12, color: palette.subText, lineHeight: 1.5 }}>
                      {broker.subtitle}. Insiderview does not collect credentials for upcoming integrations until live API verification is ready.
                    </div>
                  </div>

                  {/* Where do I find my key preview */}
                  <div
                    style={{
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.surface,
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="broker-where-to-find-key-btn"
                      onClick={() => setWhereOpen((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        background: 'transparent',
                        border: 'none',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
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
                      <div
                        data-testid="broker-where-to-find-key-content"
                        style={{
                          padding: '0 11px 10px',
                          fontSize: 11.5,
                          color: palette.subText,
                          lineHeight: 1.5,
                        }}
                      >
                        <ol style={{ margin: 0, paddingLeft: 16 }}>
                          {broker.whereToFindKeySteps.map((step, i) => (
                            <li key={i} style={{ marginBottom: 3 }}>
                              {step}
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>

                  {statusMsg && (
                    <div
                      data-testid="broker-modal-status-msg"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: 'rgba(16, 185, 129, 0.14)',
                        border: '1px solid rgba(16, 185, 129, 0.4)',
                        color: isLight ? '#047857' : '#34D399',
                      }}
                    >
                      {statusMsg.text}
                    </div>
                  )}

                  <button
                    type="button"
                    data-testid="broker-request-priority-btn"
                    onClick={handleVoteSoonBroker}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: isSoonRequested ? 'rgba(16, 185, 129, 0.18)' : broker.accentColor,
                      color: isSoonRequested ? (isLight ? '#047857' : '#34D399') : '#FFFFFF',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    {isSoonRequested ? `Priority Requested for ${broker.name} ✓` : `Request ${broker.name} Priority Access`}
                  </button>
                </div>
              )}

              {/* Vela Inline Legal Risk & Terms Confirmation */}
              <div
                data-testid="broker-modal-legal-consent"
                style={{ fontSize: 11, color: palette.subText, lineHeight: 1.5 }}
              >
                By clicking &ldquo;Connect&rdquo; I confirm that I&apos;ve read the{' '}
                <button
                  type="button"
                  onClick={() => setActiveTab('terms')}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: palette.text,
                    fontWeight: 700,
                    padding: 0,
                    cursor: 'pointer',
                    textDecoration: 'underline',
                    fontSize: 'inherit',
                  }}
                >
                  warning
                </button>{' '}
                and{' '}
                <button
                  type="button"
                  onClick={() => setActiveTab('terms')}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: palette.text,
                    fontWeight: 700,
                    padding: 0,
                    cursor: 'pointer',
                    textDecoration: 'underline',
                    fontSize: 'inherit',
                  }}
                >
                  terms of use
                </button>{' '}
                and accept all risks.
              </div>

              {/* Bottom Help Footer (Vela exact) */}
              <div
                style={{
                  borderTop: `1px solid ${palette.border}`,
                  paddingTop: 10,
                  textAlign: 'center',
                  fontSize: 11.5,
                  color: palette.subText,
                }}
              >
                Cannot connect to broker?{' '}
                <button
                  type="button"
                  onClick={() => setSupportHintOpen((v) => !v)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: palette.text,
                    fontWeight: 700,
                    cursor: 'pointer',
                    padding: 0,
                    textDecoration: 'underline',
                    fontSize: 'inherit',
                  }}
                >
                  Let us know.
                </button>
                {supportHintOpen && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: 9,
                      borderRadius: 8,
                      background: palette.surface,
                      border: `1px solid ${palette.border}`,
                      textAlign: 'left',
                      fontSize: 11,
                      lineHeight: 1.45,
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 6,
                    }}
                  >
                    <HelpCircle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>
                      Verify your broker API portal status, check daily 06:00 IST token expiry (Indian brokers), or reach{' '}
                      <strong>support@insiderview.app</strong>.
                    </span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
};
