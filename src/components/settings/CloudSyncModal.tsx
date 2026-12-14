import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  ExternalLink,
  LogOut,
  RefreshCw,
  Server,
  Smartphone,
  X,
} from 'lucide-react';
import {
  sharedCloudSyncClient,
  type CloudSyncLocalSnapshot,
  type CloudSyncState,
} from '../../services/cloudSyncClient';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import { buildQrSvgPath } from '../../utils/qrCodeSvg';

export const WEB_COMPANION_URL = 'https://insiderview-web.pages.dev';

interface CloudSyncModalProps {
  open: boolean;
  onClose: () => void;
  onSyncApplied?: (summary: string) => void;
}

let lastPreferenceChangeMs = 1;
let lastPreferenceSignature = '';

export function buildDesktopSyncSnapshot(): CloudSyncLocalSnapshot {
  const st = useAppStore.getState();
  const sig = `${st.selectedInstrumentId}|${st.selectedSymbol}|${st.activeTimeframe}|${st.activeChartType}`;
  if (lastPreferenceSignature && sig !== lastPreferenceSignature) {
    lastPreferenceChangeMs = Date.now();
  }
  lastPreferenceSignature = sig;
  return {
    drawings: st.drawings,
    indicators: st.indicators,
    alerts: st.alerts,
    watchlists: st.watchlists,
    preferences: {
      selectedInstrumentId: st.selectedInstrumentId,
      selectedSymbol: st.selectedSymbol,
      activeTimeframe: st.activeTimeframe,
      activeChartType: st.activeChartType,
      updatedAtMs: lastPreferenceChangeMs,
    },
  };
}

export function applyMergedCloudSnapshotToDesktopStore(merged: CloudSyncLocalSnapshot): boolean {
  let didMutate = false;
  useAppStore.setState((prev) => {
    const nextDrawings =
      merged.drawings.length > 0 || prev.drawings.length > 0 ? merged.drawings : prev.drawings;
    const nextIndicators =
      merged.indicators.length > 0 || prev.indicators.length > 0 ? merged.indicators : prev.indicators;
    const nextAlerts = merged.alerts;
    const nextWatchlists = merged.watchlists.length > 0 ? merged.watchlists : prev.watchlists;

    const drawingsChanged = JSON.stringify(prev.drawings) !== JSON.stringify(nextDrawings);
    const indicatorsChanged = JSON.stringify(prev.indicators) !== JSON.stringify(nextIndicators);
    const alertsChanged = JSON.stringify(prev.alerts) !== JSON.stringify(nextAlerts);
    const watchlistsChanged = JSON.stringify(prev.watchlists) !== JSON.stringify(nextWatchlists);

    if (!drawingsChanged && !indicatorsChanged && !alertsChanged && !watchlistsChanged) {
      return prev;
    }

    didMutate = true;
    return {
      ...(drawingsChanged ? { drawings: nextDrawings } : {}),
      ...(indicatorsChanged ? { indicators: nextIndicators } : {}),
      ...(alertsChanged ? { alerts: nextAlerts } : {}),
      ...(watchlistsChanged ? { watchlists: nextWatchlists } : {}),
    };
  });
  return didMutate;
}

