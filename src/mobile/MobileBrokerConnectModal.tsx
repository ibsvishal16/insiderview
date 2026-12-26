import React, { memo, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Link2,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  INDIAN_BROKERS_LIST,
  connectUserBrokerAccount,
  disconnectUserBrokerAccount,
  requestBrokerDirectLoginUrl,
  setPrimaryBrokerAccount,
  type IndianBrokerId,
  type IndianBrokerMeta,
  type UserBrokerConnectionItem,
} from '../services/userBrokerClient';
import { getUnifiedBrokerById } from '../services/trading/brokerCatalog';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import {
  authenticateNativeBiometric,
  formatIntegrityReasonLabel,
  getNativeBiometricStatus,
  getNativeDeviceIntegrityStatus,
  isNativeCapacitorApp,
  openNativeExternalBrowser,
  triggerMobileHaptic,
} from './mobileNativeBridge';
import { useSheetSwipeDismiss } from './useSheetSwipeDismiss';
import type { MobilePalette } from './MobileScreens';

export const MobileBrokerConnectModal: React.FC<{
  open: boolean;
  brokerId: IndianBrokerId | null;
  palette: MobilePalette;
  workerUrl: string;
  authToken: string | null;
  connection: UserBrokerConnectionItem | null;
  hapticsEnabled?: boolean;
  deviceIntegrityBlocked?: boolean;
  deviceIntegrityReasons?: string[];
  onUpdated: (connections: UserBrokerConnectionItem[]) => void;
  onClose: () => void;
}> = memo(({
  open,
  brokerId,
  palette: P,
  workerUrl,
  authToken,
  connection,
  hapticsEnabled = true,
  deviceIntegrityBlocked = false,
  deviceIntegrityReasons = [],
  onUpdated,
  onClose,
}) => {
  const broker: IndianBrokerMeta | null = brokerId
    ? INDIAN_BROKERS_LIST.find((b) => b.id === brokerId) ?? null
    : null;
  const catalogMeta = brokerId ? getUnifiedBrokerById(brokerId) : null;

  const [sheetTab, setSheetTab] = useState<'connect' | 'terms'>('connect');
  const [whereOpen, setWhereOpen] = useState(false);
  const [connectMode, setConnectMode] = useState<'oauth' | 'manual'>('oauth');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [authCodeOrUrl, setAuthCodeOrUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const activeBrokerReqRef = useRef<string | null>(null);
  const sheetSwipe = useSheetSwipeDismiss(
    () => {
      if (!busy) onClose();
    },
    {
      resetKey: `${open}:${brokerId}`,
      onWillDismiss: () => triggerMobileHaptic('light', hapticsEnabled),
    },
  );

  useEffect(() => {
    activeBrokerReqRef.current = open && broker ? broker.id : null;
    if (!open || !broker) return;
    setSheetTab('connect');
    setWhereOpen(false);
    setConnectMode(
      broker.supportsCodeExchange || broker.id === 'samco' || broker.id === 'angelone' || broker.id === 'motilal'
        ? 'oauth'
        : 'manual',
    );
    setFields({});
    setAuthCodeOrUrl('');
    setFeedback(null);
  }, [open, broker]);

  if (!open || !broker) return null;

  const setFieldVal = (key: string, val: string) => {
    setFields((prev) => ({ ...prev, [key]: val }));
  };

  const resolveBrokerAuthToken = async (): Promise<string | null> => {
    const cs = sharedCloudSyncClient.getState();
    if (cs.token || cs.refreshToken) {
      return sharedCloudSyncClient.ensureFreshAccessToken();
    }
    return authToken;
  };

  const handleDirectBrokerLogin = async () => {
    if (busy) return;
    if (!authToken) {
      setFeedback({ ok: false, text: 'Sign in to Cloud Sync first to connect your broker.' });
      return;
    }
    const reqBrokerId = broker.id;
    triggerMobileHaptic('light', hapticsEnabled);
    setBusy(true);
    setFeedback(null);
    try {
      const freshToken = await resolveBrokerAuthToken();
      if (!freshToken) {
        setFeedback({ ok: false, text: 'Cloud session expired. Please sign in again.' });
        return;
      }
      const res = await requestBrokerDirectLoginUrl(workerUrl, freshToken, {
        brokerId: broker.id,
        apiKey: fields.apiKey || fields.appKey,
        appId: fields.appId,
      });
      if (activeBrokerReqRef.current !== reqBrokerId) return;
      if (!res.ok || !res.loginUrl) {
        setFeedback({ ok: false, text: res.error || `Unable to open ${broker.name} login.` });
        return;
      }
      await openNativeExternalBrowser(res.loginUrl);
      if (activeBrokerReqRef.current !== reqBrokerId) return;
      setFeedback({
        ok: true,
        text: res.requiresAppKey
          ? `Opened ${broker.name} Developer Portal. Copy your API Key / Token and paste below.`
          : `Opened ${broker.name} official login. After approval, paste the redirected URL or code below.`,
      });
    } finally {
      if (activeBrokerReqRef.current === reqBrokerId) setBusy(false);
    }
  };

  const requireBrokerBiometricGate = async (title: string, subtitle: string): Promise<string | null> => {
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

  const handleSubmitConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (deviceIntegrityBlocked) {
      setFeedback({
        ok: false,
        text: 'Broker credential linking is blocked because rooted, hooked, or debugged device integrity risks were detected.',
      });
      return;
    }
    if (!authToken) {
      setFeedback({ ok: false, text: 'Sign in first to save encrypted broker credentials.' });
      return;
    }
    const reqBrokerId = broker.id;
    triggerMobileHaptic('light', hapticsEnabled);
    setBusy(true);
    setFeedback(null);
    try {
      // Tier 2 Security: fail-closed live integrity & biometric gate before encrypting broker API credentials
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
      const bioErr = await requireBrokerBiometricGate(
        `Authorize ${broker.name} Link`,
        'Verify identity before encrypting broker API credentials',
      );
      if (bioErr) {
        setFeedback({ ok: false, text: `${bioErr} Credentials were not saved.` });
        return;
      }
      const freshToken = await resolveBrokerAuthToken();
      if (!freshToken) {
        setFeedback({ ok: false, text: 'Cloud session expired. Please sign in again.' });
        return;
      }
      const res = await connectUserBrokerAccount(workerUrl, freshToken, {
        brokerId: broker.id,
        mode: connectMode,
        authCodeOrUrl: authCodeOrUrl.trim() || undefined,
        credentials: fields,
      });
      if (activeBrokerReqRef.current !== reqBrokerId) return;
      if (res.ok) {
        triggerMobileHaptic('success', hapticsEnabled);
        setFeedback({ ok: true, text: res.message || `${broker.name} connected!` });
        if (res.connections) onUpdated(res.connections);
      } else {
        setFeedback({ ok: false, text: res.error || `Could not connect ${broker.name}.` });
      }
    } finally {
      if (activeBrokerReqRef.current === reqBrokerId) setBusy(false);
    }
  };

  const handleSetPrimary = async () => {
    if (busy || !authToken) return;
    const reqBrokerId = broker.id;
    setBusy(true);
    try {
      const freshToken = await resolveBrokerAuthToken();
      if (!freshToken) {
        setFeedback({ ok: false, text: 'Cloud session expired. Please sign in again.' });
        return;
      }
      const res = await setPrimaryBrokerAccount(workerUrl, freshToken, broker.id);
      if (activeBrokerReqRef.current !== reqBrokerId) return;
      if (res.ok && res.connections) {
        triggerMobileHaptic('success', hapticsEnabled);
        onUpdated(res.connections);
        setFeedback({ ok: true, text: `${broker.name} set as your primary Indian data broker.` });
      } else {
        setFeedback({ ok: false, text: res.error || 'Could not update primary broker.' });
      }
    } finally {
      if (activeBrokerReqRef.current === reqBrokerId) setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (busy || !authToken) return;
    const reqBrokerId = broker.id;
    setBusy(true);
    try {
      const bioErr = await requireBrokerBiometricGate(
        `Disconnect ${broker.name}`,
        'Verify identity before erasing saved broker credentials',
      );
      if (bioErr) {
        setFeedback({ ok: false, text: bioErr });
        return;
      }
      const freshToken = await resolveBrokerAuthToken();
      if (!freshToken) {
        setFeedback({ ok: false, text: 'Cloud session expired. Please sign in again.' });
        return;
      }
      const res = await disconnectUserBrokerAccount(workerUrl, freshToken, broker.id);
      if (activeBrokerReqRef.current !== reqBrokerId) return;
      if (res.ok && res.connections) {
        triggerMobileHaptic('medium', hapticsEnabled);
        onUpdated(res.connections);
        setFeedback({ ok: true, text: `${broker.name} disconnected & credentials permanently erased.` });
      } else {
        setFeedback({ ok: false, text: res.error || 'Unable to disconnect broker.' });
      }
    } finally {
      if (activeBrokerReqRef.current === reqBrokerId) setBusy(false);
    }
  };

  return (
    <div
      data-testid="mobile-broker-connect-modal"
      className="iv-backdrop-enter"
      onClick={() => {
        if (!busy) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 95,
        backgroundColor: 'rgba(2, 6, 15, 0.72)',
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
          maxWidth: 480,
          maxHeight: '88dvh',
          overflowY: 'auto',
          backgroundColor: P.surface,
          borderTop: `1px solid ${P.borderStrong}`,
          borderRadius: '16px 16px 0 0',
          padding: '6px 14px calc(18px + env(safe-area-inset-bottom, 0px))',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          boxShadow: '0 -14px 40px rgba(0,0,0,0.55)',
          ...sheetSwipe.dragStyle,
        }}
      >
        {/* Bottom-sheet Drag Handle */}
        <div
          {...sheetSwipe.handleTouchHandlers}
          data-testid="broker-sheet-drag-handle"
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
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 30,
                height: 30,
                borderRadius: 9,
                backgroundColor: `${broker.accentColor}22`,
                border: `1px solid ${broker.accentColor}66`,
                color: broker.accentColor,
                display: 'grid',
                placeItems: 'center',
                fontSize: 12,
                fontWeight: 900,
              }}
            >
              {broker.shortName.slice(0, 2).toUpperCase()}
            </span>
            <div>
              <div style={{ fontSize: 14, fontWeight: 800, color: P.textStrong }}>
                Connect {broker.name}
              </div>
              <div style={{ fontSize: 10.5, color: P.muted }}>
                {broker.apiLabel} · Connect for Personal NSE Live Data
              </div>
            </div>
          </div>
          <button
            type="button"
            data-testid="mobile-broker-modal-close"
            aria-label="Close Broker Connect"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            style={{
              width: 34,
              height: 34,
              borderRadius: 9,
              border: `1px solid ${P.border}`,
              backgroundColor: P.inputBg,
              color: P.muted,
              display: 'grid',
              placeItems: 'center',
              cursor: busy ? 'not-allowed' : 'pointer',
              flexShrink: 0,
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Vela Connect | Terms & Fees Pill Tabs */}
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
            data-testid="mobile-broker-tab-connect"
            onClick={() => setSheetTab('connect')}
            style={{
              padding: '6px 8px',
              borderRadius: 7,
              border: sheetTab === 'connect' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
              backgroundColor: sheetTab === 'connect' ? P.surfaceAlt : 'transparent',
              color: sheetTab === 'connect' ? P.textStrong : P.muted,
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            Connect
          </button>
          <button
            type="button"
            data-testid="mobile-broker-tab-terms"
            onClick={() => setSheetTab('terms')}
            style={{
              padding: '6px 8px',
              borderRadius: 7,
              border: sheetTab === 'terms' ? `1px solid ${P.borderStrong}` : '1px solid transparent',
              backgroundColor: sheetTab === 'terms' ? P.surfaceAlt : 'transparent',
              color: sheetTab === 'terms' ? P.textStrong : P.muted,
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            Terms &amp; Fees
          </button>
        </div>

        {sheetTab === 'terms' && catalogMeta ? (
          <div data-testid="mobile-broker-terms-panel" style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 11.5, color: P.text }}>
            <div style={{ padding: 10, borderRadius: 9, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                Brokerage &amp; Tariff
              </div>
              <div>{catalogMeta.termsAndFees.brokerageSummary}</div>
            </div>
            <div style={{ padding: 10, borderRadius: 9, backgroundColor: P.inputBg, border: `1px solid ${P.border}` }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', marginBottom: 3 }}>
                Segments &amp; Session Policy
              </div>
              <div>{catalogMeta.termsAndFees.segments}</div>
              <div style={{ fontSize: 10.5, color: P.muted, marginTop: 3 }}>{catalogMeta.termsAndFees.sessionPolicy}</div>
            </div>
            <div
              style={{
                padding: 10,
                borderRadius: 9,
                backgroundColor: 'rgba(245,158,11,0.12)',
                border: '1px solid rgba(245,158,11,0.35)',
                color: '#FCD34D',
                fontSize: 11,
                lineHeight: 1.45,
              }}
            >
              <strong>Risk Warning:</strong> {catalogMeta.termsAndFees.riskNotice}
            </div>
          </div>
        ) : (
        <>
        {deviceIntegrityBlocked && (
          <div
            data-testid="mobile-broker-integrity-block-banner"
            style={{
              padding: '9px 11px',
              borderRadius: 10,
              backgroundColor: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid rgba(239, 68, 68, 0.45)',
              color: '#fca5a5',
              fontSize: 11,
              lineHeight: 1.45,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
            }}
          >
            <ShieldAlert size={15} color="#ef4444" style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <div style={{ fontWeight: 800, color: '#fecaca', marginBottom: 2 }}>
                Broker Credential Linking Blocked
              </div>
              <div>
                {deviceIntegrityReasons.length > 0
                  ? deviceIntegrityReasons.map(formatIntegrityReasonLabel).join(' · ')
                  : 'Rooted, hooked, or debugged runtime detected. Use a clean device to link broker API keys.'}
              </div>
            </div>
          </div>
        )}

        {/* Connected Status Banner */}
        {connection?.connected && (
          <div
            data-testid="mobile-broker-connected-banner"
            style={{
              padding: '8px 10px',
              borderRadius: 9,
              backgroundColor: 'rgba(16,185,129,0.12)',
              border: '1px solid rgba(16,185,129,0.38)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: P.green }}>
              <CheckCircle2 size={14} />
              <span>
                Connected ({connection.clientLabel || broker.shortName})
                {connection.isPrimary ? ' · Primary' : ''}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 5 }}>
              {!connection.isPrimary && (
                <button
                  type="button"
                  data-testid="mobile-broker-set-primary-btn"
                  disabled={busy}
                  onClick={() => void handleSetPrimary()}
                  style={{
                    padding: '4px 7px',
                    borderRadius: 6,
                    border: `1px solid ${P.accent}`,
                    backgroundColor: P.accentSoft,
                    color: P.accentText,
                    fontSize: 10,
                    fontWeight: 800,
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
                data-testid="mobile-broker-disconnect-btn"
                disabled={busy}
                onClick={() => void handleDisconnect()}
                style={{
                  padding: '4px 7px',
                  borderRadius: 6,
                  border: '1px solid rgba(239,68,68,0.45)',
                  backgroundColor: 'rgba(239,68,68,0.14)',
                  color: P.red,
                  fontSize: 10,
                  fontWeight: 800,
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

        {/* Mode Tabs: Direct Broker Login vs Manual Token/API Connect (only when broker supports OAuth/login) */}
        {(broker.supportsCodeExchange || broker.id === 'samco' || broker.id === 'angelone' || broker.id === 'motilal') && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button
            type="button"
            data-testid="mobile-broker-mode-oauth"
            onClick={() => setConnectMode('oauth')}
            style={{
              padding: '7px 8px',
              borderRadius: 8,
              border: `1px solid ${connectMode === 'oauth' ? broker.accentColor : P.border}`,
              backgroundColor: connectMode === 'oauth' ? `${broker.accentColor}22` : P.inputBg,
              color: connectMode === 'oauth' ? P.textStrong : P.muted,
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
            }}
          >
            <Link2 size={13} /> Direct Login
          </button>
          <button
            type="button"
            data-testid="mobile-broker-mode-manual"
            onClick={() => setConnectMode('manual')}
            style={{
              padding: '7px 8px',
              borderRadius: 8,
              border: `1px solid ${connectMode === 'manual' ? broker.accentColor : P.border}`,
              backgroundColor: connectMode === 'manual' ? `${broker.accentColor}22` : P.inputBg,
              color: connectMode === 'manual' ? P.textStrong : P.muted,
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
            }}
          >
            <KeyRound size={13} /> Manual Token
          </button>
        </div>
        )}

        <div style={{ fontSize: 11, color: P.muted, lineHeight: 1.45 }}>
          {broker.oauthHint}
        </div>

        {/* Official Broker Portal / Direct Login Launcher */}
        <button
          type="button"
          data-testid="mobile-broker-open-login-btn"
          disabled={busy}
          onClick={() => void handleDirectBrokerLogin()}
          style={{
            width: '100%',
            padding: '9px 12px',
            borderRadius: 9,
            border: `1px solid ${broker.accentColor}`,
            backgroundColor: `${broker.accentColor}1E`,
            color: P.textStrong,
            fontSize: 12,
            fontWeight: 800,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
          }}
        >
          <ExternalLink size={13} color={broker.accentColor} />
          <span>{broker.directLoginButtonLabel}</span>
        </button>

        {/* Credential Inputs Form */}
        <form onSubmit={(e) => void handleSubmitConnect(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {broker.fields.map((f) => {
            if (connectMode === 'oauth' && broker.supportsCodeExchange && f.key === 'accessToken') {
              return null;
            }
            if (connectMode === 'oauth' && (broker.id === 'angelone' || broker.id === 'motilal') && f.key === 'accessToken') {
              return null;
            }
            if (connectMode === 'oauth' && broker.id === 'samco' && f.key === 'sessionToken') {
              return null;
            }
            if (connectMode === 'manual' && broker.id === 'samco' && (f.key === 'password' || f.key === 'yob')) {
              return null;
            }
            if (connectMode === 'manual' && (broker.id === 'angelone' || broker.id === 'motilal') && (f.key === 'password' || f.key === 'totp')) {
              return null;
            }
            return (
              <div key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <label style={{ fontSize: 10.5, fontWeight: 700, color: P.muted }}>{f.label}</label>
                <input
                  type={f.secret ? 'password' : 'text'}
                  data-testid={`mobile-broker-field-${f.key}`}
                  value={fields[f.key] || ''}
                  onChange={(e) => setFieldVal(f.key, e.target.value)}
                  placeholder={f.placeholder}
                  autoComplete="off"
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.inputBg,
                    color: P.textStrong,
                    fontSize: 12,
                    outline: 'none',
                  }}
                />
              </div>
            );
          })}

          {connectMode === 'oauth' && broker.supportsCodeExchange && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <label style={{ fontSize: 10.5, fontWeight: 700, color: P.muted }}>
                Paste Redirect URL or Authorization Code
              </label>
              <input
                type="text"
                data-testid="mobile-broker-oauth-code-input"
                value={authCodeOrUrl}
                onChange={(e) => setAuthCodeOrUrl(e.target.value)}
                placeholder="Paste full callback URL or auth_code / request_token"
                autoComplete="off"
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  color: P.textStrong,
                  fontSize: 12,
                  outline: 'none',
                }}
              />
            </div>
          )}

          {feedback && (
            <div
              data-testid="mobile-broker-feedback"
              style={{
                padding: '7px 9px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 700,
                backgroundColor: feedback.ok ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)',
                border: `1px solid ${feedback.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
                color: feedback.ok ? P.green : P.red,
              }}
            >
              {feedback.text}
            </div>
          )}

          <button
            type="submit"
            data-testid="mobile-broker-submit-btn"
            disabled={busy}
            style={{
              width: '100%',
              padding: '10px 14px',
              borderRadius: 9,
              border: 'none',
              backgroundColor: broker.accentColor,
              color: '#FFFFFF',
              fontSize: 12.5,
              fontWeight: 900,
              cursor: busy ? 'wait' : 'pointer',
              opacity: busy ? 0.7 : 1,
            }}
          >
            {busy ? `Connecting ${broker.shortName}...` : `Verify & Connect ${broker.name}`}
          </button>
        </form>

        {/* Collapsible "Where do I find my key?" guide */}
        {catalogMeta && (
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
              data-testid="mobile-broker-where-key-btn"
              onClick={() => setWhereOpen((v) => !v)}
              style={{
                width: '100%',
                padding: '8px 10px',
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
              {whereOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            {whereOpen && (
              <div style={{ padding: '0 10px 9px', fontSize: 10.5, color: P.muted, lineHeight: 1.45 }}>
                <ol style={{ margin: 0, paddingLeft: 16 }}>
                  {catalogMeta.whereToFindKeySteps.map((step, i) => (
                    <li key={i} style={{ marginBottom: 2 }}>
                      {step}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}

        <div style={{ fontSize: 10, color: P.muted, lineHeight: 1.45 }}>
          By clicking &ldquo;Verify &amp; Connect&rdquo; I confirm I&apos;ve read the{' '}
          <button
            type="button"
            onClick={() => setSheetTab('terms')}
            style={{
              background: 'transparent',
              border: 'none',
              color: P.textStrong,
              fontWeight: 700,
              padding: 0,
              textDecoration: 'underline',
              fontSize: 'inherit',
              cursor: 'pointer',
            }}
          >
            warning &amp; terms
          </button>{' '}
          and accept all risks.
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: P.muted, paddingTop: 2 }}>
          <ShieldCheck size={12} color={P.green} style={{ flexShrink: 0 }} />
          <span>
            {broker.id === 'dhan' ||
            broker.id === 'zerodha' ||
            broker.id === 'upstox' ||
            broker.id === 'angelone' ||
            broker.id === 'motilal'
              ? 'Encrypted with per-user AES-256-GCM. Powers your personal NSE live quotes & live order execution.'
              : 'Encrypted with per-user AES-256-GCM. Used strictly for your personal NSE live quote & chart feed.'}
          </span>
        </div>
        </>
        )}
      </div>
    </div>
  );
});

MobileBrokerConnectModal.displayName = 'MobileBrokerConnectModal';
