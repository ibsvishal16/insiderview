import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EXCHANGE_PILLS } from '../utils/instrument-discovery';
import {
  deriveExchangeFromInstrumentId,
  sanitizeUserWorkspacePreferences,
  useAppStore,
} from '../store/useAppStore';
import { TopToolbar } from '../components/layout/TopToolbar';
import { OptionChainModal } from '../components/options/OptionChainModal';
import { backendClient } from '../services/backend-client';

describe('Exchange Scope & CoinDCX Activation Verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      isOptionChainOpen: false,
      optionChainProvider: 'COINDCX',
      optionChainUnderlying: 'BTC',
    });
  });

  it('includes COINDCX in EXCHANGE_PILLS alongside FYERS, Binance, and Exness', () => {
    const ids = EXCHANGE_PILLS.map((pill) => pill.id);
    expect(ids).toEqual(['ALL', 'FYERS', 'BINANCE', 'COINDCX', 'EXNESS_API']);
    expect(ids).toContain('COINDCX');
  });

  it('derives COINDCX and BINANCE from instrument identifiers while excluding legacy Delta Exchange', () => {
    expect(deriveExchangeFromInstrumentId('COINDCX:SPOT:BTCUSDT', 'BTCUSDT')).toBe('COINDCX');
    expect(deriveExchangeFromInstrumentId('COINDCX_FUTURES:BTCUSDT', 'BTCUSDT')).toBe('COINDCX');
    expect(deriveExchangeFromInstrumentId('BINANCE:SPOT:BTCUSDT', 'BTCUSDT')).toBe('BINANCE');
    expect(deriveExchangeFromInstrumentId('DELTA:BTCUSD', 'BTCUSD')).toBe('ALL');
  });

  it('preserves COINDCX exchange, selection, and watchlist entries while stripping Delta Exchange', () => {
    const sanitized = sanitizeUserWorkspacePreferences({
      selectedExchange: 'COINDCX',
      selectedInstrumentId: 'COINDCX_SPOT:BTCUSDT',
      watchlists: [
        {
          id: 'wl-mixed',
          name: 'Mixed',
          symbols: ['COINDCX_SPOT:BTCUSDT', 'BINANCE:SPOT:BTCUSDT', 'DELTA:BTCUSD'],
        },
      ],
    });

    expect(sanitized.selectedExchange).toBe('COINDCX');
    expect(sanitized.selectedInstrumentId).toBe('COINDCX_SPOT:BTCUSDT');
    expect(sanitized.watchlists[0].symbols).toEqual(['COINDCX_SPOT:BTCUSDT', 'BINANCE:SPOT:BTCUSDT']);
  });

  it('renders CoinDCX exchange pill in TopToolbar symbol search alongside Binance, Exness, and FYERS', () => {
    render(<TopToolbar />);
    fireEvent.click(screen.getByTestId('active-symbol-pill'));

    expect(screen.getByTestId('exchange-pill-coindcx')).toBeDefined();
    expect(screen.getByTestId('exchange-pill-binance')).toBeDefined();
    expect(screen.getByTestId('exchange-pill-exness_api')).toBeDefined();
    expect(screen.getByTestId('exchange-pill-fyers')).toBeDefined();
  });

  it('renders strictly ONLY CoinDCX and NSE provider buttons in OptionChainModal (no Deribit or Delta Exchange)', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'BTC',
      provider: 'COINDCX',
      exchange: 'COINDCX',
      spotPrice: 95000,
      spotChange24hPct: 0,
      status: 'LIVE',
      oiStatus: 'LIVE',
      coverageStatus: 'FULL',
      availableExpiries: ['261127'],
      availableExpiriesMeta: [{ code: '261127', formatted: '27 Nov 2026', dte: 7 }],
      selectedExpiry: '261127',
      dte: 7,
      totalCallOi: 1000,
      totalPutOi: 1000,
      pcrRatio: 1,
      maxPainStrike: 95000,
      gammaFlipStrike: 95000,
      callGammaWallStrike: 96000,
      putGammaWallStrike: 94000,
      netGexUsd: 0,
      contractMultiplier: 1,
      isStale: false,
      updatedAtMs: Date.now(),
      source: 'COINDCX_OPTIONS_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [],
    });

    useAppStore.setState({ isOptionChainOpen: true });
    render(<OptionChainModal />);

    await screen.findByTestId('opt-provider-coindcx');
    expect(screen.queryByRole('button', { name: /Delta Exchange/i })).toBeNull();
    expect(screen.queryByTestId('opt-provider-delta')).toBeNull();
    expect(screen.queryByTestId('opt-provider-deribit')).toBeNull();
    expect(screen.getByTestId('opt-provider-nse')).toBeDefined();
    expect(screen.getByTestId('opt-provider-coindcx')).toBeDefined();
  });
});
