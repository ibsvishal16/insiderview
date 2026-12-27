import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  NotebookPen,
  PlugZap,
  Radio,
  Table,
  Wallet,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { normalizePaperAccountId } from '../../services/trading/DualPaperAccounts';
import { convertAmountToAccountCurrency } from '../../services/trading/ExchangeSpecEngine';
import type { TradingBrokerAccountSummary } from '../../types/market';

function formatDockCurrency(val: number, currencyCode = 'USD', decimals = 2): string {
  const abs = Math.abs(val);
  const effectiveDecimals = abs > 0 && abs < 0.01 ? 4 : decimals;
  return new Intl.NumberFormat(currencyCode === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency: currencyCode,
    minimumFractionDigits: effectiveDecimals,
    maximumFractionDigits: effectiveDecimals,
  }).format(val);
}

export interface BottomTradingLeftTabsProps {
  compact?: boolean;
}

export const BottomTradingLeftTabs: React.FC<BottomTradingLeftTabsProps> = ({ compact = false }) => {
  const isPaperBottomPanelOpen = useAppStore((s) => s.isPaperBottomPanelOpen);
  const bottomTradingMode = useAppStore((s) => s.bottomTradingMode);
  const activeStrategyTester = useAppStore((s) => s.activeStrategyTester);
  const openBottomTradingMode = useAppStore((s) => s.openBottomTradingMode);
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const setActiveWorkspace = useAppStore((s) => s.setActiveWorkspace);
  const toggleTradingPanelFromDock = useAppStore((s) => s.toggleTradingPanelFromDock);
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const isLiveChartOrderArmed = useAppStore((s) => s.isLiveChartOrderArmed);
  const journalEntriesCount = useAppStore((s) => s.journalEntries.length);
  const liveActiveCount = useAppStore(
    (s) => s.liveOrders.filter((o) => o.status === 'OPEN' || o.status === 'FILLED').length,
  );
  const activePaperAccountId = useAppStore((s) => s.activePaperAccountId);
  const paperAccount = useAppStore((s) => s.paperAccount);
  const allPaperPositions = useAppStore((s) => s.paperPositions);
  const tickerSnapshots = useAppStore((s) => s.tickerSnapshots);

  const paperPositions = useMemo(
    () =>
      allPaperPositions.filter(
        (p) =>
          normalizePaperAccountId(p.accountId, {
            instrumentId: p.instrumentId,
            symbol: p.symbol,
            currency: p.currency,
            provider: p.exchange,
          }) === activePaperAccountId,
      ),
    [allPaperPositions, activePaperAccountId],
  );

  const pnlDisplayCurrency =
    paperPositions.length > 0 && paperPositions.every((p) => p.currency === 'INR')
      ? 'INR'
      : paperAccount.currency || 'USD';

  const totalUnrealizedPnl = useMemo(
    () =>
      paperPositions.reduce(
        (acc, p) =>
          acc +
          convertAmountToAccountCurrency(
            p.unrealizedPnl,
            p.currency,
            pnlDisplayCurrency,
            tickerSnapshots,
          ),
        0,
      ),
    [paperPositions, pnlDisplayCurrency, tickerSnapshots],
  );

  const isTradingTabOpen =
    isPaperBottomPanelOpen &&
    (bottomTradingMode === 'paper' ||
      bottomTradingMode === 'live' ||
      bottomTradingMode === 'connect');

  const isScannerActive = activeWorkspace === 'scanner';
  const isOptionsActive = activeWorkspace === 'options';

  const isLiveConnected =
    connectedTradingAccount === 'FYERS' ||
    connectedTradingAccount === 'EXNESS' ||
    connectedTradingAccount === 'COINDCX';

  const fontSize = compact ? '12px' : '13px';
  const padX = compact ? '8px' : '10px';
  const iconSize = compact ? 12 : 13;

  return (
    <div
      className="statusbar-trading-tabs"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '2px',
        height: '100%',
        minWidth: 0,
        overflowX: 'auto',
        scrollbarWidth: 'none',
      }}
    >
      <button
        type="button"
        className={`bottom-panel-toggle-pill statusbar-trading-tab ${isTradingTabOpen ? 'active' : ''}`}
        data-testid="bottom-panel-toggle-pill"
        title={
          isTradingTabOpen
            ? 'Minimize Trading Panel'
            : connectedTradingAccount === 'NONE'
              ? 'Open Trading Panel & Connect Account'
              : `Open ${connectedTradingAccount === 'PAPER' ? 'Paper Trading' : `${connectedTradingAccount} Live`} Panel`
        }
        onClick={() => toggleTradingPanelFromDock()}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          height: '100%',
          padding: `0 ${padX}`,
          background: isTradingTabOpen ? 'var(--bg-hover)' : 'transparent',
          border: 'none',
          borderTop: `2px solid ${
            isTradingTabOpen
              ? isLiveConnected
                ? '#F59E0B'
                : connectedTradingAccount === 'PAPER'
                  ? '#089981'
                  : 'var(--accent-primary)'
              : 'transparent'
          }`,
          borderRadius: 0,
          color: isTradingTabOpen ? 'var(--text-bright)' : 'var(--text-primary)',
          cursor: 'pointer',
          fontFamily: 'var(--font-ui)',
          fontWeight: 600,
          fontSize,
          transition: 'background-color 0.14s ease, color 0.14s ease',
          whiteSpace: 'nowrap',
        }}
      >
        {connectedTradingAccount === 'PAPER' ? (
          <Wallet size={iconSize} color="#089981" />
        ) : isLiveConnected ? (
          <Radio size={iconSize} color="#F59E0B" />
        ) : (
          <PlugZap size={iconSize} color="var(--text-secondary)" />
        )}
        <span>
          {connectedTradingAccount === 'PAPER'
            ? 'Paper Trading'
            : connectedTradingAccount === 'FYERS'
              ? 'FYERS Live'
              : connectedTradingAccount === 'COINDCX'
                ? 'CoinDCX Live'
                : connectedTradingAccount === 'EXNESS'
                  ? 'Exness Live'
                  : 'Trading Panel'}
        </span>
        {connectedTradingAccount === 'NONE' && (
          <span
            data-testid="bottom-panel-connect-badge"
            style={{
              fontSize: '9.5px',
              padding: '1px 5px',
              borderRadius: '4px',
              background: 'var(--bg-panel-elevated)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
              fontWeight: 600,
            }}
          >
            Connect
          </span>
        )}
        {connectedTradingAccount === 'PAPER' && paperPositions.length > 0 && (
          <span
            data-testid="bottom-panel-pill-badge"
            style={{
              fontSize: '10px',
              padding: '1px 5px',
              borderRadius: '4px',
              background:
                totalUnrealizedPnl >= 0 ? 'rgba(8, 153, 129, 0.14)' : 'rgba(242, 54, 69, 0.14)',
              color: totalUnrealizedPnl >= 0 ? '#089981' : '#f23645',
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {paperPositions.length} Pos ({totalUnrealizedPnl >= 0 ? '+' : ''}
            {formatDockCurrency(totalUnrealizedPnl, pnlDisplayCurrency)})
          </span>
        )}
        {isLiveConnected && (
          <span
            data-testid="bottom-panel-live-status-badge"
            style={{
              fontSize: '9.5px',
              padding: '1px 5px',
              borderRadius: '4px',
              background: isLiveChartOrderArmed
                ? 'rgba(245, 158, 11, 0.16)'
                : 'var(--bg-panel-elevated)',
              color: isLiveChartOrderArmed ? '#FBBF24' : 'var(--text-secondary)',
              fontWeight: 600,
            }}
          >
            {liveActiveCount > 0 ? `${liveActiveCount} Active` : isLiveChartOrderArmed ? 'ARMED' : 'LOCKED'}
          </span>
        )}
        {isTradingTabOpen ? (
          <ChevronDown
            size={iconSize}
            color={
              isLiveConnected
                ? '#FBBF24'
                : connectedTradingAccount === 'PAPER'
                  ? '#089981'
                  : 'var(--text-bright)'
            }
          />
        ) : (
          <ChevronUp size={iconSize} color="var(--text-muted)" />
        )}
      </button>

      <button
        type="button"
        className={`bottom-panel-toggle-pill statusbar-trading-tab ${isScannerActive ? 'active' : ''}`}
        data-testid="bottom-panel-scanner-pill"
        aria-label="Market Scanner"
        title={
          isScannerActive
            ? 'Switch back to Chart Tab'
            : 'Open Market Scanner in Upper Tab'
        }
        onClick={() => setActiveWorkspace(isScannerActive ? 'chart' : 'scanner')}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          height: '100%',
          padding: `0 ${padX}`,
          background: isScannerActive ? 'var(--bg-hover)' : 'transparent',
          border: 'none',
          borderTop: `2px solid ${isScannerActive ? '#38BDF8' : 'transparent'}`,
          borderRadius: 0,
          color: isScannerActive ? 'var(--text-bright)' : 'var(--text-primary)',
          cursor: 'pointer',
          fontFamily: 'var(--font-ui)',
          fontWeight: 600,
          fontSize,
          transition: 'background-color 0.14s ease, color 0.14s ease',
          whiteSpace: 'nowrap',
        }}
      >
        <Activity
          size={iconSize}
          color={isScannerActive ? '#38BDF8' : 'var(--text-secondary)'}
        />
        <span>Scanner</span>
        <ArrowUpRight
          size={11}
          color={isScannerActive ? '#38BDF8' : 'var(--text-muted)'}
        />
      </button>

      <button
        type="button"
        className={`bottom-panel-toggle-pill statusbar-trading-tab ${isOptionsActive ? 'active' : ''}`}
        data-testid="bottom-panel-options-pill"
        aria-label="Option Chain"
        title={
          isOptionsActive
            ? 'Switch back to Chart Tab'
            : 'Open Option Chain & Strategy Terminal in Upper Tab'
        }
        onClick={() => setActiveWorkspace(isOptionsActive ? 'chart' : 'options')}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          height: '100%',
          padding: `0 ${padX}`,
          background: isOptionsActive ? 'var(--bg-hover)' : 'transparent',
          border: 'none',
          borderTop: `2px solid ${isOptionsActive ? '#818CF8' : 'transparent'}`,
          borderRadius: 0,
          color: isOptionsActive ? 'var(--text-bright)' : 'var(--text-primary)',
          cursor: 'pointer',
          fontFamily: 'var(--font-ui)',
          fontWeight: 600,
          fontSize,
          transition: 'background-color 0.14s ease, color 0.14s ease',
          whiteSpace: 'nowrap',
        }}
      >
        <Table
          size={iconSize}
          color={isOptionsActive ? '#818CF8' : 'var(--text-secondary)'}
        />
        <span>Option Chain</span>
        <ArrowUpRight
          size={11}
          color={isOptionsActive ? '#818CF8' : 'var(--text-muted)'}
        />
      </button>

      <button
        type="button"
        className={`bottom-panel-toggle-pill statusbar-trading-tab ${activeWorkspace === 'journal' ? 'active' : ''}`}
        data-testid="bottom-panel-journal-pill"
        title={
          activeWorkspace === 'journal'
            ? 'Switch back to Chart Tab'
            : 'Open Trading Journal in New Upper Tab'
        }
        onClick={() => setActiveWorkspace(activeWorkspace === 'journal' ? 'chart' : 'journal')}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          height: '100%',
          padding: `0 ${padX}`,
          background: activeWorkspace === 'journal' ? 'var(--bg-hover)' : 'transparent',
          border: 'none',
          borderTop: `2px solid ${
            activeWorkspace === 'journal' ? 'var(--accent-primary)' : 'transparent'
          }`,
          borderRadius: 0,
          color: activeWorkspace === 'journal' ? 'var(--text-bright)' : 'var(--text-primary)',
          cursor: 'pointer',
          fontFamily: 'var(--font-ui)',
          fontWeight: 600,
          fontSize,
          transition: 'background-color 0.14s ease, color 0.14s ease',
          whiteSpace: 'nowrap',
        }}
      >
        <NotebookPen
          size={iconSize}
          color={activeWorkspace === 'journal' ? '#38BDF8' : 'var(--text-secondary)'}
        />
        <span>Trading Journal</span>
        {journalEntriesCount > 0 && (
          <span
            data-testid="bottom-journal-count-badge"
            style={{
              fontSize: '10px',
              padding: '1px 5px',
              borderRadius: '4px',
              background: 'var(--bg-panel-elevated)',
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-ui)',
              fontVariantNumeric: 'tabular-nums',
              fontWeight: 600,
            }}
          >
            {journalEntriesCount}
          </span>
        )}
        <ArrowUpRight
          size={11}
          color={activeWorkspace === 'journal' ? '#38BDF8' : 'var(--text-muted)'}
        />
      </button>

      {activeStrategyTester && (
        <button
          type="button"
          className={`bottom-panel-toggle-pill statusbar-trading-tab ${
            isPaperBottomPanelOpen && bottomTradingMode === 'strategy_tester' ? 'active' : ''
          }`}
          data-testid="bottom-panel-strategy-tester-pill"
          title="Toggle Strategy Tester Equity Curve"
          onClick={() => openBottomTradingMode('strategy_tester')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            height: '100%',
            padding: `0 ${padX}`,
            background:
              isPaperBottomPanelOpen && bottomTradingMode === 'strategy_tester'
                ? 'var(--bg-hover)'
                : 'transparent',
            border: 'none',
            borderTop: `2px solid ${
              isPaperBottomPanelOpen && bottomTradingMode === 'strategy_tester'
                ? '#10B981'
                : 'transparent'
            }`,
            borderRadius: 0,
            color:
              isPaperBottomPanelOpen && bottomTradingMode === 'strategy_tester'
                ? 'var(--text-bright)'
                : 'var(--text-primary)',
            cursor: 'pointer',
            fontFamily: 'var(--font-ui)',
            fontWeight: 600,
            fontSize,
            transition: 'background-color 0.14s ease, color 0.14s ease',
            whiteSpace: 'nowrap',
          }}
        >
          <Activity size={iconSize} color="#10B981" />
          <span>Strategy Tester</span>
          {activeStrategyTester.runResult.backtest && (
            <span
              style={{
                fontSize: '10px',
                padding: '1px 5px',
                borderRadius: '4px',
                background:
                  activeStrategyTester.runResult.backtest.metrics.netProfit >= 0
                    ? 'rgba(16, 185, 129, 0.14)'
                    : 'rgba(244, 63, 94, 0.14)',
                color:
                  activeStrategyTester.runResult.backtest.metrics.netProfit >= 0
                    ? '#10B981'
                    : '#F43F5E',
                fontVariantNumeric: 'tabular-nums',
                fontWeight: 700,
              }}
            >
              PF {activeStrategyTester.runResult.backtest.metrics.profitFactor.toFixed(2)}
            </span>
          )}
        </button>
      )}
    </div>
  );
};

