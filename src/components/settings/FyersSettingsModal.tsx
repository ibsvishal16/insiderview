import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  RefreshCw,
  Unplug,
  X,
  Key,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../../services/cloudSyncClient';
import {
  disconnectFyersCentralConfig,
  exchangeFyersCentralAuthCode,
  fetchFyersCentralStatus,
  formatFyersExpiryIst,
  refreshFyersCentralToken,
  saveFyersCentralConfig,
  startFyersCentralOAuth,
  type FyersCentralStatus,
} from '../../services/fyersCentralClient';
import { useAppStore } from '../../store/useAppStore';
import type {
  FyersConfigPayload,
  FyersConfigView,
  FyersConnectionTestResult,
} from '../../types/market';

export const FyersSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isFyersSettingsModalOpen);
  const setIsOpen = useAppStore((s) => s.setFyersSettingsModalOpen);
  const bumpProviderConfigVersion = useAppStore((s) => s.bumpProviderConfigVersion);

  const [isLoading, setIsLoading] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isBrowserLoggingIn, setIsBrowserLoggingIn] = useState(false);
  const [isCompletingAuthCode, setIsCompletingAuthCode] = useState(false);
  const [showAuthCodePaste, setShowAuthCodePaste] = useState(false);
  const [authCodeInput, setAuthCodeInput] = useState('');
  const [browserAuthUrl, setBrowserAuthUrl] = useState<string | null>(null);
  const [copiedAuthUrl, setCopiedAuthUrl] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [testResult, setTestResult] = useState<FyersConnectionTestResult | null>(null);

  // Form State
  const [appId, setAppId] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [fyersId, setFyersId] = useState('');
  const [pin, setPin] = useState('');
  const [totpKey, setTotpKey] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [redirectUri, setRedirectUri] = useState('https://trade.fyers.in/api-login/redirect-uri/index.html');

  // Password visibility
  const [showSecret, setShowSecret] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [showTotp, setShowTotp] = useState(false);

  // Active status
  const [configView, setConfigView] = useState<FyersConfigView | null>(null);
  const [centralStatus, setCentralStatus] = useState<FyersCentralStatus | null>(null);
  const [isSyncingCentral, setIsSyncingCentral] = useState(false);
  const [centralAuthCodeInput, setCentralAuthCodeInput] = useState('');
  const [showCentralAuthPaste, setShowCentralAuthPaste] = useState(false);
  const [centralOAuthUrl, setCentralOAuthUrl] = useState<string | null>(null);

  const cloudSyncState = sharedCloudSyncClient.getState();
  const centralWorkerUrl = (cloudSyncState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();

  const loadCentralHubStatus = async () => {
    const status = await fetchFyersCentralStatus(centralWorkerUrl);
    if (status) setCentralStatus(status);
  };

  useEffect(() => {
    if (!isOpen) {
      setTestResult(null);
      setShowAuthCodePaste(false);
      setAuthCodeInput('');
      setBrowserAuthUrl(null);
      setCopiedAuthUrl(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    loadConfig();
    void loadCentralHubStatus();
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  const loadConfig = async () => {
    setIsLoading(true);
    try {
      const cfg = await backendClient.getFyersConfig();
      if (cfg) {
        setConfigView(cfg);
        setAppId(cfg.appId || '');
        setFyersId(cfg.fyersId || '');
        // Never pre-fill masked asterisks into editable secret inputs — show crisp placeholders instead
        setSecretKey('');
        setPin('');
        setTotpKey('');
        setAccessToken('');
        setRedirectUri(cfg.redirectUri || 'https://trade.fyers.in/api-login/redirect-uri/index.html');
        if (!cfg.hasSession && cfg.lastError) {
          setTestResult({
            success: false,
            message: cfg.lastError,
          });
        }
      }
    } catch (err) {
      setTestResult({
        success: false,
        message: err instanceof Error ? err.message : 'Failed to load FYERS configuration.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen) return null;

  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const payload: Partial<FyersConfigPayload> = {
        appId: appId.trim(),
        secretKey: secretKey.trim() || undefined,
        fyersId: fyersId.trim(),
        pin: pin.trim() || undefined,
        totpKey: totpKey.trim() || undefined,
        accessToken: accessToken.trim() || undefined,
        redirectUri: redirectUri.trim() || undefined,
      };
      const res = await backendClient.testFyersConnection(payload);
      setTestResult(res);
      if (res.success) {
        bumpProviderConfigVersion();
      }
      try {
        const cfg = await backendClient.getFyersConfig();
        if (cfg) setConfigView(cfg);
      } catch {
        // ignore
      }
    } catch (err) {
      setTestResult({
        success: false,
        message: err instanceof Error ? err.message : 'FYERS test connection failed',
        error: String(err),
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleBrowserLogin = async () => {
    setIsBrowserLoggingIn(true);
    setTestResult(null);
    try {
      const payload: Partial<FyersConfigPayload> = {
        appId: appId.trim(),
        secretKey: secretKey.trim() || undefined,
        fyersId: fyersId.trim() || undefined,
        pin: pin.trim() || undefined,
        totpKey: totpKey.trim() || undefined,
        redirectUri: redirectUri.trim() || undefined,
      };
      const res = await backendClient.startFyersBrowserLogin(payload);
      setTestResult(res);
      if (res.pendingAuthCode) {
        setShowAuthCodePaste(true);
        setBrowserAuthUrl(res.authUrl || null);
      } else if (res.success && res.authenticated !== false) {
        setShowAuthCodePaste(false);
        setAuthCodeInput('');
        setBrowserAuthUrl(null);
        bumpProviderConfigVersion();
        try {
          const cfg = await backendClient.getFyersConfig();
          if (cfg) setConfigView(cfg);
        } catch {
          // ignore
        }
      }
    } catch (err) {
      setTestResult({
        success: false,
        message: err instanceof Error ? err.message : 'FYERS Browser Login failed',
        error: String(err),
      });
    } finally {
      setIsBrowserLoggingIn(false);
    }
  };

  const handleCompleteAuthCode = async () => {
    if (!authCodeInput.trim()) return;
    setIsCompletingAuthCode(true);
    setTestResult(null);
    try {
      const res = await backendClient.completeFyersAuthCode({
        authCodeOrUrl: authCodeInput.trim(),
        appId: appId.trim(),
        secretKey: secretKey.trim() || undefined,
        fyersId: fyersId.trim() || undefined,
        pin: pin.trim() || undefined,
        totpKey: totpKey.trim() || undefined,
        redirectUri: redirectUri.trim() || undefined,
      });
      setTestResult(res);
      if (res.success) {
        setAuthCodeInput('');
        setShowAuthCodePaste(false);
        bumpProviderConfigVersion();
        try {
          const cfg = await backendClient.getFyersConfig();
          if (cfg) setConfigView(cfg);
        } catch {
          // ignore
        }
      }
    } catch (err) {
      setTestResult({
        success: false,
        message: err instanceof Error ? err.message : 'Failed to exchange FYERS auth code',
        error: String(err),
      });
    } finally {
      setIsCompletingAuthCode(false);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    setTestResult(null);
    try {
      const payload: Partial<FyersConfigPayload> = {
        enabled: true,
        appId: appId.trim(),
        secretKey: secretKey.trim() || undefined,
        fyersId: fyersId.trim(),
        pin: pin.trim() || undefined,
        totpKey: totpKey.trim() || undefined,
        accessToken: accessToken.trim() || undefined,
        redirectUri: redirectUri.trim() || undefined,
      };
      const updated = await backendClient.saveFyersConfig(payload);
      if (updated) {
        setConfigView(updated);
      }
      bumpProviderConfigVersion();
      if (updated && !updated.hasSession) {
        setTestResult({
          success: false,
          message:
            updated.lastError ||
            'Credentials saved, but live session is not active yet. Click "Test & Verify Token" or complete all Auto-TOTP fields.',
        });
        return;
      }
      setIsOpen(false);
    } catch (err) {
      console.error('Failed to save FYERS config:', err);
      setTestResult({
        success: false,
        message: err instanceof Error ? err.message : 'Failed to save FYERS configuration',
        error: String(err),
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSyncToCentralHub = async () => {
    const syncNow = sharedCloudSyncClient.getState();
    if (!syncNow.token) {
      setTestResult({
        success: false,
        message: 'Pehle Cloud Sync (Account -> Cloud Sync) me Sign In karein, fir 1-click Central Auto-Token activate hoga.',
      });
      return;
    }
    if (!appId.trim() || !secretKey.trim() || !fyersId.trim() || !pin.trim() || !totpKey.trim()) {
      setTestResult({
        success: false,
        message: 'Central Auto-Token Hub ke liye neeche sabhi 5 fields (App ID, Secret Key, FYERS ID, 4-Digit PIN, TOTP Key) enter karein.',
      });
      return;
    }
    setIsSyncingCentral(true);
    setTestResult(null);
    try {
      const res = await saveFyersCentralConfig(
        (syncNow.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim(),
        syncNow.token,
        {
          appId: appId.trim(),
          secretKey: secretKey.trim(),
          fyersId: fyersId.trim(),
          pin: pin.trim(),
          totpKey: totpKey.trim(),
          redirectUri: redirectUri.trim() || undefined,
        },
      );
      if (res.status) setCentralStatus(res.status);
      setTestResult({ success: res.ok, message: res.message });
      if (res.ok) {
        bumpProviderConfigVersion();
      }
    } finally {
      setIsSyncingCentral(false);
    }
  };

  const handleRefreshCentralHub = async () => {
    const syncNow = sharedCloudSyncClient.getState();
    if (!syncNow.token) {
      setTestResult({
        success: false,
        message: 'Sign in to Cloud Sync first to refresh the central daily token.',
      });
      return;
    }
    setIsSyncingCentral(true);
    setTestResult(null);
    try {
      const res = await refreshFyersCentralToken(
        (syncNow.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim(),
        syncNow.token,
      );
      if (res.status) setCentralStatus(res.status);
      setTestResult({ success: res.ok, message: res.message });
      if (res.ok) bumpProviderConfigVersion();
    } finally {
      setIsSyncingCentral(false);
    }
  };

  const handleAuthorizeCentralOAuth = async () => {
    const syncNow = sharedCloudSyncClient.getState();
    if (!syncNow.token) {
      setTestResult({
        success: false,
        message: 'Pehle Account -> Cloud Sync me Sign In karein, fir 1-Click FYERS Authorize chalega.',
      });
      return;
    }
    const baseUrl = (syncNow.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
    setIsSyncingCentral(true);
    setTestResult(null);
    try {
      const start = await startFyersCentralOAuth(baseUrl, syncNow.token);
      if (!start.ok || !start.authUrl) {
        setTestResult({ success: false, message: start.error || 'Could not generate FYERS OAuth URL.' });
        return;
      }
      setCentralOAuthUrl(start.authUrl);
      const desktopBridge = (window as unknown as {
        insiderviewDesktop?: { openExternalUrl?: (url: string) => Promise<unknown> };
      }).insiderviewDesktop;
      if (desktopBridge?.openExternalUrl) {
        await desktopBridge.openExternalUrl(start.authUrl).catch(() => window.open(start.authUrl, '_blank', 'noopener'));
      } else {
        window.open(start.authUrl, '_blank', 'noopener');
      }
      if (start.isWorkerCallback) {
        setShowCentralAuthPaste(false);
        setTestResult({
          success: true,
          message: 'Browser me FYERS login approve karein — auto-connect hote hi tab close ho jayega...',
        });
        // Poll status for up to 90s until callback completes
        for (let i = 0; i < 45; i += 1) {
          await new Promise((r) => setTimeout(r, 2_000));
          const latest = await fetchFyersCentralStatus(baseUrl);
          if (latest) {
            setCentralStatus(latest);
            if (latest.connected) {
              setTestResult({
                success: true,
                message: 'FYERS Central Hub LIVE! 15-Day auto-refresh active for Desktop, Mobile & Web.',
              });
              bumpProviderConfigVersion();
              return;
            }
          }
        }
      } else {
        setShowCentralAuthPaste(true);
        setTestResult({
          success: true,
          message: 'Browser me FYERS login complete karein, fir address bar ka Redirect URL neeche paste karke Activate karein (ek baar karte hi 15 din auto-refresh chalega!).',
        });
      }
    } finally {
      setIsSyncingCentral(false);
    }
  };

  const handleExchangeCentralAuthCode = async () => {
    const syncNow = sharedCloudSyncClient.getState();
    if (!syncNow.token || !centralAuthCodeInput.trim()) return;
    setIsSyncingCentral(true);
    setTestResult(null);
    try {
      const res = await exchangeFyersCentralAuthCode(
        (syncNow.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim(),
        syncNow.token,
        centralAuthCodeInput.trim(),
      );
      if (res.status) setCentralStatus(res.status);
      setTestResult({ success: res.ok, message: res.message });
      if (res.ok) {
        setCentralAuthCodeInput('');
        setShowCentralAuthPaste(false);
        bumpProviderConfigVersion();
      }
    } finally {
      setIsSyncingCentral(false);
    }
  };

  const handleDisconnectCentralHub = async () => {
    const syncNow = sharedCloudSyncClient.getState();
    if (!syncNow.token) return;
    setIsSyncingCentral(true);
    setTestResult(null);
    try {
      const res = await disconnectFyersCentralConfig(
        (syncNow.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim(),
        syncNow.token,
      );
      if (res.status) setCentralStatus(res.status);
      setTestResult({ success: res.ok, message: res.message });
      bumpProviderConfigVersion();
    } finally {
      setIsSyncingCentral(false);
    }
  };

  const handleDisconnect = async () => {
    setIsSaving(true);
    try {
      const res = await backendClient.disconnectFyers();
      if (res) {
        setConfigView(res);
        setAppId('');
        setSecretKey('');
        setFyersId('');
        setPin('');
        setTotpKey('');
        setAccessToken('');
        setRedirectUri('https://trade.fyers.in/api-login/redirect-uri/index.html');
        setTestResult(null);
        bumpProviderConfigVersion();
      }
    } catch (err) {
      setTestResult({
        success: false,
        message: err instanceof Error ? err.message : 'Failed to disconnect FYERS.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const hasSecret = Boolean(secretKey.trim() || configView?.hasSecretKey);
  const hasPinVal = Boolean(pin.trim() || configView?.hasPin);
  const hasTotpVal = Boolean(totpKey.trim() || configView?.hasTotpKey);
  const isConnected = Boolean(configView?.hasSession);
  const cooldownMins =
    configView?.cooldownRemainingSec && configView.cooldownRemainingSec > 0
      ? Math.max(1, Math.ceil(configView.cooldownRemainingSec / 60))
      : 0;
  const canBrowserLogin = Boolean(!isSaving && !isTesting && !isBrowserLoggingIn && appId.trim() && hasSecret);
  const isSaveEnabled = Boolean(
    !isSaving &&
      !isTesting &&
      !isBrowserLoggingIn &&
      appId.trim() &&
      ((hasSecret && fyersId.trim() && hasPinVal && hasTotpVal) || accessToken.trim() || configView?.configured),
  );

  return (
    <div
      className="tv-settings-backdrop"
      data-testid="fyers-settings-modal"
      onClick={() => setIsOpen(false)}
    >
      <div
        className="tv-settings-modal"
        style={{
          maxWidth: '560px',
          height: 'auto',
          maxHeight: 'min(680px, calc(100vh - 40px))',
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="tv-settings-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 32,
                height: 32,
                borderRadius: 6,
                background: 'rgba(59, 130, 246, 0.12)',
                color: '#3B82F6',
              }}
            >
              <Globe size={18} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h3 className="tv-settings-title" style={{ fontSize: 15 }}>
                  FYERS API v3 Settings
                </h3>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '2px 8px',
                    borderRadius: 12,
                    background: isConnected
                      ? 'rgba(16, 185, 129, 0.15)'
                      : configView?.configured
                      ? 'rgba(245, 158, 11, 0.15)'
                      : 'rgba(113, 113, 122, 0.2)',
                    color: isConnected ? '#10B981' : configView?.configured ? '#F59E0B' : '#A1A1AA',
                    border: `1px solid ${
                      isConnected
                        ? 'rgba(16, 185, 129, 0.3)'
                        : configView?.configured
                        ? 'rgba(245, 158, 11, 0.3)'
                        : 'rgba(113, 113, 122, 0.3)'
                    }`,
                  }}
                >
                  {isConnected ? 'CONNECTED' : configView?.configured ? 'CONFIGURED' : 'DISCONNECTED'}
                </span>
              </div>
              <div style={{ fontSize: 11, color: '#787b86', marginTop: 2 }}>
                Indian Market &bull; NSE/BSE Equities & Benchmark Indices (High-Depth Historical + WebSocket)
              </div>
            </div>
          </div>
          <button
            type="button"
            className="tv-settings-close-btn"
            onClick={() => setIsOpen(false)}
            title="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Content Body */}
        <div
          style={{
            padding: '16px 20px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            flex: 1,
          }}
        >
          {isLoading ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '40px 0', gap: 10, color: '#787b86' }}>
              <Loader2 className="spin-icon" size={26} color="#3B82F6" />
              <span style={{ fontSize: 12 }}>Loading FYERS configuration...</span>
            </div>
          ) : (
            <>
              {/* Guidance Banner */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  padding: '10px 12px',
                  background: isConnected ? 'rgba(16, 185, 129, 0.08)' : 'rgba(59, 130, 246, 0.08)',
                  border: `1px solid ${isConnected ? 'rgba(16, 185, 129, 0.25)' : 'rgba(59, 130, 246, 0.25)'}`,
                  borderRadius: 6,
                  fontSize: 11.5,
                  color: '#d1d4dc',
                  lineHeight: '1.45',
                }}
              >
                {isConnected ? (
                  <CheckCircle2 size={16} color="#10B981" style={{ flexShrink: 0, marginTop: 1 }} />
                ) : (
                  <Globe size={16} color="#3B82F6" style={{ flexShrink: 0, marginTop: 1 }} />
                )}
                <div>
                  {isConnected ? (
                    <div>
                      <strong style={{ color: '#10B981' }}>Active FYERS Session Connected.</strong>
                      <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 2 }}>
                        High-depth historical candles and live streaming active for NSE & BSE.
                      </div>
                    </div>
                  ) : (
                    <div>
                      FYERS MyAPI dashboard se <strong style={{ color: '#fff' }}>App ID</strong> aur <strong style={{ color: '#fff' }}>Secret Key</strong> enter karein. Platform automated TOTP se bina daily manual intervention ke access token generate aur cache karta hai.
                    </div>
                  )}
                </div>
              </div>

              {/* Centralized Cloud Auto-Token Hub Card (1 Connection -> Desktop + Mobile + Web) */}
              <div
                data-testid="desktop-fyers-central-hub-card"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: '10px 12px',
                  borderRadius: 6,
                  background: centralStatus?.connected ? 'rgba(16, 185, 129, 0.08)' : 'rgba(139, 92, 246, 0.08)',
                  border: `1px solid ${centralStatus?.connected ? 'rgba(16, 185, 129, 0.3)' : 'rgba(139, 92, 246, 0.3)'}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <Cloud size={15} color={centralStatus?.connected ? '#10B981' : '#A78BFA'} style={{ flexShrink: 0 }} />
                    <div style={{ fontSize: 11.5, color: '#d1d4dc', lineHeight: 1.35 }}>
                      <strong style={{ color: centralStatus?.connected ? '#10B981' : '#C4B5FD' }}>
                        Central Cloud Auto-Token Hub (Desktop · Mobile · Web)
                      </strong>
                      <div style={{ fontSize: 10.5, color: '#9ca3af', marginTop: 1 }}>
                        {centralStatus?.connected
                          ? `Active (${centralStatus.fyersIdMasked || 'FYERS'} · ${centralStatus.appIdMasked || 'APP'})${centralStatus.hasRefreshToken ? ' · 15-Day Auto-Refresh ON' : ''} — Token valid until ${formatFyersExpiryIst(centralStatus.expiresAtIso)}`
                          : centralStatus?.configured
                            ? `Secrets linked (${centralStatus.fyersIdMasked || 'FYERS'} · ${centralStatus.appIdMasked || 'APP'}). Ek baar "Authorize FYERS (15-Day Auto-Refresh)" dabayein — fir roz auto-token chalega!`
                            : 'Ek baar neeche 5 fields enter karke Cloud Hub activate karein — Desktop, Mobile & Web sabko bina manual token live FYERS data milega.'}
                      </div>
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: 9.5,
                      fontWeight: 700,
                      padding: '2px 7px',
                      borderRadius: 99,
                      whiteSpace: 'nowrap',
                      background: centralStatus?.connected ? 'rgba(16, 185, 129, 0.16)' : 'rgba(139, 92, 246, 0.18)',
                      color: centralStatus?.connected ? '#10B981' : '#C4B5FD',
                    }}
                  >
                    {centralStatus?.connected ? 'ALL 3 LIVE' : 'CLOUD SYNC'}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {centralStatus?.configured && (
                    <button
                      type="button"
                      data-testid="desktop-fyers-authorize-oauth-btn"
                      disabled={isSyncingCentral || isSaving || isTesting}
                      onClick={() => void handleAuthorizeCentralOAuth()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '0 11px',
                        height: 28,
                        borderRadius: 4,
                        background: '#10B981',
                        border: 'none',
                        color: '#fff',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: isSyncingCentral ? 'wait' : 'pointer',
                        opacity: isSyncingCentral ? 0.7 : 1,
                      }}
                    >
                      {isSyncingCentral ? <Loader2 size={12} className="spin-icon" /> : <ExternalLink size={12} />}
                      {centralStatus.hasRefreshToken ? 'Re-Authorize 15-Day Session' : 'Authorize FYERS (15-Day Auto-Refresh)'}
                    </button>
                  )}

                  {centralStatus?.source !== 'env_secrets' && (
                    <button
                      type="button"
                      data-testid="desktop-fyers-sync-central-btn"
                      disabled={isSyncingCentral || isSaving || isTesting}
                      onClick={() => void handleSyncToCentralHub()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '0 11px',
                        height: 28,
                        borderRadius: 4,
                        background: '#7C3AED',
                        border: 'none',
                        color: '#fff',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: isSyncingCentral ? 'wait' : 'pointer',
                        opacity: isSyncingCentral ? 0.7 : 1,
                      }}
                    >
                      {isSyncingCentral ? <Loader2 size={12} className="spin-icon" /> : <Cloud size={12} />}
                      {centralStatus?.configured ? 'Update Cloud Auto-Token Hub' : 'Save to Cloud Auto-Token (All 3 Devices)'}
                    </button>
                  )}

                  {centralStatus?.configured && (
                    <button
                      type="button"
                      data-testid="desktop-fyers-refresh-central-btn"
                      disabled={isSyncingCentral || isSaving || isTesting}
                      onClick={() => void handleRefreshCentralHub()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '0 10px',
                        height: 28,
                        borderRadius: 4,
                        background: '#2A2E39',
                        border: '1px solid #363A45',
                        color: '#E5E7EB',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: isSyncingCentral ? 'wait' : 'pointer',
                      }}
                    >
                      <RefreshCw size={11} />
                      Refresh Daily Token
                    </button>
                  )}

                  {centralStatus?.configured && centralStatus.source === 'cloud_vault' && (
                    <button
                      type="button"
                      disabled={isSyncingCentral || isSaving || isTesting}
                      onClick={() => void handleDisconnectCentralHub()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '0 8px',
                        height: 28,
                        borderRadius: 4,
                        background: 'transparent',
                        border: '1px solid rgba(239, 68, 68, 0.35)',
                        color: '#F87171',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      <Unplug size={11} />
                      Unlink Cloud
                    </button>
                  )}
                </div>

                {showCentralAuthPaste && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 10.5, color: '#93C5FD' }}>
                      <span>Browser login ke baad Redirect URL (ya auth_code) paste karein:</span>
                      {centralOAuthUrl && (
                        <button
                          type="button"
                          onClick={() => void navigator.clipboard?.writeText(centralOAuthUrl)}
                          style={{ background: 'none', border: 'none', color: '#60A5FA', fontSize: 10.5, cursor: 'pointer', textDecoration: 'underline', padding: 0 }}
                        >
                          Copy Login URL
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        type="text"
                        value={centralAuthCodeInput}
                        onChange={(e) => setCentralAuthCodeInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && centralAuthCodeInput.trim() && !isSyncingCentral) {
                            void handleExchangeCentralAuthCode();
                          }
                        }}
                        placeholder="https://trade.fyers.in/api-login/redirect-uri/index.html?s=ok&code=200&auth_code=eyJ..."
                        className="tv-setting-input"
                        style={{ flex: 1, height: 28, fontSize: 11 }}
                      />
                      <button
                        type="button"
                        disabled={!centralAuthCodeInput.trim() || isSyncingCentral}
                        onClick={() => void handleExchangeCentralAuthCode()}
                        style={{
                          padding: '0 11px',
                          height: 28,
                          borderRadius: 4,
                          background: centralAuthCodeInput.trim() ? '#3B82F6' : '#2A2E39',
                          border: 'none',
                          color: '#fff',
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: centralAuthCodeInput.trim() && !isSyncingCentral ? 'pointer' : 'not-allowed',
                        }}
                      >
                        Activate Hub
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Official Browser OAuth v3 Quick Connect (Opens real Chrome/Edge — RFC 8252) */}
              {!isConnected && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 6,
                    background: cooldownMins > 0 ? 'rgba(245, 158, 11, 0.1)' : 'rgba(16, 185, 129, 0.08)',
                    border: `1px solid ${cooldownMins > 0 ? 'rgba(245, 158, 11, 0.35)' : 'rgba(16, 185, 129, 0.25)'}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <div style={{ fontSize: 11.5, color: '#d1d4dc', lineHeight: 1.4 }}>
                      <strong style={{ color: cooldownMins > 0 ? '#F59E0B' : '#10B981' }}>
                        {cooldownMins > 0
                          ? `Auto-TOTP paused (${cooldownMins}m cooldown) — Connect via Chrome/Edge:`
                          : 'Official System Browser Login (Chrome / Edge):'}
                      </strong>
                      <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 2 }}>
                        Real browser me FYERS login khulega (Cloudflare/SSO 100% compatible). Login ke baad Redirect URL paste karein.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleBrowserLogin}
                      disabled={!canBrowserLogin}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '0 12px',
                        height: 32,
                        borderRadius: 4,
                        background: canBrowserLogin ? '#10B981' : '#2A2E39',
                        border: `1px solid ${canBrowserLogin ? '#10B981' : '#363A45'}`,
                        color: '#fff',
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: canBrowserLogin ? 'pointer' : 'not-allowed',
                        opacity: canBrowserLogin ? 1 : 0.55,
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {isBrowserLoggingIn ? (
                        <>
                          <Loader2 size={13} className="spin-icon" />
                          Opening Browser...
                        </>
                      ) : (
                        <>
                          <ExternalLink size={13} />
                          Open FYERS in Browser
                        </>
                      )}
                    </button>
                  </div>

                  {showAuthCodePaste ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                      {browserAuthUrl && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11, color: '#10B981' }}>
                          <span>Browser (Edge/Chrome) me FYERS login tab open ho gaya hai — taskbar check karein ya URL copy karein:</span>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(browserAuthUrl).then(() => {
                                setCopiedAuthUrl(true);
                                setTimeout(() => setCopiedAuthUrl(false), 2000);
                              });
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 8px',
                              borderRadius: 4,
                              background: 'rgba(59, 130, 246, 0.16)',
                              border: '1px solid rgba(59, 130, 246, 0.35)',
                              color: '#93C5FD',
                              fontSize: 10.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                              flexShrink: 0,
                            }}
                          >
                            <Copy size={11} />
                            {copiedAuthUrl ? 'Copied!' : 'Copy Login URL'}
                          </button>
                        </div>
                      )}
                      <label style={{ fontSize: 11, fontWeight: 600, color: '#d1d4dc' }}>
                        Step 2: Browser me login hone ke baad address bar ka Redirect URL (ya auth_code) paste karein:
                      </label>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          type="text"
                          value={authCodeInput}
                          onChange={(e) => setAuthCodeInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && authCodeInput.trim() && !isCompletingAuthCode) {
                              void handleCompleteAuthCode();
                            }
                          }}
                          placeholder="https://trade.fyers.in/api-login/redirect-uri/index.html?s=ok&code=200&auth_code=eyJ..."
                          className="tv-setting-input"
                          style={{ flex: 1, height: 32, fontSize: 11.5 }}
                        />
                        <button
                          type="button"
                          onClick={handleCompleteAuthCode}
                          disabled={!authCodeInput.trim() || isCompletingAuthCode}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '0 12px',
                            height: 32,
                            borderRadius: 4,
                            background: authCodeInput.trim() ? '#3B82F6' : '#2A2E39',
                            border: 'none',
                            color: '#fff',
                            fontSize: 11.5,
                            fontWeight: 600,
                            cursor: authCodeInput.trim() && !isCompletingAuthCode ? 'pointer' : 'not-allowed',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {isCompletingAuthCode ? (
                            <>
                              <Loader2 size={13} className="spin-icon" />
                              Connecting...
                            </>
                          ) : (
                            'Complete Login'
                          )}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowAuthCodePaste(true)}
                      style={{
                        alignSelf: 'flex-start',
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        color: '#60A5FA',
                        fontSize: 11,
                        cursor: 'pointer',
                        textDecoration: 'underline',
                      }}
                    >
                      Already have Redirect URL / auth_code? Paste here
                    </button>
                  )}
                </div>
              )}

              {/* Form Grid */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {/* App ID & FYERS Client ID */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                      App ID (e.g. XXXXXX-100)
                    </label>
                    <input
                      type="text"
                      value={appId}
                      onChange={(e) => setAppId(e.target.value)}
                      placeholder="e.g. XXXXXXXX-100"
                      className="tv-setting-input"
                      style={{ width: '100%', height: 32, fontSize: 12 }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                      FYERS ID (User ID)
                    </label>
                    <input
                      type="text"
                      value={fyersId}
                      onChange={(e) => setFyersId(e.target.value)}
                      placeholder="e.g. XY12345"
                      className="tv-setting-input"
                      style={{ width: '100%', height: 32, fontSize: 12 }}
                    />
                  </div>
                </div>

                {/* Secret Key */}
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                    App Secret Key
                  </label>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <input
                      type={showSecret ? 'text' : 'password'}
                      value={secretKey}
                      onChange={(e) => setSecretKey(e.target.value)}
                      placeholder={
                        configView?.hasSecretKey
                          ? 'Saved securely — leave blank to keep'
                          : 'e.g. sec_xxxxxxxxxxxxxxxx'
                      }
                      className="tv-setting-input"
                      style={{ width: '100%', height: 32, fontSize: 12, paddingRight: 32 }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowSecret(!showSecret)}
                      style={{
                        position: 'absolute',
                        right: 8,
                        background: 'none',
                        border: 'none',
                        color: '#787b86',
                        cursor: 'pointer',
                        padding: 2,
                        display: 'flex',
                        alignItems: 'center',
                      }}
                      title={showSecret ? 'Hide secret' : 'Show secret'}
                    >
                      {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                {/* 4-Digit PIN & TOTP Key */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                      4-Digit Trading PIN
                    </label>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <input
                        type={showPin ? 'text' : 'password'}
                        maxLength={4}
                        value={pin}
                        onChange={(e) => setPin(e.target.value)}
                        placeholder={configView?.hasPin ? 'Saved — leave blank to keep' : 'e.g. 1234'}
                        className="tv-setting-input"
                        style={{ width: '100%', height: 32, fontSize: 12, paddingRight: 32 }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPin(!showPin)}
                        style={{
                          position: 'absolute',
                          right: 8,
                          background: 'none',
                          border: 'none',
                          color: '#787b86',
                          cursor: 'pointer',
                          padding: 2,
                          display: 'flex',
                          alignItems: 'center',
                        }}
                      >
                        {showPin ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                      TOTP 2FA Key
                    </label>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <input
                        type={showTotp ? 'text' : 'password'}
                        value={totpKey}
                        onChange={(e) => setTotpKey(e.target.value)}
                        placeholder={
                          configView?.hasTotpKey
                            ? 'Saved securely — leave blank to keep'
                            : 'e.g. JBSWY3DPEHPK3PXP'
                        }
                        className="tv-setting-input"
                        style={{ width: '100%', height: 32, fontSize: 12, paddingRight: 32 }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowTotp(!showTotp)}
                        style={{
                          position: 'absolute',
                          right: 8,
                          background: 'none',
                          border: 'none',
                          color: '#787b86',
                          cursor: 'pointer',
                          padding: 2,
                          display: 'flex',
                          alignItems: 'center',
                        }}
                      >
                        {showTotp ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Redirect URI (Optional) */}
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                    MyAPI Redirect URI (Must match myapi.fyers.in)
                  </label>
                  <input
                    type="text"
                    value={redirectUri}
                    onChange={(e) => setRedirectUri(e.target.value)}
                    placeholder="https://trade.fyers.in/api-login/redirect-uri/index.html"
                    className="tv-setting-input"
                    style={{ width: '100%', height: 32, fontSize: 11.5 }}
                  />
                </div>

                {/* Direct Access Token (Optional Alternative) */}
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                    Direct Access Token (Optional / Manual Override)
                  </label>
                  <input
                    type="password"
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                    placeholder={
                      configView?.hasSession
                        ? `Active session (${configView.tokenMasked || 'token stored'}) — leave blank to keep`
                        : 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...'
                    }
                    className="tv-setting-input"
                    style={{ width: '100%', height: 32, fontSize: 12 }}
                  />
                </div>
              </div>
            </>
          )}
        </div>

        {/* Pinned Result Banner (always visible above footer, never hidden below scroll fold) */}
        {testResult && (
          <div style={{ padding: '0 20px 10px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                padding: '8px 12px',
                borderRadius: 6,
                fontSize: 11.5,
                background: testResult.success ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)',
                border: `1px solid ${testResult.success ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)'}`,
                color: testResult.success ? '#10B981' : '#EF4444',
              }}
            >
              {testResult.success ? (
                <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: 1 }} />
              ) : (
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
              )}
              <div>{testResult.message}</div>
            </div>
          </div>
        )}

        {/* Footer */}
        <div
          className="tv-settings-footer"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 20px',
          }}
        >
          <div>
            {configView?.configured && (
              <button
                type="button"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  background: 'transparent',
                  border: 'none',
                  color: '#EF4444',
                  fontSize: 11.5,
                  cursor: 'pointer',
                  padding: 0,
                }}
                onClick={handleDisconnect}
                disabled={isSaving}
              >
                <Unplug size={14} />
                Disconnect & Clear
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="tv-btn-cancel"
              onClick={() => setIsOpen(false)}
            >
              Cancel
            </button>

            <button
              type="button"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 12px',
                height: 32,
                borderRadius: 4,
                background: '#2A2E39',
                border: '1px solid #363A45',
                color: '#fff',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
              onClick={handleTestConnection}
              disabled={isTesting || isSaving || isBrowserLoggingIn}
            >
              {isTesting ? (
                <>
                  <Loader2 size={13} className="spin-icon" />
                  Verifying...
                </>
              ) : (
                <>
                  <Key size={13} color="#3B82F6" />
                  Test & Verify Token
                </>
              )}
            </button>

            <button
              type="button"
              className="tv-btn-ok"
              style={{
                background: '#3B82F6',
                borderColor: '#3B82F6',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 16px',
                height: 32,
                borderRadius: 4,
                fontSize: 12,
                fontWeight: 600,
                opacity: isSaveEnabled ? 1 : 0.6,
                cursor: isSaveEnabled ? 'pointer' : 'not-allowed',
                color: '#fff',
              }}
              onClick={handleSave}
              disabled={!isSaveEnabled}
            >
              {isSaving && <Loader2 size={13} className="spin-icon" />}
              Save & Connect
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
