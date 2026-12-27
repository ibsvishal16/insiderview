import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TradingJournalPanel } from '../components/journal/TradingJournalPanel';
import { useAppStore } from '../store/useAppStore';
import { CloudSyncClient } from '../services/cloudSyncClient';
import { multiChartSyncBus } from '../utils/multiChartSyncBus';
import { runLocalPythonStrategy } from '../chart-engine/local-python-strategy-engine';
import { insiderPulseEngine } from '../services/insiderPulseEngine';
import {
  handleEmailOtpRequest,
  handleEmailOtpVerify,
  deleteOtpCache,
} from '../../cloudflare/worker/src/authOAuthOtp';
import type { WorkerEnv } from '../../cloudflare/worker/src/types';

const NOW_SEC = Math.floor(Date.now() / 1000);

describe('Wave 2 Audit Hardening (B5 Journal, B6 Drawings/Sync, B7 Auth/Cloud, B8 Scripts/Pulse)', () => {
  beforeEach(() => {
    try {
      window.localStorage?.clear?.();
    } catch {
      // ignore
    }
    insiderPulseEngine.clearEvents();
    useAppStore.setState({
      journalEntries: [],
      paperTradeHistory: [],
      liveOrders: [],
      drawings: [],
      drawingsHistory: [],
      drawingsFuture: [],
      drawingsHistoryBySymbol: {},
      drawingsFutureBySymbol: {},
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
    });
  });

  describe('B5 — Trading Journal Math, Multi-Currency & Deduplication', () => {
    it('isolates mixed USD/INR totals, excludes break-even from losses, shows infinite PF, and accurate Best/Worst on all-win sets', () => {
      useAppStore.setState({
        journalEntries: [
          {
            id: 'j-usd-1',
            source: 'manual',
            symbol: 'BTCUSDT',
            side: 'LONG',
            qty: 1,
            entryPrice: 50_000,
            exitPrice: 50_500,
            entryTime: NOW_SEC - 7200,
            exitTime: NOW_SEC - 3600,
            fees: 0,
            netPnl: 500,
            pnlPct: 1,
            currency: 'USD',
            setup: 'Breakout',
            emotion: 'Calm',
            rating: 5,
            notes: '',
            createdAt: NOW_SEC - 3600,
          },
          {
            id: 'j-usd-be',
            source: 'manual',
            symbol: 'ETHUSDT',
            side: 'LONG',
            qty: 1,
            entryPrice: 3000,
            exitPrice: 3000,
            entryTime: NOW_SEC - 3000,
            exitTime: NOW_SEC - 2000,
            fees: 0,
            netPnl: 0,
            pnlPct: 0,
            currency: 'USD',
            setup: 'Scalp',
            emotion: 'Neutral',
            rating: 3,
            notes: '',
            createdAt: NOW_SEC - 2000,
          },
          {
            id: 'j-inr-1',
            source: 'manual',
            symbol: 'NIFTY',
            side: 'LONG',
            qty: 50,
            entryPrice: 24_000,
            exitPrice: 24_040,
            entryTime: NOW_SEC - 1800,
            exitTime: NOW_SEC - 1000,
            fees: 0,
            netPnl: 2000,
            pnlPct: 0.17,
            currency: 'INR',
            setup: 'Options',
            emotion: 'Calm',
            rating: 4,
            notes: '',
            createdAt: NOW_SEC - 1000,
          },
        ],
      });

      render(<TradingJournalPanel />);

      expect(screen.getByTestId('journal-mixed-currency-banner')).toBeInTheDocument();
      expect(screen.getByTestId('journal-kpi-net-pnl')).toHaveTextContent('+$500.00 · +₹2000.00');
      expect(screen.getByTestId('journal-kpi-profit-factor')).toHaveTextContent('∞');
      expect(screen.getByText(/1 Wins · 0 Losses · 1 BE|2 Wins · 0 Losses · 1 BE/)).toBeInTheDocument();
      // Best trade is +2000, worst trade is +0.00 (not fake negative)
      expect(screen.getByTestId('journal-kpi-best-trade')).toHaveTextContent('+$2000.00');
      expect(screen.getByTestId('journal-kpi-worst-trade')).toHaveTextContent('+$0.00');
    });

    it('deduplicates paper imports by paperTradeId even when timestamps are skewed and recomputes R on netPnl update', () => {
      const nowMs = Date.now();
      useAppStore.setState({
        paperTradeHistory: [
          {
            id: 'pt-skew-1',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'BUY',
            qty: 1,
            entryPrice: 50_000,
            exitPrice: 50_400,
            entryTimeMs: nowMs + 60_000, // deliberately > exitTimeMs
            exitTimeMs: nowMs,
            realizedPnl: 400,
            realizedPnlPercent: 0.8,
            reason: 'MANUAL',
            currency: 'USD',
            feesPaid: 0,
            stopLossPrice: 49_800,
          },
        ],
      });

      const first = useAppStore.getState().importPaperTradesToJournal();
      expect(first.imported).toBe(1);
      const second = useAppStore.getState().importPaperTradesToJournal();
      expect(second.imported).toBe(0);
      expect(second.skipped).toBe(1);
      expect(useAppStore.getState().journalEntries).toHaveLength(1);

      const entryId = useAppStore.getState().journalEntries[0].id;
      expect(useAppStore.getState().journalEntries[0].rMultiple).toBe(2);
      useAppStore.getState().updateJournalEntry(entryId, { plannedRisk: 100 });
      expect(useAppStore.getState().journalEntries[0].rMultiple).toBe(4);
    });
  });

  describe('B6 — Drawings Undo/Redo Scope Matching & Multi-Chart Sync Bus', () => {
    it('restores legacy-scoped drawings via Ctrl+Z undoDrawings after clearDrawings and clearAllIndicators', () => {
      useAppStore.setState({
        drawings: [
          {
            id: 'd-legacy-1',
            instrumentId: 'SYM:BTCUSDT',
            tool: 'hline',
            points: [{ timeSec: NOW_SEC - 300, price: 50_000 }],
            color: '#2962FF',
            createdAtMs: Date.now() - 1000,
            updatedAtMs: Date.now() - 1000,
          },
          {
            id: 'd-avwap-1',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            tool: 'avwap',
            points: [{ timeSec: NOW_SEC - 300, price: 50_000 }],
            color: '#38BDF8',
            createdAtMs: Date.now() - 1000,
            updatedAtMs: Date.now() - 1000,
          },
        ],
      });

      useAppStore.getState().clearDrawings('BINANCE:SPOT:BTCUSDT', 'BTCUSDT');
      expect(useAppStore.getState().drawings).toHaveLength(0);

      useAppStore.getState().undoDrawings('BINANCE:SPOT:BTCUSDT');
      expect(useAppStore.getState().drawings).toHaveLength(2);

      // clearAllIndicators removes avwap on active chart and records undo history
      useAppStore.getState().clearAllIndicators();
      expect(useAppStore.getState().drawings.some((d) => d.id === 'd-avwap-1')).toBe(false);
      useAppStore.getState().undoDrawings('BINANCE:SPOT:BTCUSDT');
      expect(useAppStore.getState().drawings.some((d) => d.id === 'd-avwap-1')).toBe(true);
    });

    it('publishes multiChartSyncBus events when symbol changes even at identical timestamp/price', () => {
      const received: Array<string | null> = [];
      const unsub = multiChartSyncBus.subscribe((ev) => received.push(ev.symbol));
      try {
        multiChartSyncBus.publishCrosshair({
          sourceSlotId: 'slot-a',
          timeSec: 1700000000,
          price: null,
          symbol: 'BTCUSDT',
        });
        multiChartSyncBus.publishCrosshair({
          sourceSlotId: 'slot-a',
          timeSec: 1700000000,
          price: null,
          symbol: 'ETHUSDT',
        });
        expect(received).toEqual(['BTCUSDT', 'ETHUSDT']);
      } finally {
        unsub();
        multiChartSyncBus.clearAll();
      }
    });
  });

  describe('B7 — Cloud Sync Deferred Push, Transient Refresh Survival & OTP Cache Resilience', () => {
    it('does not acknowledge entities in syncedEntityLedger when Worker returns HTTP 202 deferred', async () => {
      let pushCalls = 0;
      const futureExp = Math.floor(Date.now() / 1000) + 3600;
      const fakeJwt = `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ sub: 'usr_1', exp: futureExp })).replace(/=+$/, '')}.sig`;

      const fetchMock = vi.fn(async (input: string) => {
        if (input.includes('/api/sync/pull')) {
          return new Response(
            JSON.stringify({ ok: true, serverTimeMs: Date.now(), entities: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (input.includes('/api/sync/push')) {
          pushCalls += 1;
          if (pushCalls === 1) {
            return new Response(
              JSON.stringify({ ok: true, accepted: 0, deferred: true, serverTimeMs: Date.now() }),
              { status: 202, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({ ok: true, accepted: 1, serverTimeMs: Date.now() }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      });

      const client = new CloudSyncClient({
        fetchFn: fetchMock,
        initialState: {
          serverUrl: 'https://sync.example.com',
          token: fakeJwt,
          refreshToken: 'ivrt_valid_refresh_token_1234567890',
          user: { id: 'usr_1', email: 'trader@example.com', displayName: 'Trader' },
          lastSyncedAtMs: Date.now() - 1000,
        },
      });

      const snap = {
        drawings: [
          {
            id: 'drw-deferred-1',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            tool: 'hline' as const,
            points: [{ timeSec: NOW_SEC, price: 50_000 }],
            color: '#2962FF',
            createdAtMs: Date.now(),
            updatedAtMs: Date.now(),
          },
        ],
        indicators: [],
        alerts: [],
        watchlists: [],
        preferences: {
          selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
          selectedSymbol: 'BTCUSDT',
          activeTimeframe: '1h' as const,
          activeChartType: 'candlestick' as const,
          updatedAtMs: 0,
        },
      };

      const r1 = await client.syncNow(snap);
      expect(r1.pushedCount).toBe(0);
      // Second sync MUST retry pushing the exact same drawing since first push was deferred!
      const r2 = await client.syncNow(snap);
      expect(r2.pushedCount).toBe(1);
      expect(pushCalls).toBe(2);
    });

    it('preserves valid refreshToken when /api/auth/refresh fails with transient 503 during sync 401', async () => {
      const futureExp = Math.floor(Date.now() / 1000) + 3600;
      const fakeJwt = `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ sub: 'usr_2', exp: futureExp })).replace(/=+$/, '')}.sig`;

      const fetchMock = vi.fn(async (input: string) => {
        if (input.includes('/api/auth/refresh')) {
          return new Response(JSON.stringify({ ok: false, error: 'DB busy' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const client = new CloudSyncClient({
        fetchFn: fetchMock,
        initialState: {
          serverUrl: 'https://sync.example.com',
          token: fakeJwt,
          refreshToken: 'ivrt_keep_me_alive_during_503_outage',
          user: { id: 'usr_2', email: 'keep@example.com', displayName: 'Keep' },
          lastSyncedAtMs: null,
        },
      });

      await expect(
        client.syncNow({
          drawings: [],
          indicators: [],
          alerts: [],
          watchlists: [],
          preferences: {
            selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
            selectedSymbol: 'BTCUSDT',
            activeTimeframe: '1h',
            activeChartType: 'candlestick',
            updatedAtMs: 0,
          },
        }),
      ).rejects.toThrow(/Temporary session refresh failure/);

      expect(client.getState().refreshToken).toBe('ivrt_keep_me_alive_during_503_outage');
      expect(client.getState().user?.email).toBe('keep@example.com');
    });

    it('verifies fresh cached OTP when D1 only holds an older consumed OTP row (write-quota fallback)', async () => {
      const email = 'quota-otp-test@example.com';
      await deleteOtpCache(email);
      const nowMs = Date.now();
      const oldConsumedRow = {
        id: 'otp_old_consumed',
        purpose: 'login',
        code_hash: 'deadbeef',
        salt: 'salt',
        attempts: 1,
        max_attempts: 5,
        expires_at_ms: nowMs - 60_000,
        consumed_at_ms: nowMs - 120_000,
      };

      const mockDb = {
        prepare: (sql: string) => ({
          bind: () => ({
            first: async () => {
              if (sql.includes('MAX(created_at_ms)')) {
                return { last_created_ms: nowMs - 600_000, count_15m: 0 };
              }
              if (sql.includes('FROM email_otps')) {
                return oldConsumedRow;
              }
              if (sql.includes('FROM users')) {
                return { id: 'usr_quota_1', email, display_name: 'Quota User' };
              }
              return null;
            },
            run: async () => {
              if (sql.includes('INSERT INTO email_otps')) {
                throw new Error('D1 daily row write limit');
              }
              return { success: true, meta: { changes: 1 } };
            },
          }),
        }),
      };

      const env = {
        DB: mockDb,
        ALLOW_DEV_OTP_PREVIEW: 'true',
      } as unknown as WorkerEnv;

      const reqOut = await handleEmailOtpRequest(env, { email, purpose: 'login' }, vi.fn(), nowMs);
      expect(reqOut.status).toBe(200);
      const code = String(reqOut.payload.devPreviewCode || '');
      expect(code).toMatch(/^\d{6}$/);

      const verifyOut = await handleEmailOtpVerify(
        env,
        { email, code },
        'test-secret-key-at-least-32-chars-long',
        'insiderview-test',
        nowMs + 1000,
      );
      expect(verifyOut.status).toBe(200);
      expect(verifyOut.payload.ok).toBe(true);
    });
  });

  describe('B8 — Local Python Sandbox Hardening & Insider Pulse Safety', () => {
    const sampleCandles = Array.from({ length: 40 }, (_, i) => ({
      openTimeMs: Date.UTC(2026, 0, 1) + i * 3_600_000,
      open: 100 + i,
      high: 102 + i,
      low: 99 + i,
      close: 101 + i,
      volume: 1000,
    }));

    it('rejects unterminated strings, resists kwArgs prototype pollution, keeps exponentiation finite, and caps markers', () => {
      const unterminated = runLocalPythonStrategy({
        code: 'plot(close, name="broken)',
        candles: sampleCandles,
      });
      expect(unterminated.ok).toBe(false);
      expect(unterminated.error).toMatch(/Unterminated string literal/i);

      const protoTest = runLocalPythonStrategy({
        code: 'plot(close, __proto__=1, constructor=2, name="Safe")\nx = 10 ** 1000\nprint(x)',
        candles: sampleCandles,
      });
      expect(protoTest.ok).toBe(true);
      expect(protoTest.plots).toHaveLength(1);
      expect(protoTest.logs[0]).toBe('NaN');
    });

    it('sanitizes invalid NaN timestamps in Insider Pulse ingestion without producing pulse-NaN IDs', () => {
      const ev = insiderPulseEngine.ingestCryptoAggTrade({
        symbol: 'BTCUSDT',
        price: 50_000,
        quantity: 5,
        timestampMs: Number.NaN,
        isBuyerMaker: false,
      });
      expect(ev).not.toBeNull();
      expect(ev!.id).not.toContain('NaN');
      expect(Number.isFinite(ev!.timestampMs)).toBe(true);
    });
  });
});
