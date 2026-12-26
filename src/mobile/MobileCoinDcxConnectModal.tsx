import React, { memo, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  COINDCX_API_DASHBOARD_URL,
  connectCoinDcxLiveApi,
  disconnectCoinDcxLiveApi,
  fetchSecurityRiskCaps,
  updateCoinDcxLivePrefs,
  updateSecurityRiskCaps,
  type CoinDcxLiveStatus,
  type CoinDcxMarginCurrency,
  type CoinDcxMarginMode,
  type SecurityTradingRiskCaps,
} from '../services/coindcxLiveClient';
import { getUnifiedBrokerById } from '../services/trading/brokerCatalog';
import {
  authenticateNativeBiometric,
  buildPlayIntegrityAttestationHeaders,
  formatIntegrityReasonLabel,
  getNativeBiometricStatus,
  getNativeDeviceIntegrityStatus,
  isNativeCapacitorApp,
  openNativeExternalBrowser,
  triggerMobileHaptic,
} from './mobileNativeBridge';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import { useSheetSwipeDismiss } from './useSheetSwipeDismiss';
import type { MobilePalette } from './MobileScreens';

const LEVERAGE_PRESETS = [1, 2, 5, 10, 20, 50, 100, 150] as const;

export const MobileCoinDcxConnectModal: React.FC<{
  open: boolean;
  palette: MobilePalette;
  workerUrl: string;
  authToken: string | null;
  status: CoinDcxLiveStatus | null;
  hapticsEnabled?: boolean;
  deviceIntegrityBlocked?: boolean;
  deviceIntegrityReasons?: string[];
  onBusyChange?: (busy: boolean) => void;
  onUpdated: (nextStatus: CoinDcxLiveStatus | null) => void;
  onClose: () => void;
}> = memo(({
  open,
  palette: P,
  workerUrl,
  authToken,
  status,
  hapticsEnabled = true,
  deviceIntegrityBlocked = false,
  deviceIntegrityReasons = [],
  onBusyChange,
  onUpdated,
  onClose,
}) => {
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [marginCurrency, setMarginCurrency] = useState<CoinDcxMarginCurrency>(
    status?.defaultMarginCurrency || 'INR',
  );
  const [marginMode, setMarginMode] = useState<CoinDcxMarginMode>(
    status?.defaultMarginMode || 'isolated',
  );
  const [leverage, setLeverage] = useState<number>(status?.defaultLeverage || 5);
  const [withdrawOffChecked, setWithdrawOffChecked] = useState<boolean>(false);
  const [riskCaps, setRiskCaps] = useState<SecurityTradingRiskCaps | null>(null);
  const [riskCapsLoaded, setRiskCapsLoaded] = useState(false);
  const [riskCapsLoading, setRiskCapsLoading] = useState(false);
  const [riskCapsError, setRiskCapsError] = useState<string | null>(null);
  const [maxOrderInrInput, setMaxOrderInrInput] = useState('');
  const [maxDailyInrInput, setMaxDailyInrInput] = useState('');
  const [maxDailyOrdersInput, setMaxDailyOrdersInput] = useState('');
  const [maxLeverageCapInput, setMaxLeverageCapInput] = useState('');
  const [riskCapsOpen, setRiskCapsOpen] = useState(false);
  const [sheetTab, setSheetTab] = useState<'connect' | 'terms'>('connect');
  const [whereKeyOpen, setWhereKeyOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<'connect' | 'prefs' | 'risk' | 'disconnect' | null>(null);
  const busy = busyAction !== null;
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const coindcxMeta = getUnifiedBrokerById('coindcx');

  const busyRef = useRef(false);
  busyRef.current = busy;
  const riskReqSeqRef = useRef(0);
  const authTokenRef = useRef(authToken);
  authTokenRef.current = authToken;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onBusyChange?.(busy);
    return () => {
      onBusyChange?.(false);
    };
  }, [busy, onBusyChange]);

  const sheetSwipe = useSheetSwipeDismiss(
    () => {
      if (!busyRef.current) onClose();
    },
    {
      resetKey: `coindcx:${open}`,
      onWillDismiss: () => triggerMobileHaptic('light', hapticsEnabled),
    },
  );

  const syncRiskCapInputs = (caps: SecurityTradingRiskCaps | null) => {
    setMaxOrderInrInput(caps?.maxOrderNotionalInr ? String(caps.maxOrderNotionalInr) : '');
    setMaxDailyInrInput(caps?.maxDailyOrderNotionalInr ? String(caps.maxDailyOrderNotionalInr) : '');
    setMaxDailyOrdersInput(caps?.maxDailyOrders ? String(caps.maxDailyOrders) : '');
    setMaxLeverageCapInput(caps?.maxLeverage ? String(caps.maxLeverage) : '');
  };

  const loadRiskCapsFromServer = async () => {
    const reqSeq = ++riskReqSeqRef.current;
    const cs = sharedCloudSyncClient.getState();
    const hasAnySession = Boolean(authTokenRef.current || cs.token || cs.refreshToken);
    if (!hasAnySession || !workerUrl) {
      setRiskCaps(null);
      setRiskCapsLoaded(false);
      setRiskCapsLoading(false);
      setRiskCapsError('Sign in required to load server risk caps.');
      return;
    }
    setRiskCapsLoading(true);
    setRiskCapsError(null);
    const tok =
      cs.token || cs.refreshToken
        ? await sharedCloudSyncClient.ensureFreshAccessToken()
        : authTokenRef.current;
    if (!mountedRef.current || riskReqSeqRef.current !== reqSeq) return;
    if (!tok) {
      setRiskCapsLoading(false);
      setRiskCapsLoaded(false);
      setRiskCapsError('Session expired. Sign in again to view or modify risk caps.');
      return;
    }
    const res = await fetchSecurityRiskCaps(workerUrl, tok);
    if (!mountedRef.current || riskReqSeqRef.current !== reqSeq) return;
    setRiskCapsLoading(false);
    if (res.ok) {
      setRiskCaps(res.caps);
      setRiskCapsLoaded(true);
      setRiskCapsError(null);
      syncRiskCapInputs(res.caps);
    } else {
      setRiskCapsLoaded(false);
      setRiskCapsError(res.error || 'Could not load server risk caps.');
    }
  };

  // Reset modal form & load risk caps ONLY on open/close transitions (NOT on JWT rotation while typing!)
  useEffect(() => {
    if (!open) {
      riskReqSeqRef.current += 1;
      setApiKey('');
      setApiSecret('');
      setWithdrawOffChecked(false);
      setFeedback(null);
      setRiskCapsOpen(false);
      setRiskCaps(null);
      setRiskCapsLoaded(false);
      setRiskCapsLoading(false);
      setRiskCapsError(null);
      syncRiskCapInputs(null);
      return;
    }
    setApiKey('');
    setApiSecret('');
    setWithdrawOffChecked(false);
    setFeedback(null);
    setRiskCapsOpen(false);
    setSheetTab('connect');
    setWhereKeyOpen(false);
    void loadRiskCapsFromServer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workerUrl]);

  useEffect(() => {
    if (!open) return;
    setMarginCurrency(status?.defaultMarginCurrency || 'INR');
    setMarginMode(status?.defaultMarginMode || 'isolated');
    setLeverage(status?.defaultLeverage || 5);
  }, [open, status?.defaultMarginCurrency, status?.defaultMarginMode, status?.defaultLeverage]);

  if (!open) return null;

  const isConnected = Boolean(status?.connected);
  const cloudSnap = sharedCloudSyncClient.getState();
  const hasSession = Boolean(authToken || cloudSnap.token || cloudSnap.refreshToken);

  const resolveLiveAuthToken = async (): Promise<string | null> => {
    const cs = sharedCloudSyncClient.getState();
    if (cs.token || cs.refreshToken) {
      return sharedCloudSyncClient.ensureFreshAccessToken();
    }
    return authToken;
  };

  const requireNativeBiometricGate = async (title: string, subtitle: string): Promise<string | null> => {
    const bioStatus = await getNativeBiometricStatus();
    if (isNativeCapacitorApp() && bioStatus.reason === 'error') {
      return 'Device security verification unavailable. Please try again.';
    }
    if (bioStatus.available) {
      const bioAuth = await authenticateNativeBiometric({
        title,
        subtitle,
        allowDeviceCredential: true,
      });
      if (!bioAuth.authenticated) {
        return bioAuth.errorMessage || 'Biometric verification cancelled.';
      }
    }
    return null;
  };

  const handleConnect = async () => {
    if (busyRef.current) return;
    if (deviceIntegrityBlocked) {
      setFeedback({
        ok: false,
        text: 'Live CoinDCX API linking is blocked because rooted, hooked, or debugged device integrity risks were detected.',
      });
      return;
    }
    if (!hasSession) {
      setFeedback({ ok: false, text: 'Sign in to Insiderview Cloud first to encrypt and save your CoinDCX API keys.' });
      return;
    }
    if (apiKey.trim().length < 8 || apiSecret.trim().length < 8) {
      setFeedback({ ok: false, text: 'Enter both your CoinDCX API Key and API Secret.' });
      return;
    }
    if (!withdrawOffChecked) {
      setFeedback({
        ok: false,
        text: 'Confirm that Withdrawal permission is DISABLED on this CoinDCX API key before linking.',
      });
      return;
    }
    busyRef.current = true;
    setBusyAction('connect');
    setFeedback(null);
    triggerMobileHaptic('light', hapticsEnabled);
    try {
      // Tier 2 Security: fail-closed live anti-tamper re-check before encrypting exchange API keys
      if (isNativeCapacitorApp()) {
        const liveIntegrity = await getNativeDeviceIntegrityStatus();
        if (!liveIntegrity.ok || liveIntegrity.liveTradingBlocked) {
          setFeedback({
            ok: false,
            text: `Blocked for your safety: ${liveIntegrity.reasons.map(formatIntegrityReasonLabel).join(', ') || 'device integrity check failed'}.`,
          });
          return;
        }
      }
      // Tier 1 Security: fail-closed biometric/PIN verification before linking real exchange API keys
      const bioErr = await requireNativeBiometricGate(
        'Authorize CoinDCX API Link',
        'Verify identity before encrypting live exchange keys',
      );
      if (bioErr) {
        setFeedback({ ok: false, text: `${bioErr} Keys were not saved.` });
        return;
      }
      const effectiveToken = await resolveLiveAuthToken();
      if (!effectiveToken) {
        setFeedback({ ok: false, text: 'Cloud session expired. Please sign in again.' });
        return;
      }
      const integrityHeaders = await buildPlayIntegrityAttestationHeaders(
        workerUrl,
        effectiveToken,
        '/api/coindcx/connect',
      );
      const res = await connectCoinDcxLiveApi(
        workerUrl,
        effectiveToken,
        {
          apiKey: apiKey.trim(),
          apiSecret: apiSecret.trim(),
          defaultMarginCurrency: marginCurrency,
          defaultLeverage: leverage,
          defaultMarginMode: marginMode,
          withdrawDisabledConfirmed: withdrawOffChecked,
        },
        integrityHeaders,
      );
      if (res.ok && res.status) {
        triggerMobileHaptic('success', hapticsEnabled);
        setApiKey('');
        setApiSecret('');
        setWithdrawOffChecked(false);
        onUpdated(res.status);
        setFeedback({ ok: true, text: res.message || 'CoinDCX Live API connected & verified!' });
        void loadRiskCapsFromServer();
      } else {
        setFeedback({ ok: false, text: res.error || 'Failed to verify CoinDCX credentials.' });
      }
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Network error connecting CoinDCX.' });
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  };

  const handleSavePrefs = async () => {
    if (busyRef.current || !hasSession || !isConnected) return;
    if (deviceIntegrityBlocked) {
      setFeedback({
        ok: false,
        text: 'Updating live margin/leverage defaults is blocked because device integrity risks were detected.',
      });
      return;
    }
    busyRef.current = true;
    setBusyAction('prefs');
    setFeedback(null);
    try {
      if (isNativeCapacitorApp()) {
        const liveIntegrity = await getNativeDeviceIntegrityStatus();
        if (!liveIntegrity.ok || liveIntegrity.liveTradingBlocked) {
          setFeedback({
            ok: false,
            text: `Blocked for your safety: ${liveIntegrity.reasons.map(formatIntegrityReasonLabel).join(', ') || 'device integrity check failed'}.`,
          });
          return;
        }
      }
      const effectiveToken = await resolveLiveAuthToken();
      if (!effectiveToken) {
        setFeedback({ ok: false, text: 'Cloud session expired. Please sign in again.' });
        return;
      }
      const integrityHeaders = await buildPlayIntegrityAttestationHeaders(
        workerUrl,
        effectiveToken,
        '/api/coindcx/preferences',
      );
      const res = await updateCoinDcxLivePrefs(
        workerUrl,
        effectiveToken,
        {
          defaultMarginCurrency: marginCurrency,
          defaultLeverage: leverage,
          defaultMarginMode: marginMode,
        },
        integrityHeaders,
      );
      if (res.ok && res.status) {
        triggerMobileHaptic('success', hapticsEnabled);
        onUpdated(res.status);
        setFeedback({ ok: true, text: `Saved defaults: ${marginCurrency} · ${marginMode.toUpperCase()} · ${leverage}x.` });
      } else {
        setFeedback({ ok: false, text: res.error || 'Unable to update preferences.' });
      }
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to save preferences.' });
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  };

  const parseValidatedCap = (
    raw: string,
    label: string,
    minVal: number,
    maxVal: number,
    integer = false,
  ): { ok: true; value: number | null } | { ok: false; error: string } => {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: null };
    if (!/^\d+(\.\d+)?$/.test(trimmed)) {
      return {
        ok: false,
        error: `${label} must be a plain positive number (no commas, symbols, or negatives) — leave blank to disable.`,
      };
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < minVal || n > maxVal) {
      return {
        ok: false,
        error: `${label} must be between ${minVal.toLocaleString('en-IN')} and ${maxVal.toLocaleString('en-IN')} (or blank to disable).`,
      };
    }
    if (integer && !Number.isInteger(n)) {
      return { ok: false, error: `${label} must be a whole number.` };
    }
    return { ok: true, value: integer ? n : Math.round(n * 100) / 100 };
  };

  const handleSaveRiskCaps = async (killSwitchHoursOverride?: number) => {
    if (busyRef.current || !hasSession) return;
    const isEmergencyPause = typeof killSwitchHoursOverride === 'number' && killSwitchHoursOverride > 0;

    // Require loaded server state before saving cap edits so failed GET never wipes caps to blank!
    if (killSwitchHoursOverride === undefined && !riskCapsLoaded) {
      setFeedback({
        ok: false,
        text: 'Current risk caps have not loaded yet. Tap Retry before saving changes.',
      });
      return;
    }

    // Validate cap inputs strictly BEFORE prompting biometrics or hitting network
    let validatedPayload: {
      enabled?: boolean;
      maxOrderNotionalInr?: number | null;
      maxDailyOrderNotionalInr?: number | null;
      maxDailyOrders?: number | null;
      maxLeverage?: number | null;
      killSwitchHours?: number | null;
    };
    if (killSwitchHoursOverride !== undefined) {
      validatedPayload = { killSwitchHours: killSwitchHoursOverride };
    } else {
      const pOrder = parseValidatedCap(maxOrderInrInput, 'Max Per-Order (₹)', 100, 100_000_000);
      if (!pOrder.ok) {
        setFeedback({ ok: false, text: pOrder.error });
        return;
      }
      const pDaily = parseValidatedCap(maxDailyInrInput, 'Max Daily Exposure (₹)', 100, 500_000_000);
      if (!pDaily.ok) {
        setFeedback({ ok: false, text: pDaily.error });
        return;
      }
      if (pOrder.value !== null && pDaily.value !== null && pOrder.value > pDaily.value) {
        setFeedback({ ok: false, text: 'Max Per-Order (₹) cannot exceed Max Daily Exposure (₹).' });
        return;
      }
      const pOrders = parseValidatedCap(maxDailyOrdersInput, 'Max Daily Orders', 1, 1000, true);
      if (!pOrders.ok) {
        setFeedback({ ok: false, text: pOrders.error });
        return;
      }
      const pLev = parseValidatedCap(maxLeverageCapInput, 'Max Leverage (x)', 1, 200, true);
      if (!pLev.ok) {
        setFeedback({ ok: false, text: pLev.error });
        return;
      }
      validatedPayload = {
        enabled: true,
        maxOrderNotionalInr: pOrder.value,
        maxDailyOrderNotionalInr: pDaily.value,
        maxDailyOrders: pOrders.value,
        maxLeverage: pLev.value,
      };
    }

    // Tier 2 Device Integrity Gate on loosening/modifying guardrails or resuming Kill Switch
    // (Emergency Pause > 0 always remains instant & unblocked!)
    if (!isEmergencyPause && deviceIntegrityBlocked) {
      setFeedback({
        ok: false,
        text: 'Modifying risk caps or resuming live trading is blocked because device integrity risks were detected.',
      });
      return;
    }

    busyRef.current = true;
    setBusyAction('risk');
    setFeedback(null);
    try {
      if (!isEmergencyPause) {
        if (isNativeCapacitorApp()) {
          const liveIntegrity = await getNativeDeviceIntegrityStatus();
          if (!liveIntegrity.ok || liveIntegrity.liveTradingBlocked) {
            setFeedback({
              ok: false,
              text: `Blocked for your safety: ${liveIntegrity.reasons.map(formatIntegrityReasonLabel).join(', ') || 'device integrity check failed'}.`,
            });
            return;
          }
        }
        const bioErr = await requireNativeBiometricGate(
          killSwitchHoursOverride === 0 ? 'Resume Live Trading' : 'Update Trading Risk Caps',
          'Verify identity before modifying live trading guardrails',
        );
        if (bioErr) {
          setFeedback({ ok: false, text: bioErr });
          return;
        }
      }
      const effectiveToken = await resolveLiveAuthToken();
      if (!effectiveToken) {
        setFeedback({ ok: false, text: 'Cloud session expired. Please sign in again.' });
        return;
      }
      const integrityHeaders = await buildPlayIntegrityAttestationHeaders(
        workerUrl,
        effectiveToken,
        '/api/security/risk-caps',
      );
      const res = await updateSecurityRiskCaps(workerUrl, effectiveToken, validatedPayload, integrityHeaders);
      if (res.ok && res.caps) {
        triggerMobileHaptic('success', hapticsEnabled);
        setRiskCaps(res.caps);
        setRiskCapsLoaded(true);
        setRiskCapsError(null);
        syncRiskCapInputs(res.caps);
        setFeedback({
          ok: true,
          text:
            killSwitchHoursOverride === 0
              ? 'Live trading Kill Switch cleared. New orders resumed.'
              : isEmergencyPause
                ? `Emergency Kill Switch enabled for ${killSwitchHoursOverride}h — new live orders paused.`
                : 'Server-side trading risk caps saved & logged.',
        });
      } else {
        setFeedback({ ok: false, text: res.error || 'Failed to update trading risk caps.' });
      }
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to save risk caps.' });
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    if (busyRef.current || !hasSession) return;
    busyRef.current = true;
    setBusyAction('disconnect');
    setFeedback(null);
    try {
      const bioErr = await requireNativeBiometricGate(
        'Disconnect CoinDCX API',
        'Verify identity before erasing saved exchange credentials',
      );
      if (bioErr) {
        setFeedback({ ok: false, text: bioErr });
        return;
      }
      const effectiveToken = await resolveLiveAuthToken();
      if (!effectiveToken) {
        setFeedback({ ok: false, text: 'Cloud session expired. Please sign in again.' });
        return;
      }
      const res = await disconnectCoinDcxLiveApi(workerUrl, effectiveToken);
      if (res.ok) {
        triggerMobileHaptic('medium', hapticsEnabled);
        setRiskCaps(null);
        setRiskCapsLoaded(false);
        setRiskCapsOpen(false);
        syncRiskCapInputs(null);
        onUpdated({
          connected: false,
          verified: false,
          maskedKey: null,
          clientLabel: null,
          defaultMarginCurrency: 'INR',
          defaultLeverage: 5,
          defaultMarginMode: 'isolated',
          connectedAtMs: null,
          updatedAtMs: null,
        });
        setFeedback({ ok: true, text: res.message || 'CoinDCX keys deleted.' });
      } else {
        setFeedback({ ok: false, text: res.error || 'Failed to disconnect CoinDCX.' });
      }
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to disconnect CoinDCX.' });
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  };

  const killSwitchRemainingLabel = (() => {
    if (!riskCaps?.killSwitchActive || !riskCaps.cooldownUntilMs) return '';
    const remMs = Math.max(0, riskCaps.cooldownUntilMs - Date.now());
    const totalMins = Math.max(1, Math.ceil(remMs / 60_000));
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    return hrs > 0 ? `${hrs}h ${mins}m left` : `${mins}m left`;
  })();

  return (
    <div
      data-testid="mobile-coindcx-connect-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Connect CoinDCX Live Trading API"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9998,
        backgroundColor: 'rgba(2, 6, 23, 0.72)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 520,
          maxHeight: '88dvh',
          display: 'flex',
          flexDirection: 'column',
          borderTopLeftRadius: 18,
          borderTopRightRadius: 18,
          backgroundColor: P.surface,
          borderTop: `1px solid ${P.borderStrong}`,
          boxShadow: '0 -12px 32px rgba(0,0,0,0.45)',
          overflow: 'hidden',
          ...sheetSwipe.dragStyle,
        }}
      >
        <div
          {...sheetSwipe.handleTouchHandlers}
          style={{
            display: 'flex',
            justifyContent: 'center',
            padding: '10px 0 4px',
            touchAction: 'none',
            cursor: 'grab',
          }}
        >
          <div style={{ width: 38, height: 4, borderRadius: 99, backgroundColor: P.borderStrong }} />
        </div>

        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 14px 12px',
            borderBottom: `1px solid ${P.border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                backgroundColor: 'rgba(245, 158, 11, 0.16)',
                border: '1px solid rgba(245, 158, 11, 0.45)',
                color: '#F59E0B',
                display: 'grid',
                placeItems: 'center',
                fontWeight: 900,
                fontSize: 13,
              }}
            >
              CX
            </div>
            <div>
              <div style={{ fontSize: 14.5, fontWeight: 800, color: P.textStrong }}>
                CoinDCX Real Trading (API)
              </div>
              <div style={{ fontSize: 11, color: isConnected ? P.green : P.muted, fontWeight: 600 }}>
                {isConnected
                  ? `Connected · ${status?.clientLabel || status?.maskedKey || 'Verified'}`
                  : 'Spot & Perpetual Futures · HMAC-SHA256'}
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close CoinDCX API Modal"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              border: `1px solid ${P.border}`,
              backgroundColor: P.surfaceAlt,
              color: P.text,
              display: 'grid',
              placeItems: 'center',
              cursor: busy ? 'not-allowed' : 'pointer',
              opacity: busy ? 0.5 : 1,
            }}
          >
            <X size={16} />
          </button>
        </div>

        {deviceIntegrityBlocked && (
          <div
            data-testid="mobile-coindcx-integrity-block-banner"
            style={{
              margin: '10px 14px 0',
              padding: '10px 12px',
              borderRadius: 11,
              backgroundColor: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid rgba(239, 68, 68, 0.45)',
              color: '#fca5a5',
              fontSize: 11.5,
              lineHeight: 1.45,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
            }}
          >
            <ShieldAlert size={16} color="#ef4444" style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <div style={{ fontWeight: 800, color: '#fecaca', marginBottom: 2 }}>
                Live API Linking Blocked (Device Integrity Alert)
              </div>
              <div>
                {deviceIntegrityReasons.length > 0
                  ? deviceIntegrityReasons.map(formatIntegrityReasonLabel).join(' · ')
                  : 'Rooted, hooked, or debugged runtime detected. Use a clean non-rooted device for real-money trading.'}
              </div>
            </div>
          </div>
        )}

        {/* Vela Connect | Terms & Fees Pill Tabs */}
        <div
          style={{
            padding: '10px 14px 0',
            flexShrink: 0,
          }}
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
              data-testid="mobile-coindcx-tab-connect"
              onClick={() => setSheetTab('connect')}
              style={{
                padding: '7px 8px',
                borderRadius: 8,
                border: sheetTab === 'connect' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                backgroundColor: sheetTab === 'connect' ? P.surfaceAlt : 'transparent',
                color: sheetTab === 'connect' ? P.textStrong : P.muted,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Connect
            </button>
            <button
              type="button"
              data-testid="mobile-coindcx-tab-terms"
              onClick={() => setSheetTab('terms')}
              style={{
                padding: '7px 8px',
                borderRadius: 8,
                border: sheetTab === 'terms' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
                backgroundColor: sheetTab === 'terms' ? P.surfaceAlt : 'transparent',
                color: sheetTab === 'terms' ? P.textStrong : P.muted,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Terms &amp; Fees
            </button>
          </div>
        </div>

        {/* Body */}
        <div
          style={{
            padding: '12px 14px calc(16px + env(safe-area-inset-bottom, 0px))',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {sheetTab === 'terms' && coindcxMeta ? (
            <div
              data-testid="mobile-coindcx-terms-view"
              style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 12, color: P.text }}
            >
              <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 4 }}>
                  Brokerage &amp; Exchange Fees
                </div>
                <div style={{ lineHeight: 1.45 }}>{coindcxMeta.termsAndFees.brokerageSummary}</div>
              </div>
              <div style={{ padding: 11, borderRadius: 10, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 4 }}>
                  Supported Markets &amp; Session Policy
                </div>
                <div style={{ lineHeight: 1.45 }}>{coindcxMeta.termsAndFees.segments}</div>
                <div style={{ fontSize: 11, color: P.muted, marginTop: 4, lineHeight: 1.45 }}>
                  {coindcxMeta.termsAndFees.sessionPolicy}
                </div>
              </div>
              <div
                style={{
                  padding: 11,
                  borderRadius: 10,
                  backgroundColor: 'rgba(245,158,11,0.12)',
                  border: '1px solid rgba(245,158,11,0.35)',
                  color: '#FCD34D',
                  fontSize: 11,
                  lineHeight: 1.5,
                }}
              >
                <strong style={{ display: 'block', marginBottom: 3 }}>Risk &amp; Regulatory Notice</strong>
                {coindcxMeta.termsAndFees.riskNotice}
              </div>
              <button
                type="button"
                onClick={() => void openNativeExternalBrowser(COINDCX_API_DASHBOARD_URL)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  padding: '9px 12px',
                  borderRadius: 10,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  color: P.accentText,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <ExternalLink size={14} />
                Open CoinDCX API Dashboard
              </button>
            </div>
          ) : (
            <>
          {/* Safety Banner */}
          <div
            style={{
              padding: '10px 11px',
              borderRadius: 10,
              backgroundColor: 'rgba(245, 158, 11, 0.10)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
            }}
          >
            <ShieldAlert size={16} color="#F59E0B" style={{ flexShrink: 0, marginTop: 1 }} />
            <div style={{ fontSize: 11, color: P.text, lineHeight: 1.45 }}>
              <strong style={{ color: '#F59E0B' }}>Real Money Safety:</strong> CoinDCX API Dashboard me sirf{' '}
              <strong>Read + Trade (Spot/Futures)</strong> enable karein. <strong>Withdrawals OFF</strong> rakhein.
              Keys per-user AES-256-GCM encrypted store hoti hain.
            </div>
          </div>

          <button
            type="button"
            onClick={() => void openNativeExternalBrowser(COINDCX_API_DASHBOARD_URL)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              padding: '9px 12px',
              borderRadius: 10,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.inputBg,
              color: P.accentText,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <ExternalLink size={14} />
            Open CoinDCX API Dashboard
          </button>

          {/* Default Futures Margin & Leverage */}
          <div
            style={{
              padding: 11,
              borderRadius: 12,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: P.textStrong }}>
                Futures Margin Wallet
              </span>
              <div style={{ display: 'inline-flex', gap: 5 }}>
                {(['INR', 'USDT'] as const).map((ccy) => {
                  const active = marginCurrency === ccy;
                  return (
                    <button
                      key={ccy}
                      type="button"
                      data-testid={`coindcx-margin-${ccy}`}
                      onClick={() => {
                        setMarginCurrency(ccy);
                        if (ccy === 'INR' && marginMode === 'crossed') {
                          setMarginMode('isolated');
                        }
                      }}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 7,
                        border: `1px solid ${active ? '#F59E0B' : P.borderStrong}`,
                        backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.surface,
                        color: active ? '#F59E0B' : P.text,
                        fontSize: 11,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      {ccy === 'INR' ? '₹ INR' : '$ USDT'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: P.textStrong }}>
                Futures Margin Mode
              </span>
              <div style={{ display: 'inline-flex', gap: 5 }}>
                {(['isolated', 'crossed'] as const).map((mm) => {
                  const active = marginMode === mm;
                  const disabledCross = mm === 'crossed' && marginCurrency === 'INR';
                  return (
                    <button
                      key={mm}
                      type="button"
                      data-testid={`coindcx-mode-${mm}`}
                      disabled={disabledCross}
                      title={disabledCross ? 'Cross margin is supported on USDT Futures only' : undefined}
                      onClick={() => {
                        if (!disabledCross) setMarginMode(mm);
                      }}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 7,
                        border: `1px solid ${active ? '#F59E0B' : P.borderStrong}`,
                        backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.surface,
                        color: disabledCross ? P.muted : active ? '#F59E0B' : P.text,
                        opacity: disabledCross ? 0.45 : 1,
                        fontSize: 11,
                        fontWeight: 800,
                        cursor: disabledCross ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {mm === 'isolated' ? 'Isolated (Safe)' : disabledCross ? 'Cross (USDT)' : 'Cross'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: P.textStrong }}>
                  Fallback Default Leverage
                </span>
                <span style={{ fontSize: 12, fontWeight: 800, color: '#F59E0B' }}>{leverage}x</span>
              </div>
              <div style={{ fontSize: 10.5, color: P.muted, lineHeight: 1.35 }}>
                Per-script leverage (e.g. BTC 150x, AAVE 100x, TRUMP 30x) is set directly on the Chart Quick Order Bar, Limit Order Lines &amp; Order Sheet.
              </div>
              <input
                type="range"
                aria-label="Default Futures Leverage"
                min={1}
                max={150}
                step={1}
                value={leverage}
                onChange={(e) => setLeverage(Math.min(150, Math.max(1, Math.round(Number(e.target.value) || 1))))}
                style={{ width: '100%', accentColor: '#F59E0B', cursor: 'pointer' }}
              />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 3 }}>
                {LEVERAGE_PRESETS.map((lv) => {
                  const active = leverage === lv;
                  return (
                    <button
                      key={lv}
                      type="button"
                      onClick={() => setLeverage(lv)}
                      style={{
                        padding: '5px 1px',
                        borderRadius: 7,
                        border: `1px solid ${active ? '#F59E0B' : P.border}`,
                        backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.surface,
                        color: active ? '#F59E0B' : P.text,
                        fontSize: 10,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      {lv}x
                    </button>
                  );
                })}
              </div>
            </div>

            {isConnected && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSavePrefs()}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: `1px solid ${P.accent}`,
                  backgroundColor: P.accentSoft,
                  color: P.accentText,
                  fontSize: 11.5,
                  fontWeight: 800,
                  cursor: busy ? 'wait' : 'pointer',
                }}
              >
                {busy ? 'Saving...' : 'Save Margin & Leverage Defaults'}
              </button>
            )}
          </div>

          {/* API Key + Secret Inputs */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>
                {isConnected ? 'Replace CoinDCX API Key (optional)' : 'CoinDCX API Key'}
              </span>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                data-testid="coindcx-api-key-input"
                placeholder="Paste CoinDCX API Key"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                style={{
                  padding: '10px 11px',
                  borderRadius: 9,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  color: P.textStrong,
                  fontSize: 12.5,
                  outline: 'none',
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>
                {isConnected ? 'Replace CoinDCX API Secret (optional)' : 'CoinDCX API Secret'}
              </span>
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                data-testid="coindcx-api-secret-input"
                placeholder="Paste CoinDCX API Secret"
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
                style={{
                  padding: '10px 11px',
                  borderRadius: 9,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  color: P.textStrong,
                  fontSize: 12.5,
                  outline: 'none',
                }}
              />
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 9,
                backgroundColor: withdrawOffChecked ? 'rgba(16,185,129,0.1)' : 'rgba(245,158,11,0.1)',
                border: `1px solid ${withdrawOffChecked ? 'rgba(16,185,129,0.35)' : 'rgba(245,158,11,0.35)'}`,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid="mobile-coindcx-withdraw-off-checkbox"
                checked={withdrawOffChecked}
                onChange={(e) => setWithdrawOffChecked(e.target.checked)}
                style={{ marginTop: 2, accentColor: P.green }}
              />
              <span style={{ fontSize: 11, color: P.text, lineHeight: 1.4 }}>
                <strong style={{ color: P.textStrong }}>Withdraw Permission OFF Attestation:</strong> I confirm{' '}
                <strong>Withdrawals are DISABLED</strong> on this CoinDCX API key (Trade + Read only).
              </span>
            </label>

            {/* Collapsible "Where do I find my key?" Guide */}
            {coindcxMeta && (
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
                  data-testid="mobile-coindcx-where-key-btn"
                  onClick={() => setWhereKeyOpen((v) => !v)}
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
                  {whereKeyOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                {whereKeyOpen && (
                  <div
                    data-testid="mobile-coindcx-where-key-content"
                    style={{ padding: '0 11px 10px', fontSize: 11, color: P.muted, lineHeight: 1.5 }}
                  >
                    <ol style={{ margin: 0, paddingLeft: 16 }}>
                      {coindcxMeta.whereToFindKeySteps.map((step, idx) => (
                        <li key={idx} style={{ marginBottom: 3 }}>
                          {step}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Tier 3: Server-Side Trading Risk Caps & Emergency Kill Switch */}
          {isConnected && (
            <div
              data-testid="mobile-coindcx-risk-caps-card"
              style={{
                padding: '10px 12px',
                borderRadius: 11,
                backgroundColor: P.surfaceAlt,
                border: `1px solid ${riskCaps?.killSwitchActive ? 'rgba(239,68,68,0.55)' : P.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: P.textStrong }}>
                    Trading Risk Caps &amp; Kill Switch
                  </div>
                  <div style={{ fontSize: 10, color: riskCapsError ? '#fca5a5' : P.muted }}>
                    {riskCapsLoading
                      ? 'Loading server risk caps & daily usage...'
                      : riskCapsError
                        ? `Unable to load caps: ${riskCapsError}`
                        : `Today: ${riskCaps?.todayOrderCount ?? 0} live orders · ₹${Math.round(riskCaps?.todayNotionalInr ?? 0).toLocaleString('en-IN')} exposure`}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  {riskCapsError && (
                    <button
                      type="button"
                      data-testid="mobile-coindcx-risk-caps-retry"
                      disabled={riskCapsLoading}
                      onClick={() => void loadRiskCapsFromServer()}
                      style={{
                        padding: '4px 8px',
                        borderRadius: 7,
                        border: '1px solid rgba(245,158,11,0.45)',
                        backgroundColor: 'rgba(245,158,11,0.12)',
                        color: '#fbbf24',
                        fontSize: 10,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      Retry
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="mobile-coindcx-risk-caps-toggle"
                    onClick={() => setRiskCapsOpen((v) => !v)}
                    style={{
                      padding: '4px 9px',
                      borderRadius: 7,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.surface,
                      color: P.accentText,
                      fontSize: 10.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    {riskCapsOpen ? 'Hide' : 'Configure'}
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                {riskCaps?.killSwitchActive ? (
                  <button
                    type="button"
                    data-testid="mobile-coindcx-killswitch-resume-btn"
                    disabled={busy || !hasSession}
                    onClick={() => void handleSaveRiskCaps(0)}
                    style={{
                      flex: 1,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: `1px solid ${P.green}`,
                      backgroundColor: 'rgba(16,185,129,0.14)',
                      color: P.green,
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: busy ? 'wait' : 'pointer',
                    }}
                  >
                    {busyAction === 'risk'
                      ? 'Resuming Live Trading...'
                      : `Kill Switch ACTIVE (${killSwitchRemainingLabel || 'paused'}) — Tap to Resume`}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="mobile-coindcx-killswitch-pause-btn"
                    disabled={busy || !hasSession}
                    onClick={() => void handleSaveRiskCaps(24)}
                    style={{
                      flex: 1,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid rgba(239,68,68,0.45)',
                      backgroundColor: 'rgba(239,68,68,0.12)',
                      color: '#fca5a5',
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: busy ? 'wait' : 'pointer',
                    }}
                  >
                    {busyAction === 'risk'
                      ? 'Activating Kill Switch...'
                      : 'Emergency Pause New Live Orders (24h Kill Switch)'}
                  </button>
                )}
              </div>

              {riskCapsOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 2 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ fontSize: 10, color: P.muted, fontWeight: 700 }}>Max Per-Order (₹)</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        data-testid="coindcx-cap-order-inr"
                        placeholder="e.g. 50000"
                        value={maxOrderInrInput}
                        onChange={(e) => setMaxOrderInrInput(e.target.value)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 7,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.inputBg,
                          color: P.textStrong,
                          fontSize: 11.5,
                        }}
                      />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ fontSize: 10, color: P.muted, fontWeight: 700 }}>Max Daily Exposure (₹)</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        data-testid="coindcx-cap-daily-inr"
                        placeholder="e.g. 250000"
                        value={maxDailyInrInput}
                        onChange={(e) => setMaxDailyInrInput(e.target.value)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 7,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.inputBg,
                          color: P.textStrong,
                          fontSize: 11.5,
                        }}
                      />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ fontSize: 10, color: P.muted, fontWeight: 700 }}>Max Daily Orders</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        data-testid="coindcx-cap-daily-orders"
                        placeholder="e.g. 20"
                        value={maxDailyOrdersInput}
                        onChange={(e) => setMaxDailyOrdersInput(e.target.value)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 7,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.inputBg,
                          color: P.textStrong,
                          fontSize: 11.5,
                        }}
                      />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ fontSize: 10, color: P.muted, fontWeight: 700 }}>Max Leverage (x)</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        data-testid="coindcx-cap-leverage"
                        placeholder="e.g. 20"
                        value={maxLeverageCapInput}
                        onChange={(e) => setMaxLeverageCapInput(e.target.value)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 7,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.inputBg,
                          color: P.textStrong,
                          fontSize: 11.5,
                        }}
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    data-testid="coindcx-cap-save-btn"
                    disabled={busy || !hasSession || !riskCapsLoaded}
                    onClick={() => void handleSaveRiskCaps()}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: `1px solid ${P.accent}`,
                      backgroundColor: P.accentSoft,
                      color: P.accentText,
                      fontSize: 11.5,
                      fontWeight: 800,
                      cursor: busy ? 'wait' : !riskCapsLoaded ? 'not-allowed' : 'pointer',
                      opacity: !riskCapsLoaded ? 0.55 : 1,
                    }}
                  >
                    {busyAction === 'risk'
                      ? 'Saving Risk Caps...'
                      : !riskCapsLoaded
                        ? 'Load Current Caps First'
                        : 'Save Server Risk Caps'}
                  </button>
                </div>
              )}
            </div>
          )}

          {feedback && (
            <div
              data-testid="coindcx-connect-feedback"
              style={{
                padding: '9px 11px',
                borderRadius: 9,
                backgroundColor: feedback.ok ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)',
                border: `1px solid ${feedback.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
                color: feedback.ok ? P.green : P.red,
                fontSize: 11.5,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: 7,
              }}
            >
              {feedback.ok ? <CheckCircle2 size={15} /> : <ShieldCheck size={15} />}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Action Buttons */}
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              data-testid="coindcx-connect-submit-btn"
              disabled={busy || !hasSession}
              onClick={() => void handleConnect()}
              style={{
                flex: 1,
                padding: '11px 14px',
                borderRadius: 10,
                border: 'none',
                backgroundColor: '#F59E0B',
                color: '#0B0F19',
                fontSize: 12.5,
                fontWeight: 900,
                cursor: busy || !hasSession ? 'not-allowed' : 'pointer',
                opacity: busy || !hasSession ? 0.65 : 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <KeyRound size={15} />
              {busyAction === 'connect'
                ? 'Verifying with CoinDCX...'
                : isConnected
                  ? 'Update & Re-Verify Keys'
                  : 'Verify & Connect CoinDCX'}
            </button>

            {isConnected && (
              <button
                type="button"
                data-testid="coindcx-disconnect-btn"
                disabled={busy}
                onClick={() => void handleDisconnect()}
                style={{
                  padding: '11px 12px',
                  borderRadius: 10,
                  border: '1px solid rgba(239,68,68,0.45)',
                  backgroundColor: 'rgba(239,68,68,0.12)',
                  color: P.red,
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: busy ? 'wait' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                <Trash2 size={14} />
                Remove
              </button>
            )}
          </div>

          {/* Inline Vela Legal Risk Consent Footnote */}
          <div style={{ fontSize: 10.5, color: P.muted, textAlign: 'center', lineHeight: 1.45 }}>
            By clicking &ldquo;{isConnected ? 'Update & Re-Verify Keys' : 'Verify & Connect CoinDCX'}&rdquo; I confirm I&apos;ve read the{' '}
            <button
              type="button"
              onClick={() => setSheetTab('terms')}
              style={{
                background: 'transparent',
                border: 'none',
                color: P.textStrong,
                textDecoration: 'underline',
                fontSize: 10.5,
                fontWeight: 700,
                padding: 0,
                cursor: 'pointer',
              }}
            >
              warning &amp; terms of use
            </button>{' '}
            and accept all real-money crypto trading risks.
          </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
});