export const CloudSyncModal: React.FC<CloudSyncModalProps> = ({ open, onClose, onSyncApplied }) => {
  const currentUserEmail = useAppStore((s) => s.currentUser?.email || '');
  const [syncState, setSyncState] = useState<CloudSyncState>(() => sharedCloudSyncClient.getState());
  const [serverUrlInput, setServerUrlInput] = useState(syncState.serverUrl);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState(() => currentUserEmail);
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [healthInfo, setHealthInfo] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const companionEmail = syncState.user?.email || currentUserEmail;
  const companionPairUrl = useMemo(() => {
    if (companionEmail) {
      const candidate = `${WEB_COMPANION_URL}/?email=${encodeURIComponent(companionEmail)}`;
      if (new TextEncoder().encode(candidate).length <= 102) {
        return candidate;
      }
    }
    return WEB_COMPANION_URL;
  }, [companionEmail]);

  const qrSvg = useMemo(() => {
    try {
      return buildQrSvgPath(companionPairUrl);
    } catch {
      return buildQrSvgPath(WEB_COMPANION_URL);
    }
  }, [companionPairUrl]);

  useEffect(() => {
    if (!email && currentUserEmail) {
      setEmail(currentUserEmail);
    }
  }, [currentUserEmail, email]);

  const drawingsCount = useAppStore((s) => s.drawings.length);
  const indicatorsCount = useAppStore((s) => s.indicators.filter((i) => i.enabled).length);
  const alertsCount = useAppStore((s) => s.alerts.length);
  const watchlistsCount = useAppStore((s) => s.watchlists.length);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';

  useEffect(() => {
    const unsub = sharedCloudSyncClient.subscribe((next) => {
      setSyncState(next);
      setServerUrlInput(next.serverUrl);
    });
    return unsub;
  }, []);

  if (!open) return null;

  const handleSaveServerUrl = async () => {
    sharedCloudSyncClient.setServerUrl(serverUrlInput);
    setHealthInfo('Checking Cloudflare Worker...');
    const res = await sharedCloudSyncClient.checkHealth();
    if (res.ok) {
      setHealthInfo(`Connected (${res.latencyMs} ms)`);
      setFeedback(null);
    } else {
      setHealthInfo(null);
      setFeedback({
        kind: 'err',
        text: res.error || 'Worker unreachable — start local `wrangler dev` or enter your deployed Workers URL.',
      });
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    sharedCloudSyncClient.setServerUrl(serverUrlInput);
    try {
      if (authMode === 'register') {
        await sharedCloudSyncClient.register(email, password, displayName || undefined);
      } else {
        await sharedCloudSyncClient.login(email, password);
      }
      const res = await sharedCloudSyncClient.syncNow(buildDesktopSyncSnapshot());
      applyMergedCloudSnapshotToDesktopStore(res.merged);
      const summary = `Synced ${res.pushedCount} local & ${res.pulledCount} cloud items.`;
      setFeedback({ kind: 'ok', text: summary });
      onSyncApplied?.(summary);
      setPassword('');
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Authentication failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleManualSync = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await sharedCloudSyncClient.syncNow(buildDesktopSyncSnapshot());
      applyMergedCloudSnapshotToDesktopStore(res.merged);

      let archivedBars = 0;
      const archiveApi = window.insiderview?.system?.archiveCloudHotBuffer;
      const workerUrl = sharedCloudSyncClient.getState().serverUrl;
      if (archiveApi && workerUrl) {
        const st = useAppStore.getState();
        const activeInst = st.instruments.find(
          (i) => i.id === st.selectedInstrumentId || i.symbol === st.selectedSymbol,
        );
        if (activeInst && activeInst.dataProvider !== 'FYERS') {
          try {
            const archRes = await archiveApi({
              workerUrl,
              targets: [
                {
                  instrumentId: activeInst.id,
                  provider: activeInst.dataProvider,
                  symbol: activeInst.symbol,
                  productType: activeInst.productType || 'SPOT',
                  timeframe: st.activeTimeframe || '15m',
                },
              ],
            });
            archivedBars = archRes.totalArchived ?? 0;
          } catch {
            // Non-fatal archive skip
          }
        }
      }

      const summary =
        archivedBars > 0
          ? `Synced ${res.pushedCount} pushed · ${res.pulledCount} pulled · ${archivedBars} 48h bars archived to local DB.`
          : `Synced ${res.pushedCount} pushed · ${res.pulledCount} pulled.`;
      setFeedback({ kind: 'ok', text: summary });
      onSyncApplied?.(summary);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Sync failed' });
    } finally {
      setBusy(false);
    }
  };

  const lastSyncedLabel = syncState.lastSyncedAtMs
    ? new Date(syncState.lastSyncedAtMs).toLocaleTimeString()
    : 'Never';

  const cardBg = isLight ? '#FFFFFF' : '#131722';
  const headerBg = isLight ? '#F8FAFC' : '#181D2B';
  const subSurfaceBg = isLight ? '#F8FAFC' : '#0B0F19';
  const inputBg = isLight ? '#FFFFFF' : '#0B0F19';
  const borderCol = isLight ? '#CBD5E1' : '#2A2E39';
  const primaryText = isLight ? '#0F172A' : '#E5E7EB';
  const mutedText = isLight ? '#64748B' : '#94A3B8';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9500,
        backgroundColor: isLight ? 'rgba(15, 23, 42, 0.42)' : 'rgba(6, 10, 18, 0.72)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={onClose}
      data-testid="cloud-sync-modal"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 460,
          backgroundColor: cardBg,
          border: `1px solid ${borderCol}`,
          borderRadius: 12,
          boxShadow: isLight
            ? '0 22px 54px rgba(15, 23, 42, 0.18)'
            : '0 24px 64px rgba(0, 0, 0, 0.6)',
          color: primaryText,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
            borderBottom: `1px solid ${borderCol}`,
            backgroundColor: headerBg,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Cloud size={18} color={isLight ? '#0284C7' : '#38BDF8'} />
            <div>
              <div style={{ fontSize: 14, fontWeight: 700 }}>Cloud Sync · Mobile & Web</div>
              <div style={{ fontSize: 11, color: mutedText }}>
                Cloudflare Workers + D1 · Drawings, Indicators, Alerts & Watchlists
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: mutedText,
              cursor: 'pointer',
              padding: 4,
            }}
            aria-label="Close Cloud Sync"
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Cloudflare Worker URL */}
          <div>
            <label style={{ display: 'block', fontSize: 11, color: mutedText, marginBottom: 6, fontWeight: 600 }}>
              CLOUDFLARE WORKER SYNC URL
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                value={serverUrlInput}
                onChange={(e) => setServerUrlInput(e.target.value)}
                placeholder="https://insiderview-cloud-sync.insiderview-app.workers.dev"
                style={{
                  flex: 1,
                  backgroundColor: inputBg,
                  border: `1px solid ${borderCol}`,
                  borderRadius: 6,
                  padding: '7px 10px',
                  color: primaryText,
                  fontSize: 12,
                }}
              />
              <button
                type="button"
                onClick={handleSaveServerUrl}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '7px 10px',
                  borderRadius: 6,
                  border: `1px solid ${isLight ? '#CBD5E1' : '#334155'}`,
                  backgroundColor: isLight ? '#F1F5F9' : '#1E293B',
                  color: isLight ? '#1E293B' : '#E2E8F0',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Server size={12} />
                Test
              </button>
            </div>
            {healthInfo && (
              <div style={{ fontSize: 11, color: isLight ? '#047857' : '#34D399', marginTop: 4 }}>{healthInfo}</div>
            )}
          </div>

          {/* Auth vs Connected View */}
          {!syncState.user ? (
            <form onSubmit={handleAuthSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                {(['login', 'register'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setAuthMode(m)}
                    style={{
                      flex: 1,
                      padding: '6px 0',
                      borderRadius: 6,
                      border: `1px solid ${authMode === m ? '#2563EB' : borderCol}`,
                      backgroundColor:
                        authMode === m
                          ? isLight
                            ? '#EFF6FF'
                            : 'rgba(41, 98, 255, 0.16)'
                          : subSurfaceBg,
                      color:
                        authMode === m
                          ? isLight
                            ? '#1D4ED8'
                            : '#93C5FD'
                          : mutedText,
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {m === 'login' ? 'Sign In' : 'Create Account'}
                  </button>
                ))}
              </div>

              {authMode === 'register' && (
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Display Name (optional)"
                  style={{
                    backgroundColor: inputBg,
                    border: `1px solid ${borderCol}`,
                    borderRadius: 6,
                    padding: '8px 10px',
                    color: primaryText,
                    fontSize: 12,
                  }}
                />
              )}

              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email address"
                style={{
                  backgroundColor: inputBg,
                  border: `1px solid ${borderCol}`,
                  borderRadius: 6,
                  padding: '8px 10px',
                  color: primaryText,
                  fontSize: 12,
                }}
              />
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (min 8 characters)"
                style={{
                  backgroundColor: inputBg,
                  border: `1px solid ${borderCol}`,
                  borderRadius: 6,
                  padding: '8px 10px',
                  color: primaryText,
                  fontSize: 12,
                }}
              />

              <button
                type="submit"
                disabled={busy}
                style={{
                  padding: '9px 14px',
                  borderRadius: 6,
                  border: 'none',
                  backgroundColor: '#2563EB',
                  color: '#FFFFFF',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: busy ? 'wait' : 'pointer',
                  opacity: busy ? 0.7 : 1,
                }}
              >
                {busy ? 'Connecting...' : authMode === 'login' ? 'Sign In & Sync Now' : 'Create Account & Sync'}
              </button>
            </form>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 12px',
                  borderRadius: 8,
                  backgroundColor: isLight ? '#ECFDF5' : 'rgba(16, 185, 129, 0.1)',
                  border: `1px solid ${isLight ? '#6EE7B7' : 'rgba(16, 185, 129, 0.35)'}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <CheckCircle2 size={16} color={isLight ? '#059669' : '#34D399'} />
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: isLight ? '#064E3B' : '#ECFDF5' }}>
                      {syncState.user.displayName} ({syncState.user.email})
                    </div>
                    <div style={{ fontSize: 11, color: isLight ? '#047857' : '#A7F3D0' }}>
                      Last synced: {lastSyncedLabel}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    sharedCloudSyncClient.logout();
                    setFeedback(null);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '5px 8px',
                    borderRadius: 6,
                    border: `1px solid ${isLight ? '#FCA5A5' : 'rgba(248, 113, 113, 0.35)'}`,
                    backgroundColor: isLight ? '#FEF2F2' : 'rgba(239, 68, 68, 0.12)',
                    color: isLight ? '#B91C1C' : '#FCA5A5',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <LogOut size={11} />
                  Sign Out
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                {[
                  { label: 'Drawings', count: drawingsCount },
                  { label: 'Indicators', count: indicatorsCount },
                  { label: 'Alerts', count: alertsCount },
                  { label: 'Watchlists', count: watchlistsCount },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    style={{
                      padding: '8px 6px',
                      borderRadius: 6,
                      backgroundColor: subSurfaceBg,
                      border: `1px solid ${borderCol}`,
                      textAlign: 'center',
                    }}
                  >
                    <div style={{ fontSize: 15, fontWeight: 700, color: primaryText }}>{stat.count}</div>
                    <div style={{ fontSize: 10, color: mutedText }}>{stat.label}</div>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: isLight ? '#334155' : '#CBD5E1', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={syncState.autoSyncEnabled}
                    onChange={(e) => sharedCloudSyncClient.setAutoSyncEnabled(e.target.checked)}
                  />
                  Auto-sync every 30s & on edits
                </label>
                <button
                  type="button"
                  onClick={handleManualSync}
                  disabled={busy || syncState.syncing}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '7px 12px',
                    borderRadius: 6,
                    border: 'none',
                    backgroundColor: '#2563EB',
                    color: '#FFFFFF',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: busy ? 'wait' : 'pointer',
                  }}
                >
                  <RefreshCw size={12} />
                  {busy || syncState.syncing ? 'Syncing...' : 'Sync Now'}
                </button>
              </div>
            </div>
          )}

          {feedback && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                fontSize: 12,
                backgroundColor:
                  feedback.kind === 'ok'
                    ? isLight
                      ? '#ECFDF5'
                      : 'rgba(16, 185, 129, 0.12)'
                    : isLight
                      ? '#FEF2F2'
                      : 'rgba(239, 68, 68, 0.12)',
                border: `1px solid ${
                  feedback.kind === 'ok'
                    ? isLight
                      ? '#6EE7B7'
                      : 'rgba(16, 185, 129, 0.4)'
                    : isLight
                      ? '#FCA5A5'
                      : 'rgba(239, 68, 68, 0.4)'
                }`,
                color:
                  feedback.kind === 'ok'
                    ? isLight
                      ? '#047857'
                      : '#6EE7B7'
                    : isLight
                      ? '#B91C1C'
                      : '#FCA5A5',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {feedback.kind === 'ok' ? <CheckCircle2 size={13} /> : <CloudOff size={13} />}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Mobile & Web Companion QR Code & Direct Link */}
          <div
            data-testid="cloud-sync-mobile-qr-card"
            style={{
              padding: '12px',
              borderRadius: 10,
              backgroundColor: subSurfaceBg,
              border: `1px solid ${borderCol}`,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              fontSize: 11,
              color: mutedText,
              lineHeight: 1.45,
            }}
          >
            <div
              style={{
                width: 92,
                height: 92,
                flexShrink: 0,
                borderRadius: 8,
                backgroundColor: '#FFFFFF',
                padding: 4,
                border: `1px solid ${isLight ? '#CBD5E1' : '#334155'}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
              title={`Scan to open ${WEB_COMPANION_URL}`}
            >
              <svg
                data-testid="cloud-sync-qr-svg"
                viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                width="84"
                height="84"
                shapeRendering="crispEdges"
                role="img"
                aria-label="QR code for Insiderview Mobile & Web Companion"
              >
                <rect width={qrSvg.viewBoxSize} height={qrSvg.viewBoxSize} fill="#FFFFFF" />
                <path d={qrSvg.pathD} fill="#0F172A" />
              </svg>
            </div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Smartphone size={14} color={isLight ? '#0284C7' : '#38BDF8'} style={{ flexShrink: 0 }} />
                <strong style={{ color: primaryText, fontSize: 12 }}>Scan for Mobile &amp; Web App</strong>
              </div>
              <div>
                Scan QR on your phone camera to open{' '}
                <span style={{ color: isLight ? '#0284C7' : '#38BDF8', fontWeight: 600 }}>
                  insiderview-web.pages.dev
                </span>{' '}
                — your Drawings, Indicators, Watchlists &amp; Alerts stay synced live.
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                <button
                  type="button"
                  data-testid="cloud-sync-open-web-btn"
                  onClick={() => {
                    void backendClient.openExternalOAuth(companionPairUrl).then((opened) => {
                      if (!opened && typeof window !== 'undefined') {
                        window.open(companionPairUrl, '_blank', 'noopener,noreferrer');
                      }
                    });
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '5px 9px',
                    borderRadius: 6,
                    border: `1px solid ${isLight ? '#BAE6FD' : 'rgba(56, 189, 248, 0.35)'}`,
                    backgroundColor: isLight ? '#F0F9FF' : 'rgba(56, 189, 248, 0.12)',
                    color: isLight ? '#0369A1' : '#7DD3FC',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <ExternalLink size={11} />
                  Open Web App
                </button>
                <button
                  type="button"
                  data-testid="cloud-sync-copy-web-btn"
                  onClick={() => {
                    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(companionPairUrl).then(() => {
                        setCopiedLink(true);
                        window.setTimeout(() => setCopiedLink(false), 1800);
                      });
                    }
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '5px 9px',
                    borderRadius: 6,
                    border: `1px solid ${borderCol}`,
                    backgroundColor: isLight ? '#FFFFFF' : '#131722',
                    color: primaryText,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {copiedLink ? <Check size={11} color="#10B981" /> : <Copy size={11} />}
                  {copiedLink ? 'Copied!' : 'Copy Link'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
