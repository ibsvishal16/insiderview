// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MobileScannerScreen, type MobilePalette } from '../MobileScreens';
import { clearMobileInstitutionalScannerCache } from '../MobileInstitutionalScannerPanels';
import type { MobileSymbolEntry } from '../mobileMarketFeed';

const DARK_PALETTE: MobilePalette = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#1F2937',
  inputBg: '#0F172A',
  border: '#1E293B',
  borderStrong: '#334155',
  text: '#E2E8F0',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#3B82F6',
  accentSoft: 'rgba(59,130,246,0.16)',
  accentText: '#60A5FA',
  green: '#089981',
  red: '#F23645',
  legendBg: 'rgba(15,23,42,0.85)',
};

const SAMPLE_SYMBOLS: MobileSymbolEntry[] = [
  {
    id: 'FYERS:STOCK:RELIANCE',
    symbol: 'RELIANCE',
    displayName: 'Reliance Industries',
    category: 'INDIAN',
    provider: 'FYERS',
    productType: 'STOCK',
    providerPair: 'NSE:RELIANCE-EQ',
    pricePrecision: 2,
    pipSize: 0.05,
  },
  {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / USDT',
    category: 'CRYPTO',
    provider: 'BINANCE_SPOT',
    productType: 'SPOT',
    providerPair: 'BTCUSDT',
    pricePrecision: 2,
    pipSize: 0.01,
  },
];

describe('Mobile 4-Tab Institutional Scanner (Sector, FII/DII, Delivery, Movers)', () => {
  beforeEach(() => {
    clearMobileInstitutionalScannerCache();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Sector Rotation, FII/DII Flow, Delivery Accumulation, and Movers tabs with 1-tap chart open', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/scanner/sector-rotation')) {
        return new Response(
          JSON.stringify({
            timeframe: '1D',
            benchmark: { index: 'NIFTY 50', last: 25931.5, pct1d: 0.82 },
            indiaVix: { last: 14.97, pct1d: 3.08 },
            summary: { totalSectors: 13, inflowCount: 5, outflowCount: 8, topInflowSector: 'REALTY' },
            sectors: [
              {
                index: 'NIFTY REALTY',
                shortName: 'REALTY',
                last: 960.35,
                pct1d: 2.6,
                pct1w: 0.58,
                pct1m: 7.43,
                activePct: 2.6,
                activeRs: 1.78,
                quadrant: 'IMPROVING_INFLOW',
                flowDirection: 'INFLOW',
                flowScore: 42.9,
                keyStocks: ['DLF', 'RELIANCE'],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/scanner/fii-dii')) {
        return new Response(
          JSON.stringify({
            days: 10,
            latestFnoDate: '2026-12-14',
            latestCash: {
              date: '2026-12-14',
              fiiBuyCr: 12450,
              fiiSellCr: 11200,
              fiiNetCr: 1250,
              diiBuyCr: 9800,
              diiSellCr: 8900,
              diiNetCr: 900,
              combinedNetCr: 2150,
            },
            latestParticipants: [
              {
                participant: 'FII',
                futIdxLong: 47607,
                futIdxShort: 133756,
                futIdxNet: -86149,
                futIdxLongPct: 26.25,
                futStkNet: 775817,
                optIdxCallNet: -170309,
                optIdxPutNet: 274956,
                totalNet: 751450,
              },
            ],
            summary: {
              fiiIdxFutLongPct: 26.25,
              fiiIdxFutBias: 'BEARISH',
              fiiIdxFutNet: -86149,
              fiiIdxFutNetChange: -1446,
              diiIdxFutNet: 14064,
              clientIdxFutLongPct: 67.12,
            },
            history: [
              {
                date: '2026-12-14',
                label: '14 Dec',
                fno: { fiiFutIdxNet: -86149, fiiFutIdxLongPct: 26.25, diiFutIdxNet: 14064 },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/scanner/delivery')) {
        return new Response(
          JSON.stringify({
            universe: 'FO',
            minDelivPct: 40,
            tradeDate: '2026-12-14',
            summary: {
              scannedCount: 131,
              matchedCount: 41,
              strongAccumulationCount: 4,
              highDeliveryCount: 10,
              distributionCount: 3,
              avgDelivPct: 54.89,
            },
            items: [
              {
                symbol: 'DELHIVERY',
                isFo: true,
                closePrice: 468.25,
                priceChgPct: 0.27,
                delivPct: 76.65,
                avg5dDelivPct: 51.98,
                delivDeltaPct: 24.67,
                tradedQty: 11020601,
                delivQty: 8447441,
                volRatio: 5.57,
                delivValueCr: 395.55,
                turnoverCr: 521.05,
                signal: 'STRONG_ACCUMULATION',
                accumulationScore: 99,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onSelectSymbol = vi.fn();
    const onToggleFavorite = vi.fn();

    render(
      <MobileScannerScreen
        palette={DARK_PALETTE}
        symbols={SAMPLE_SYMBOLS}
        quotes={{
          'BINANCE:SPOT:BTCUSDT': { price: 89500, changePct: 3.4 },
        }}
        favorites={[]}
        serverUrl="https://sync.test"
        onToggleFavorite={onToggleFavorite}
        onSelectSymbol={onSelectSymbol}
      />,
    );

    // 1. Sector tab loads by default with NIFTY 50, INDIA VIX, 4-Quadrant Map, RS Bars, and REALTY sector
    await waitFor(() => {
      expect(screen.getByTestId('mobile-scanner-sector-panel')).toBeTruthy();
      expect(screen.getByTestId('mobile-sector-quadrant-map')).toBeTruthy();
      expect(screen.getByTestId('mobile-sector-rs-bars')).toBeTruthy();
      expect(screen.getByText('14.97')).toBeTruthy();
      expect(screen.getByText('DLF')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('RELIANCE'));
    expect(onSelectSymbol).toHaveBeenCalledWith('FYERS:STOCK:RELIANCE');

    // 2. Switch to FII / DII tab -> renders Cash Market Flow + FII Trend Graph + Participant OI
    fireEvent.click(screen.getByTestId('scanner-tab-fii-dii'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-scanner-fii-dii-panel')).toBeTruthy();
      expect(screen.getByTestId('mobile-fii-dii-trend-chart')).toBeTruthy();
      expect(screen.getByText(/BEARISH/i)).toBeTruthy();
      expect(screen.getByText('Cash Market Flow')).toBeTruthy();
      expect(screen.getByText('FII')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('mobile-fii-metric-long-pct'));
    expect(screen.getByText('FII Long %')).toBeTruthy();

    // 3. Switch to Delivery tab -> renders DELHIVERY strong accumulation & opens chart on tap
    fireEvent.click(screen.getByTestId('scanner-tab-delivery'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-scanner-delivery-panel')).toBeTruthy();
      expect(screen.getByText('DELHIVERY')).toBeTruthy();
      expect(screen.getByText('STRONG ACCUM')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('DELHIVERY'));
    expect(onSelectSymbol).toHaveBeenCalledWith('FYERS:STOCK:DELHIVERY');

    // 4. Switch to Movers tab -> preserves live crypto/forex/NSE movers scanner
    fireEvent.click(screen.getByTestId('scanner-tab-movers'));
    expect(screen.getByText('BTCUSDT')).toBeTruthy();
  });
});
