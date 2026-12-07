import { describe, it, expect } from 'vitest';
import {
  isExnessOrForex,
  getForexPipSize,
  formatPipMovement,
} from '../utils/pip-calculator';

describe('Pip Calculator for Exness and Forex', () => {
  describe('isExnessOrForex detection', () => {
    it('detects Exness data provider or composite ID', () => {
      expect(
        isExnessOrForex({ dataProvider: 'EXNESS_API' }, 'AUDCAD'),
      ).toBe(true);

      expect(
        isExnessOrForex({ id: 'EXNESS:FOREX:EURUSD' }, 'EURUSD'),
      ).toBe(true);

      expect(
        isExnessOrForex(undefined, 'AUDCAD', 'EXNESS_API'),
      ).toBe(true);

      expect(
        isExnessOrForex(undefined, undefined, undefined, 'EXNESS:FOREX:AUDCAD'),
      ).toBe(true);
    });

    it('detects FOREX asset category', () => {
      expect(
        isExnessOrForex({ assetCategory: 'FOREX' }, 'EURGBP'),
      ).toBe(true);
    });

    it('detects 6-character forex pairs like AUDCAD or USDJPY even if instrument metadata is minimal', () => {
      expect(isExnessOrForex(null, 'AUDCAD')).toBe(true);
      expect(isExnessOrForex(null, 'USDJPY')).toBe(true);
      expect(isExnessOrForex(null, 'GBPUSD')).toBe(true);
    });

    it('returns false for crypto or non-exness instruments', () => {
      expect(
        isExnessOrForex(
          { dataProvider: 'BINANCE', assetCategory: 'CRYPTO' },
          'BTCUSDT',
          'BINANCE',
        ),
      ).toBe(false);

      expect(
        isExnessOrForex(
          { dataProvider: 'BINANCE', assetCategory: 'CRYPTO' },
          'ETHUSDT',
        ),
      ).toBe(false);
    });
  });

  describe('getForexPipSize', () => {
    it('uses instrument pipSize if provided and valid', () => {
      expect(getForexPipSize({ pipSize: 0.0001 }, 'AUDCAD')).toBe(0.0001);
      expect(getForexPipSize({ pipSize: 0.01 }, 'USDJPY')).toBe(0.01);
      expect(getForexPipSize({ pipSize: 0.001 }, 'XAGUSD')).toBe(0.001);
    });

    it('defaults standard forex pairs to 0.0001 (4th decimal)', () => {
      expect(getForexPipSize(null, 'AUDCAD')).toBe(0.0001);
      expect(getForexPipSize(null, 'EURUSD')).toBe(0.0001);
      expect(getForexPipSize(null, 'GBPCAD')).toBe(0.0001);
    });

    it('defaults JPY pairs to 0.01 (2nd decimal)', () => {
      expect(getForexPipSize(null, 'USDJPY')).toBe(0.01);
      expect(getForexPipSize(null, 'EURJPY')).toBe(0.01);
      expect(getForexPipSize(null, 'GBPJPY')).toBe(0.01);
    });

    it('defaults Gold (XAUUSD) to 0.01 and Silver (XAGUSD) to 0.001', () => {
      expect(getForexPipSize(null, 'XAUUSD')).toBe(0.01);
      expect(getForexPipSize(null, 'XAGUSD')).toBe(0.001);
    });
  });

  describe('formatPipMovement', () => {
    it('accurately computes positive pip movement for AUDCAD (as seen in user screenshot)', () => {
      const diff = 0.00840936;
      const res = formatPipMovement(
        diff,
        { dataProvider: 'EXNESS_API', symbol: 'AUDCAD', pipSize: 0.0001 },
        'AUDCAD',
      );

      expect(res.isExness).toBe(true);
      expect(res.pips).toBeCloseTo(84.0936, 4);
      expect(res.pipsStr).toBe('+84.1 pips');
    });

    it('accurately computes negative pip movement for AUDCAD', () => {
      const diff = -0.0035;
      const res = formatPipMovement(
        diff,
        { dataProvider: 'EXNESS_API', symbol: 'AUDCAD', pipSize: 0.0001 },
        'AUDCAD',
      );

      expect(res.isExness).toBe(true);
      expect(res.pips).toBeCloseTo(-35.0, 4);
      expect(res.pipsStr).toBe('-35.0 pips');
    });

    it('accurately computes pip movement for USDJPY (0.01 pip size)', () => {
      const diff = 1.25;
      const res = formatPipMovement(
        diff,
        { dataProvider: 'EXNESS_API', symbol: 'USDJPY', pipSize: 0.01 },
        'USDJPY',
      );

      expect(res.isExness).toBe(true);
      expect(res.pips).toBeCloseTo(125.0, 4);
      expect(res.pipsStr).toBe('+125.0 pips');
    });

    it('formats sub-pip movements (< 0.1 pip) with 2 decimal precision', () => {
      const diff = 0.000004; // 0.04 pips
      const res = formatPipMovement(
        diff,
        { dataProvider: 'EXNESS_API', symbol: 'EURUSD', pipSize: 0.0001 },
        'EURUSD',
      );

      expect(res.isExness).toBe(true);
      expect(res.pipsStr).toBe('+0.04 pips');
    });

    it('returns empty pipsStr for non-Exness instruments', () => {
      const diff = 500;
      const res = formatPipMovement(
        diff,
        { dataProvider: 'BINANCE', assetCategory: 'CRYPTO', symbol: 'BTCUSDT' },
        'BTCUSDT',
        'BINANCE',
      );

      expect(res.isExness).toBe(false);
      expect(res.pipsStr).toBe('');
    });
  });
});
