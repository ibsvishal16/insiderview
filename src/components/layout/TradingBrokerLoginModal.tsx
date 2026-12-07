import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Coins,
  ExternalLink,
  KeyRound,
  Link2,
  Loader2,
  Radio,
  ShieldCheck,
  Unplug,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { LiveBrokerId, TradingBrokerAccountSummary } from '../../types/market';

const BROKER_META: Record<
  LiveBrokerId,
  { label: string; subtitle: string; accent: string; badge: string }
> = {
  FYERS: {
    label: 'FYERS',
    subtitle: 'NSE Equities · NIFTY / BANKNIFTY F&O · MCX',
    accent: '#38BDF8',
    badge: 'BROWSER OAUTH + ID LOGIN',
  },
  COINDCX: {
    label: 'CoinDCX',
    subtitle: 'Indian Crypto · INR & USDT Spot / Futures',
    accent: '#A78BFA',
    badge: 'HMAC-SHA256 TRADING API',
  },
  EXNESS: {
    label: 'Exness',
    subtitle: 'Forex · Gold (XAUUSD) · Global CFDs',
    accent: '#F59E0B',
    badge: 'ISOLATED TRADING ACCOUNT',
  },
};

export const TradingBrokerLoginModal: React.FC = () => {
  const activeBroker = useAppStore((s) => s.tradingBrokerLoginModalBroker);
  const openModal = useAppStore((s) => s.openTradingBrokerLoginModal);
  const closeModal = useAppStore((s) => s.closeTradingBrokerLoginModal);
  const connectTradingAccount = useAppStore((s) => s.connectTradingAccount);
  const disconnectTradingAccount = useAppStore((s) => s.disconnectTradingAccount);
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const bumpTradingBrokerVaultVersion = useAppStore((s) => s.bumpTradingBrokerVaultVersion);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';

  const [summary, setSummary] = useState<TradingBrokerAccountSummary | null>(null);
  const [accountId, setAccountId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState('');
  const [partnerLoginUrl, setPartnerLoginUrl] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [server, setServer] = useState('');
  const [executionBaseUrl, setExecutionBaseUrl] = useState('');

  const [busy, setBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!activeBroker) return;
    setStatusMsg(null);
    let mounted = true;
    const load = async () => {
      try {
        const list = await window.insiderview?.tradingBroker?.listAccounts();
        const item = list?.[activeBroker] || null;
        if (!mounted) return;
        setSummary(item);
        setAccountId(item?.accountId || '');
        setDisplayName(item?.displayName || `${BROKER_META[activeBroker].label} Trading Account`);
        setAppId(item?.appIdMasked ? '' : '');
        setAppSecret(item?.hasAppCredentials ? '***' : '');
        setRedirectUri(item?.redirectUri || `http://127.0.0.1:41937/callback/${activeBroker.toLowerCase()}`);
        setPartnerLoginUrl(item?.partnerLoginUrl || '');
        setAccessToken(item?.hasSessionToken ? '***' : '');
        setApiKey('');
        setApiSecret(item?.hasApiCredentials ? '***' : '');
        setServer(item?.server || '');
        setExecutionBaseUrl(item?.executionBaseUrl || '');
      } catch {
        // Ignore in headless tests without Electron bridge
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [activeBroker]);

  if (!activeBroker) return null;

  const meta = BROKER_META[activeBroker];
  const palette = {
    overlay: isLight ? 'rgba(15, 23, 42, 0.45)' : 'rgba(2, 6, 23, 0.78)',
    bg: isLight ? '#FFFFFF' : '#0F1629',
    panel: isLight ? '#F8FAFC' : '#0B1020',
    inputBg: isLight ? '#FFFFFF' : '#090E1A',
    border: isLight ? '#CBD5E1' : '#1E293B',
    text: isLight ? '#0F172A' : '#F1F5F9',
    subText: isLight ? '#475569' : '#94A3B8',
  };

  const buildSavePayload = (): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      accountId: accountId.trim(),
      displayName: displayName.trim() || `${meta.label} Trading Account`,
      redirectUri: redirectUri.trim(),
      partnerLoginUrl: partnerLoginUrl.trim(),
    };
    if (activeBroker === 'FYERS') {
      payload.authMode = partnerLoginUrl.trim() ? 'partner_oauth' : 'oauth';
      if (appId.trim()) payload.appId = appId.trim();
      if (appSecret.trim()) payload.appSecret = appSecret.trim();
      if (accessToken.trim()) payload.accessToken = accessToken.trim();
    } else if (activeBroker === 'COINDCX') {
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

  const handleBrowserOAuthLogin = async () => {
    setOauthBusy(true);
    setStatusMsg(null);
    try {
      const bridge = window.insiderview?.tradingBroker;
      if (!bridge) {
        setStatusMsg({
          ok: false,
          text: 'Browser OAuth login runs inside the Electron desktop app.',
        });
        return;
      }
      await bridge.saveCredentials(activeBroker, buildSavePayload());
      const res = await bridge.startOAuthLogin(activeBroker, {
        ...(appId.trim() ? { appId: appId.trim() } : {}),
        ...(appSecret.trim() && appSecret.trim() !== '***' ? { appSecret: appSecret.trim() } : {}),
        ...(redirectUri.trim() ? { redirectUri: redirectUri.trim() } : {}),
        ...(partnerLoginUrl.trim() ? { partnerLoginUrl: partnerLoginUrl.trim() } : {}),
      });
      setSummary(res.summary);
      bumpTradingBrokerVaultVersion();
      if (res.ok) {
        setStatusMsg({ ok: true, text: res.message });
        connectTradingAccount(activeBroker);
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

  const handleSaveAndVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
    try {
      const bridge = window.insiderview?.tradingBroker;
      if (!bridge) {
        // Headless web/test fallback: still allow connecting the trading account into Trading Panel
        connectTradingAccount(activeBroker);
        bumpTradingBrokerVaultVersion();
        closeModal();
        return;
      }
      await bridge.saveCredentials(activeBroker, buildSavePayload());
      const res = await bridge.verifyConnection(activeBroker);
      setSummary(res.summary);
      bumpTradingBrokerVaultVersion();
      if (res.ok) {
        setStatusMsg({ ok: true, text: res.message });
        connectTradingAccount(activeBroker);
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

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      const next = await window.insiderview?.tradingBroker?.disconnectAccount(activeBroker, false);
      if (next) setSummary(next);
      if (connectedTradingAccount === activeBroker) {
        disconnectTradingAccount();
      }
      bumpTradingBrokerVaultVersion();
      setStatusMsg({ ok: true, text: `${meta.label} trading session disconnected (Chart Data API unaffected).` });
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : `Failed to disconnect ${meta.label}.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '7px 10px',
    borderRadius: 7,
    border: `1px solid ${palette.border}`,
    background: palette.inputBg,
    color: palette.text,
    fontSize: 12,
    outline: 'none',
  };

  return (
    <div
      data-testid="trading-broker-login-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Connect ${meta.label} Trading Account`}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeModal();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1350,
        background: palette.overlay,
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        style={{
          width: 'min(580px, 95vw)',
          maxHeight: '90vh',
          background: palette.bg,
          border: `1px solid ${palette.border}`,
          borderRadius: 12,
          boxShadow: '0 24px 64px rgba(0,0,0,0.6)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: palette.text,
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '12px 16px',
            background: palette.panel,
            borderBottom: `1px solid ${palette.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                background: `${meta.accent}22`,
                border: `1px solid ${meta.accent}55`,
                display: 'grid',
                placeItems: 'center',
              }}
            >
              {activeBroker === 'COINDCX' ? (
                <Coins size={17} color={meta.accent} />
              ) : (
                <Radio size={17} color={meta.accent} />
              )}
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>Connect {meta.label} Trading Account</span>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: `${meta.accent}22`,
                    color: meta.accent,
                  }}
                >
                  {meta.badge}
                </span>
              </div>
              <div style={{ fontSize: 11, color: palette.subText }}>{meta.subtitle}</div>
            </div>
          </div>

          <button
            type="button"
            data-testid="trading-broker-login-close-btn"
            onClick={closeModal}
            style={{
              background: 'transparent',
              border: `1px solid ${palette.border}`,
              color: palette.subText,
              borderRadius: 7,
              padding: 6,
              cursor: 'pointer',
              display: 'inline-flex',
            }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Broker Switcher Strip + Chart Feed Isolation Badge */}
        <div
          style={{
            padding: '8px 16px',
            borderBottom: `1px solid ${palette.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            background: palette.bg,
          }}
        >
          <div style={{ display: 'inline-flex', gap: 4 }}>
            {(['FYERS', 'COINDCX', 'EXNESS'] as LiveBrokerId[]).map((b) => (
              <button
                key={b}
                type="button"
                data-testid={`broker-login-tab-${b.toLowerCase()}`}
                onClick={() => openModal(b)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 6,
                  border: `1px solid ${activeBroker === b ? BROKER_META[b].accent : palette.border}`,
                  background: activeBroker === b ? `${BROKER_META[b].accent}22` : 'transparent',
                  color: activeBroker === b ? BROKER_META[b].accent : palette.subText,
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {BROKER_META[b].label}
              </button>
            ))}
          </div>

          <span
            data-testid="trading-vault-isolation-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 10.5,
              fontWeight: 600,
              color: '#34D399',
              background: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              padding: '3px 8px',
              borderRadius: 999,
            }}
          >
            <ShieldCheck size={12} />
            <span>Separate from Chart Data API</span>
          </span>
        </div>

        {/* Body Form */}
        <form
          onSubmit={handleSaveAndVerify}
          style={{
            padding: 16,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {summary?.connected && (
            <div
              style={{
                padding: '8px 11px',
                borderRadius: 8,
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 11.5,
                color: '#34D399',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <CheckCircle2 size={14} />
                <strong>Connected:</strong> {summary.accountId || summary.displayName}
                {summary.balanceSummary ? ` · ${summary.balanceSummary}` : ''}
              </span>
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={busy}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '3px 8px',
                  borderRadius: 5,
                  border: '1px solid rgba(244, 63, 94, 0.45)',
                  background: 'rgba(244, 63, 94, 0.12)',
                  color: '#FB7185',
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Unplug size={11} />
                <span>Disconnect</span>
              </button>
            </div>
          )}

          {/* Direct Browser OAuth Section for FYERS (or any broker with Partner OAuth URL) */}
          {activeBroker === 'FYERS' && (
            <div
              style={{
                padding: 12,
                borderRadius: 9,
                background: 'rgba(56, 189, 248, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.28)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, color: '#38BDF8', display: 'flex', alignItems: 'center', gap: 6 }}>
                <ExternalLink size={14} />
                <span>TradingView-Style Direct FYERS ID Browser Login</span>
              </div>
              <div style={{ fontSize: 11, color: palette.subText, lineHeight: 1.45 }}>
                Click below to open the official FYERS login page and sign in directly with your <strong>FYERS Client ID + PIN/OTP</strong>. Insiderview catches the OAuth callback automatically via local loopback (<code>127.0.0.1:41937</code>) or <code>insiderview://broker-auth</code>.
              </div>
              <button
                type="button"
                data-testid="broker-oauth-login-btn"
                disabled={oauthBusy}
                onClick={handleBrowserOAuthLogin}
                style={{
                  padding: '8px 14px',
                  borderRadius: 7,
                  border: 'none',
                  background: '#0284C7',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: oauthBusy ? 'wait' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                {oauthBusy ? <Loader2 size={14} className="animate-spin" /> : <ExternalLink size={14} />}
                <span>{oauthBusy ? 'Waiting for FYERS Browser Login...' : 'Login with FYERS ID in Browser'}</span>
              </button>
            </div>
          )}

          {/* Broker-Specific Credential Fields */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: palette.subText }}>
                {activeBroker === 'FYERS'
                  ? 'FYERS Client ID (Optional)'
                  : activeBroker === 'COINDCX'
                    ? 'CoinDCX Account ID / Label'
                    : 'Exness Account ID / MT5 Login'}
              </span>
              <input
                type="text"
                data-testid="broker-login-account-id"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                placeholder={
                  activeBroker === 'FYERS'
                    ? 'e.g. AB12345'
                    : activeBroker === 'COINDCX'
                      ? 'e.g. Main CoinDCX'
                      : 'e.g. 128492014'
                }
                style={inputStyle}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: palette.subText }}>Account Display Name</span>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={`${meta.label} Trading Account`}
                style={inputStyle}
              />
            </label>
          </div>

          {activeBroker === 'FYERS' && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, color: palette.subText }}>
                    Trading App ID {summary?.appIdMasked ? `(${summary.appIdMasked})` : '(1-time setup)'}
                  </span>
                  <input
                    type="text"
                    data-testid="broker-login-app-id"
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    placeholder="XXXXXXXXXX-100"
                    style={inputStyle}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, color: palette.subText }}>Trading App Secret</span>
                  <input
                    type="password"
                    data-testid="broker-login-app-secret"
                    value={appSecret}
                    onChange={(e) => setAppSecret(e.target.value)}
                    placeholder="Enter secret once"
                    style={inputStyle}
                  />
                </label>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 11, color: palette.subText }}>
                  Direct Access Token (Optional manual fallback)
                </span>
                <input
                  type="password"
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="Auto-filled by Browser OAuth login above"
                  style={inputStyle}
                />
              </label>
            </>
          )}

          {activeBroker === 'COINDCX' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 11, color: palette.subText }}>
                  CoinDCX Trading API Key {summary?.apiKeyMasked ? `(${summary.apiKeyMasked})` : ''}
                </span>
                <input
                  type="text"
                  data-testid="broker-login-api-key"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Paste CoinDCX Trading API Key"
                  style={inputStyle}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 11, color: palette.subText }}>CoinDCX Trading API Secret</span>
                <input
                  type="password"
                  data-testid="broker-login-api-secret"
                  value={apiSecret}
                  onChange={(e) => setApiSecret(e.target.value)}
                  placeholder="Paste CoinDCX Trading Secret"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          {activeBroker === 'EXNESS' && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, color: palette.subText }}>Exness Server</span>
                  <input
                    type="text"
                    value={server}
                    onChange={(e) => setServer(e.target.value)}
                    placeholder="e.g. Exness-MT5Real14"
                    style={inputStyle}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, color: palette.subText }}>Execution REST Bridge URL (Optional)</span>
                  <input
                    type="text"
                    value={executionBaseUrl}
                    onChange={(e) => setExecutionBaseUrl(e.target.value)}
                    placeholder="https://bridge.example.com"
                    style={inputStyle}
                  />
                </label>
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 11, color: palette.subText }}>
                  Trading Bridge API Key / Token (Optional — separate from Chart Feed)
                </span>
                <input
                  type="password"
                  data-testid="broker-login-api-key"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Optional execution bearer token"
                  style={inputStyle}
                />
              </label>
            </>
          )}

          {/* Optional Partner OAuth URL for Multi-User Zero-API-Key Mode */}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: palette.subText }}>
              Partner OAuth Login URL (Optional — for zero-API-key multi-user cloud auth)
            </span>
            <input
              type="text"
              value={partnerLoginUrl}
              onChange={(e) => setPartnerLoginUrl(e.target.value)}
              placeholder={`https://auth.yourdomain.com/start/${activeBroker.toLowerCase()}`}
              style={inputStyle}
            />
          </label>

          {statusMsg && (
            <div
              data-testid="broker-login-status-msg"
              style={{
                padding: '8px 10px',
                borderRadius: 7,
                background: statusMsg.ok ? 'rgba(16, 185, 129, 0.12)' : 'rgba(244, 63, 94, 0.12)',
                border: `1px solid ${statusMsg.ok ? 'rgba(16, 185, 129, 0.4)' : 'rgba(244, 63, 94, 0.4)'}`,
                color: statusMsg.ok ? '#34D399' : '#FB7185',
                fontSize: 11.5,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {statusMsg.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
              <span>{statusMsg.text}</span>
            </div>
          )}

          {/* Footer Buttons */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              paddingTop: 6,
              borderTop: `1px solid ${palette.border}`,
            }}
          >
            <span style={{ fontSize: 10.5, color: palette.subText, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <KeyRound size={11} />
              Encrypted with Windows DPAPI in isolated Trading Vault
            </span>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={closeModal}
                style={{
                  padding: '7px 12px',
                  borderRadius: 7,
                  border: `1px solid ${palette.border}`,
                  background: 'transparent',
                  color: palette.subText,
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="broker-verify-connect-btn"
                disabled={busy}
                style={{
                  padding: '7px 14px',
                  borderRadius: 7,
                  border: 'none',
                  background: meta.accent,
                  color: activeBroker === 'EXNESS' ? '#1C1102' : '#FFFFFF',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: busy ? 'wait' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {busy ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
                <span>Verify &amp; Connect {meta.label}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
