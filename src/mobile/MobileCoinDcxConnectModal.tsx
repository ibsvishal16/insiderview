import React, { memo, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ExternalLink, KeyRound, ShieldAlert, ShieldCheck, Trash2, X } from 'lucide-react';
import {
  COINDCX_API_DASHBOARD_URL,
  connectCoinDcxLiveApi,
  disconnectCoinDcxLiveApi,
  updateCoinDcxLivePrefs,
  type CoinDcxLiveStatus,
  type CoinDcxMarginCurrency,
  type CoinDcxMarginMode,
} from '../services/coindcxLiveClient';
import { openNativeExternalBrowser, triggerMobileHaptic } from './mobileNativeBridge';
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
  onUpdated: (nextStatus: CoinDcxLiveStatus | null) => void;
  onClose: () => void;
}> = memo(({
  open,
  palette: P,
  workerUrl,
  authToken,
  status,
  hapticsEnabled = true,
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
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const busyRef = useRef(busy);
  busyRef.current = busy;

  const sheetSwipe = useSheetSwipeDismiss(
    () => {
      if (!busyRef.current) onClose();
    },
    {
      resetKey: `coindcx:${open}`,
      onWillDismiss: () => triggerMobileHaptic('light', hapticsEnabled),
    },
  );

  useEffect(() => {
    if (!open) return;
    setApiKey('');
    setApiSecret('');
    setFeedback(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setMarginCurrency(status?.defaultMarginCurrency || 'INR');
    setMarginMode(status?.defaultMarginMode || 'isolated');
    setLeverage(status?.defaultLeverage || 5);
  }, [open, status?.defaultMarginCurrency, status?.defaultMarginMode, status?.defaultLeverage]);

  if (!open) return null;

  const isConnected = Boolean(status?.connected);

  const handleConnect = async () => {
    if (busy) return;
    if (!authToken) {
      setFeedback({ ok: false, text: 'Sign in to Insiderview Cloud first to encrypt and save your CoinDCX API keys.' });
      return;
    }
    if (apiKey.trim().length < 8 || apiSecret.trim().length < 8) {
      setFeedback({ ok: false, text: 'Enter both your CoinDCX API Key and API Secret.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    triggerMobileHaptic('light', hapticsEnabled);
    try {
      const res = await connectCoinDcxLiveApi(workerUrl, authToken, {
        apiKey: apiKey.trim(),
        apiSecret: apiSecret.trim(),
        defaultMarginCurrency: marginCurrency,
        defaultLeverage: leverage,
        defaultMarginMode: marginMode,
      });
      if (res.ok && res.status) {
        triggerMobileHaptic('success', hapticsEnabled);
        setApiKey('');
        setApiSecret('');
        onUpdated(res.status);
        setFeedback({ ok: true, text: res.message || 'CoinDCX Live API connected & verified!' });
      } else {
        setFeedback({ ok: false, text: res.error || 'Failed to verify CoinDCX credentials.' });
      }
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Network error connecting CoinDCX.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSavePrefs = async () => {
    if (busy || !authToken || !isConnected) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateCoinDcxLivePrefs(workerUrl, authToken, {
        defaultMarginCurrency: marginCurrency,
        defaultLeverage: leverage,
        defaultMarginMode: marginMode,
      });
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
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (busy || !authToken) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await disconnectCoinDcxLiveApi(workerUrl, authToken);
      if (res.ok) {
        triggerMobileHaptic('medium', hapticsEnabled);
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
      setBusy(false);
    }
  };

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
          </div>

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
              disabled={busy || !authToken}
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
                cursor: busy || !authToken ? 'not-allowed' : 'pointer',
                opacity: busy || !authToken ? 0.65 : 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <KeyRound size={15} />
              {busy ? 'Verifying with CoinDCX...' : isConnected ? 'Update & Re-Verify Keys' : 'Verify & Connect CoinDCX'}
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
        </div>
      </div>
    </div>
  );
});