export interface BottomTradingRightControlsProps {
  compact?: boolean;
  liveBrokerSummaryOverride?: TradingBrokerAccountSummary | null;
}

export const BottomTradingRightControls: React.FC<BottomTradingRightControlsProps> = ({
  compact = false,
  liveBrokerSummaryOverride,
}) => {
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const openBrokerConnectPanel = useAppStore((s) => s.openBrokerConnectPanel);
  const paperAccount = useAppStore((s) => s.paperAccount);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const appTheme = useAppStore((s) => s.appTheme);
  const tradingBrokerVaultVersion = useAppStore((s) => s.tradingBrokerVaultVersion);
  const [fetchedSummary, setFetchedSummary] = useState<TradingBrokerAccountSummary | null>(null);

  const isDark = appTheme !== 'light';
  const isLiveConnected =
    connectedTradingAccount === 'FYERS' ||
    connectedTradingAccount === 'EXNESS' ||
    connectedTradingAccount === 'COINDCX';

  useEffect(() => {
    if (liveBrokerSummaryOverride !== undefined) return;
    if (!isLiveConnected) {
      setFetchedSummary(null);
      return;
    }
    const bridge = window.insiderview?.tradingBroker;
    if (!bridge?.listAccounts) return;
    let active = true;
    void bridge
      .listAccounts()
      .then((list) => {
        if (!active || !list) return;
        const summary = list[connectedTradingAccount];
        setFetchedSummary(summary?.connected ? summary : null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [connectedTradingAccount, isLiveConnected, tradingBrokerVaultVersion, liveBrokerSummaryOverride]);

  const liveBrokerSummary =
    liveBrokerSummaryOverride !== undefined ? liveBrokerSummaryOverride : fetchedSummary;

  return (
    <div
      className="statusbar-trading-right"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: compact ? '8px' : '10px',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-ui)',
        fontSize: compact ? '11.5px' : '12.5px',
        fontWeight: 600,
        flexShrink: 0,
      }}
    >
      {isReplayActive && (
        <span
          style={{
            fontSize: '9px',
            background: '#f59e0b',
            color: '#000000',
            padding: '1px 4px',
            borderRadius: '3px',
            fontWeight: 600,
          }}
        >
          REPLAY
        </span>
      )}
      {connectedTradingAccount === 'PAPER' && (
        <span
          className="statusbar-equity-readout"
          style={{
            color: 'var(--text-secondary)',
            whiteSpace: 'nowrap',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          Equity:{' '}
          <strong style={{ color: 'var(--text-bright)', fontWeight: 600 }}>
            {formatDockCurrency(paperAccount.equity, paperAccount.currency || 'USD')}
          </strong>
        </span>
      )}
      {isLiveConnected && liveBrokerSummary?.balanceSummary && (
        <span
          data-testid="bottom-dock-live-balance"
          style={{
            color: 'var(--text-secondary)',
            whiteSpace: 'nowrap',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          Balance:{' '}
          <strong style={{ color: isDark ? '#34D399' : '#047857', fontWeight: 600 }}>
            {liveBrokerSummary.balanceSummary}
          </strong>
        </span>
      )}
      <button
        type="button"
        className={compact ? 'status-chip-btn statusbar-account-btn' : undefined}
        data-testid="bottom-dock-connect-account-btn"
        title="Connect or Switch Trading Account (Paper / FYERS / Exness / CoinDCX)"
        onClick={() => openBrokerConnectPanel()}
        style={
          compact
            ? {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                height: '21px',
                padding: '0 8px',
                fontWeight: 600,
                fontSize: '11.5px',
                color: 'var(--text-primary)',
                whiteSpace: 'nowrap',
              }
            : {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                height: '22px',
                padding: '0 9px',
                borderRadius: '5px',
                border: isDark ? '1px solid var(--border-subtle)' : '1px solid #d6d6d6',
                background: isDark ? 'transparent' : '#FFFFFF',
                color: isDark ? 'var(--text-primary)' : '#0F0F0F',
                boxShadow: isDark ? undefined : '0 1px 2px rgba(15, 15, 15, 0.04)',
                fontFamily: 'var(--font-ui)',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }
        }
      >
        <PlugZap size={11} color={isDark ? '#38BDF8' : '#0284C7'} />
        <span>{connectedTradingAccount === 'NONE' ? 'Connect Account' : 'Switch Account'}</span>
      </button>
    </div>
  );
};
