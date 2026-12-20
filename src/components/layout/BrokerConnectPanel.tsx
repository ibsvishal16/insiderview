import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Coins,
  KeyRound,
  Link2,
  PlugZap,
  Radio,
  ShieldCheck,
  Unplug,
  Wallet,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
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

export const BrokerConnectPanel: React.FC<BrokerConnectPanelProps> = ({ colors }) => {
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const connectTradingAccount = useAppStore((s) => s.connectTradingAccount);
  const disconnectTradingAccount = useAppStore((s) => s.disconnectTradingAccount);
  const togglePaperBottomPanel = useAppStore((s) => s.togglePaperBottomPanel);
  const openTradingBrokerLoginModal = useAppStore((s) => s.openTradingBrokerLoginModal);
  const tradingBrokerVaultVersion = useAppStore((s) => s.tradingBrokerVaultVersion);
  const paperAccount = useAppStore((s) => s.paperAccount);
  const paperPositionsCount = useAppStore((s) => s.paperPositions.length);
  const liveOrders = useAppStore((s) => s.liveOrders);

  const [vaultSummaries, setVaultSummaries] = useState<
    Partial<Record<LiveBrokerId, TradingBrokerAccountSummary>>
  >({});

  useEffect(() => {
    let active = true;
    const loadIsolatedTradingVault = async () => {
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
    };
    void loadIsolatedTradingVault();
    return () => {
      active = false;
    };
  }, [tradingBrokerVaultVersion]);

  const fyersSummary = vaultSummaries.FYERS;
  const coindcxSummary = vaultSummaries.COINDCX;
  const exnessSummary = vaultSummaries.EXNESS;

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
            ? 'Exness Live'
            : '';

  const handleConnectLiveBroker = (broker: LiveBrokerId) => {
    const summary = vaultSummaries[broker];
    const hasElectronBridge = Boolean(window.insiderview?.tradingBroker?.listAccounts);
    if (hasElectronBridge && !summary?.connected) {
      openTradingBrokerLoginModal(broker);
      return;
    }
    if (!hasElectronBridge && !summary?.connected) {
      openTradingBrokerLoginModal(broker);
      return;
    }
    connectTradingAccount(broker);
  };

  return (
    <div
      data-testid="broker-connect-panel"
      style={{
        flex: '0 1 auto',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        background: colors.bg,
        color: colors.text,
        overflow: 'hidden',
      }}
    >
      {/* Top Bar */}
      <div
        data-testid="bottom-panel-header"
        style={{
          height: '38px',
          minHeight: '38px',
          padding: '0 12px',
          background: colors.headerBg,
          borderBottom: `1px solid ${colors.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <button
            type="button"
            data-testid="bottom-panel-minimize-btn"
            title="Minimize Trading Panel"
            onClick={() => togglePaperBottomPanel()}
            style={{
              background: 'transparent',
              border: 'none',
              color: colors.textMuted,
              cursor: 'pointer',
              padding: 2,
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            <ChevronDown size={15} />
          </button>
          <PlugZap size={14} color="#38BDF8" />
          <span style={{ fontWeight: 700, fontSize: '12px', whiteSpace: 'nowrap' }}>
            Trading Panel — Connect Broker Account
          </span>
          <span
            style={{
              fontSize: '10px',
              fontWeight: 600,
              color: '#34D399',
              background: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              padding: '2px 7px',
              borderRadius: 999,
              whiteSpace: 'nowrap',
            }}
          >
            Separate from Chart Data API
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {connectedTradingAccount !== 'NONE' && (
            <button
              type="button"
              data-testid="broker-connect-back-active-btn"
              onClick={() => connectTradingAccount(connectedTradingAccount)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '4px 10px',
                borderRadius: 6,
                border: `1px solid ${colors.borderSubtle}`,
                background: colors.cardBg,
                color: colors.text,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <CheckCircle2 size={12} color="#34D399" />
              <span>Back to {activeAccountLabel}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="bottom-panel-close-btn"
            title="Minimize"
            onClick={() => togglePaperBottomPanel()}
            style={{
              background: 'transparent',
              border: 'none',
              color: colors.textMuted,
              cursor: 'pointer',
              padding: 4,
              display: 'inline-flex',
            }}
          >
            <ChevronDown size={16} />
          </button>
        </div>
      </div>

      {/* 4-Card Broker Grid */}
      <div
        style={{
          flex: '0 1 auto',
          minHeight: 0,
          overflowY: 'auto',
          padding: '12px 16px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
            gap: 12,
            width: '100%',
            maxWidth: 1280,
            margin: '0 auto',
          }}
        >
          {/* 1. Paper Trading Card */}
          <div
            data-testid="broker-card-paper"
            style={{
              background: colors.cardBg,
              border: `1px solid ${
                connectedTradingAccount === 'PAPER' ? 'rgba(16, 185, 129, 0.65)' : colors.border
              }`,
              borderRadius: 10,
              padding: 13,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 8,
                      background: 'rgba(16, 185, 129, 0.16)',
                      border: '1px solid rgba(16, 185, 129, 0.35)',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    <Wallet size={15} color="#34D399" />
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>Paper Trading</div>
                    <div style={{ fontSize: 10.5, color: colors.textMuted }}>Insiderview Simulator</div>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background:
                      connectedTradingAccount === 'PAPER'
                        ? 'rgba(16, 185, 129, 0.2)'
                        : 'rgba(148, 163, 184, 0.14)',
                    color: connectedTradingAccount === 'PAPER' ? '#34D399' : colors.textSecondary,
                  }}
                >
                  {connectedTradingAccount === 'PAPER' ? 'CONNECTED' : 'SIMULATED'}
                </span>
              </div>

              <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.45 }}>
                Simulated instant execution from chart BUY/SELL, Order Lines, custom virtual capital, and replay sync.
              </div>

              <div style={{ fontSize: 11, color: colors.textMuted, display: 'flex', gap: 10 }}>
                <span>
                  Equity:{' '}
                  <strong style={{ color: colors.text }}>
                    {formatMoney(paperAccount.equity, paperAccount.currency || 'USD')}
                  </strong>
                </span>
                <span>
                  Open: <strong style={{ color: colors.text }}>{paperPositionsCount}</strong>
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                data-testid="broker-connect-paper-btn"
                onClick={() => connectTradingAccount('PAPER')}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 7,
                  border: 'none',
                  background: '#10B981',
                  color: '#04120E',
                  fontWeight: 700,
                  fontSize: 11.5,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                }}
              >
                <Link2 size={13} />
                <span>{connectedTradingAccount === 'PAPER' ? 'Open Paper Desk' : 'Connect Paper'}</span>
              </button>
              {connectedTradingAccount === 'PAPER' && (
                <button
                  type="button"
                  data-testid="broker-disconnect-paper-btn"
                  title="Disconnect Paper Trading"
                  onClick={() => disconnectTradingAccount()}
                  style={{
                    padding: '7px 8px',
                    borderRadius: 7,
                    border: `1px solid ${colors.borderSubtle}`,
                    background: 'transparent',
                    color: '#FB7185',
                    cursor: 'pointer',
                    display: 'inline-flex',
                  }}
                >
                  <Unplug size={13} />
                </button>
              )}
            </div>
          </div>

          {/* 2. FYERS Card */}
          <div
            data-testid="broker-card-fyers"
            style={{
              background: colors.cardBg,
              border: `1px solid ${
                connectedTradingAccount === 'FYERS' ? 'rgba(56, 189, 248, 0.7)' : colors.border
              }`,
              borderRadius: 10,
              padding: 13,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 8,
                      background: 'rgba(56, 189, 248, 0.16)',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    <Radio size={15} color="#38BDF8" />
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>FYERS</div>
                    <div style={{ fontSize: 10.5, color: colors.textMuted }}>NSE · F&amp;O · MCX</div>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background:
                      connectedTradingAccount === 'FYERS'
                        ? 'rgba(56, 189, 248, 0.2)'
                        : fyersSummary?.connected
                          ? 'rgba(16, 185, 129, 0.16)'
                          : 'rgba(245, 158, 11, 0.12)',
                    color:
                      connectedTradingAccount === 'FYERS'
                        ? '#38BDF8'
                        : fyersSummary?.connected
                          ? '#34D399'
                          : '#FBBF24',
                  }}
                >
                  {connectedTradingAccount === 'FYERS'
                    ? 'CONNECTED'
                    : fyersSummary?.connected
                      ? 'OAUTH READY'
                      : 'ID OAUTH'}
                </span>
              </div>

              <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.45 }}>
                Direct FYERS Client ID browser OAuth login &amp; isolated execution vault (separate from chart data feed).
              </div>

              <div style={{ fontSize: 11, color: colors.textMuted, display: 'flex', gap: 10 }}>
                <span>
                  Session:{' '}
                  <strong style={{ color: fyersSummary?.connected ? '#34D399' : '#FBBF24' }}>
                    {fyersSummary?.connected ? fyersSummary.accountId || 'Logged In' : 'Login Required'}
                  </strong>
                </span>
                <span>
                  Active: <strong style={{ color: colors.text }}>{countActiveFor('FYERS')}</strong>
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                data-testid="broker-connect-fyers-btn"
                onClick={() => handleConnectLiveBroker('FYERS')}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 7,
                  border: 'none',
                  background: '#0284C7',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: 11.5,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                }}
              >
                <Link2 size={13} />
                <span>
                  {connectedTradingAccount === 'FYERS'
                    ? 'Open FYERS'
                    : fyersSummary?.connected
                      ? 'Connect FYERS'
                      : 'Login & Connect'}
                </span>
              </button>
              <button
                type="button"
                data-testid="broker-login-fyers-btn"
                title="FYERS Trading Account OAuth Login (Separate from Chart Data API)"
                onClick={() => openTradingBrokerLoginModal('FYERS')}
                style={{
                  padding: '7px 9px',
                  borderRadius: 7,
                  border: `1px solid ${colors.borderSubtle}`,
                  background: 'transparent',
                  color: '#38BDF8',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                <KeyRound size={12} />
                <span>Login</span>
              </button>
              {connectedTradingAccount === 'FYERS' && (
                <button
                  type="button"
                  data-testid="broker-disconnect-fyers-btn"
                  title="Disconnect FYERS"
                  onClick={() => disconnectTradingAccount()}
                  style={{
                    padding: '7px 8px',
                    borderRadius: 7,
                    border: `1px solid ${colors.borderSubtle}`,
                    background: 'transparent',
                    color: '#FB7185',
                    cursor: 'pointer',
                    display: 'inline-flex',
                  }}
                >
                  <Unplug size={13} />
                </button>
              )}
            </div>
          </div>

          {/* 3. CoinDCX Card */}
          <div
            data-testid="broker-card-coindcx"
            style={{
              background: colors.cardBg,
              border: `1px solid ${
                connectedTradingAccount === 'COINDCX' ? 'rgba(167, 139, 250, 0.72)' : colors.border
              }`,
              borderRadius: 10,
              padding: 13,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 8,
                      background: 'rgba(167, 139, 250, 0.18)',
                      border: '1px solid rgba(167, 139, 250, 0.38)',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    <Coins size={15} color="#A78BFA" />
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>CoinDCX</div>
                    <div style={{ fontSize: 10.5, color: colors.textMuted }}>Crypto · INR &amp; USDT</div>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background:
                      connectedTradingAccount === 'COINDCX'
                        ? 'rgba(167, 139, 250, 0.22)'
                        : coindcxSummary?.connected
                          ? 'rgba(16, 185, 129, 0.16)'
                          : 'rgba(167, 139, 250, 0.12)',
                    color:
                      connectedTradingAccount === 'COINDCX'
                        ? '#C4B5FD'
                        : coindcxSummary?.connected
                          ? '#34D399'
                          : '#C4B5FD',
                  }}
                >
                  {connectedTradingAccount === 'COINDCX'
                    ? 'CONNECTED'
                    : coindcxSummary?.connected
                      ? 'VERIFIED'
                      : 'CRYPTO LIVE'}
                </span>
              </div>

              <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.45 }}>
                Connect CoinDCX trading account with isolated HMAC-SHA256 signing &amp; live INR/USDT order execution.
              </div>

              <div style={{ fontSize: 11, color: colors.textMuted, display: 'flex', gap: 10 }}>
                <span>
                  Vault:{' '}
                  <strong style={{ color: coindcxSummary?.connected ? '#34D399' : '#C4B5FD' }}>
                    {coindcxSummary?.connected
                      ? coindcxSummary.balanceSummary || 'Verified'
                      : 'Login Required'}
                  </strong>
                </span>
                <span>
                  Active: <strong style={{ color: colors.text }}>{countActiveFor('COINDCX')}</strong>
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                data-testid="broker-connect-coindcx-btn"
                onClick={() => handleConnectLiveBroker('COINDCX')}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 7,
                  border: 'none',
                  background: '#7C3AED',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: 11.5,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                }}
              >
                <Link2 size={13} />
                <span>
                  {connectedTradingAccount === 'COINDCX'
                    ? 'Open CoinDCX'
                    : coindcxSummary?.connected
                      ? 'Connect CoinDCX'
                      : 'Login & Connect'}
                </span>
              </button>
              <button
                type="button"
                data-testid="broker-login-coindcx-btn"
                title="CoinDCX Trading Account Login (Separate from Chart Data API)"
                onClick={() => openTradingBrokerLoginModal('COINDCX')}
                style={{
                  padding: '7px 9px',
                  borderRadius: 7,
                  border: `1px solid ${colors.borderSubtle}`,
                  background: 'transparent',
                  color: '#C4B5FD',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                <KeyRound size={12} />
                <span>Login</span>
              </button>
              {connectedTradingAccount === 'COINDCX' && (
                <button
                  type="button"
                  data-testid="broker-disconnect-coindcx-btn"
                  title="Disconnect CoinDCX"
                  onClick={() => disconnectTradingAccount()}
                  style={{
                    padding: '7px 8px',
                    borderRadius: 7,
                    border: `1px solid ${colors.borderSubtle}`,
                    background: 'transparent',
                    color: '#FB7185',
                    cursor: 'pointer',
                    display: 'inline-flex',
                  }}
                >
                  <Unplug size={13} />
                </button>
              )}
            </div>
          </div>

          {/* 4. Exness Card */}
          <div
            data-testid="broker-card-exness"
            style={{
              background: colors.cardBg,
              border: `1px solid ${
                connectedTradingAccount === 'EXNESS' ? 'rgba(245, 158, 11, 0.7)' : colors.border
              }`,
              borderRadius: 10,
              padding: 13,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 8,
                      background: 'rgba(245, 158, 11, 0.16)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    <Radio size={15} color="#F59E0B" />
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>Exness</div>
                    <div style={{ fontSize: 10.5, color: colors.textMuted }}>Forex · XAUUSD · CFDs</div>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background:
                      connectedTradingAccount === 'EXNESS'
                        ? 'rgba(245, 158, 11, 0.2)'
                        : exnessSummary?.connected
                          ? 'rgba(16, 185, 129, 0.16)'
                          : 'rgba(245, 158, 11, 0.12)',
                    color:
                      connectedTradingAccount === 'EXNESS'
                        ? '#FBBF24'
                        : exnessSummary?.connected
                          ? '#34D399'
                          : '#FBBF24',
                  }}
                >
                  {connectedTradingAccount === 'EXNESS'
                    ? 'CONNECTED'
                    : exnessSummary?.connected
                      ? 'LINKED'
                      : 'LIVE BROKER'}
                </span>
              </div>

              <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.45 }}>
                Connect your Exness trading account separately from the Exness chart market-data feed.
              </div>

              <div style={{ fontSize: 11, color: colors.textMuted, display: 'flex', gap: 10 }}>
                <span>
                  Account:{' '}
                  <strong style={{ color: exnessSummary?.connected ? '#34D399' : '#FBBF24' }}>
                    {exnessSummary?.connected ? exnessSummary.accountId || 'Linked' : 'Login Required'}
                  </strong>
                </span>
                <span>
                  Active: <strong style={{ color: colors.text }}>{countActiveFor('EXNESS')}</strong>
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                data-testid="broker-connect-exness-btn"
                onClick={() => handleConnectLiveBroker('EXNESS')}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 7,
                  border: 'none',
                  background: '#F59E0B',
                  color: '#1C1102',
                  fontWeight: 700,
                  fontSize: 11.5,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                }}
              >
                <Link2 size={13} />
                <span>
                  {connectedTradingAccount === 'EXNESS'
                    ? 'Open Exness'
                    : exnessSummary?.connected
                      ? 'Connect Exness'
                      : 'Login & Connect'}
                </span>
              </button>
              <button
                type="button"
                data-testid="broker-login-exness-btn"
                title="Exness Trading Account Login (Separate from Chart Data API)"
                onClick={() => openTradingBrokerLoginModal('EXNESS')}
                style={{
                  padding: '7px 9px',
                  borderRadius: 7,
                  border: `1px solid ${colors.borderSubtle}`,
                  background: 'transparent',
                  color: '#FBBF24',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                <KeyRound size={12} />
                <span>Login</span>
              </button>
              {connectedTradingAccount === 'EXNESS' && (
                <button
                  type="button"
                  data-testid="broker-disconnect-exness-btn"
                  title="Disconnect Exness"
                  onClick={() => disconnectTradingAccount()}
                  style={{
                    padding: '7px 8px',
                    borderRadius: 7,
                    border: `1px solid ${colors.borderSubtle}`,
                    background: 'transparent',
                    color: '#FB7185',
                    cursor: 'pointer',
                    display: 'inline-flex',
                  }}
                >
                  <Unplug size={13} />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Isolation & Safety Note */}
        <div
          style={{
            maxWidth: 1280,
            width: '100%',
            margin: '0 auto',
            padding: '8px 12px',
            borderRadius: 8,
            background: 'rgba(16, 185, 129, 0.08)',
            border: '1px solid rgba(16, 185, 129, 0.26)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 11,
            color: colors.textSecondary,
          }}
        >
          <ShieldCheck size={14} color="#34D399" style={{ flexShrink: 0 }} />
          <span>
            <strong>Strict API Isolation:</strong> All Trading Panel accounts (FYERS, CoinDCX, Exness) use an isolated encrypted Trading Execution Vault — your chart data feed APIs remain completely separate and unaffected.
          </span>
        </div>
      </div>
    </div>
  );
};
