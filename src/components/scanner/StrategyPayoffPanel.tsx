import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LineChart, Plus, RefreshCw, Save, Search, Trash2, X } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  OptionChainSnapshot,
  OptionStrikeRow,
  SavedPayoffStrategy,
  StrategyPayoffTemplateId,
} from '../../types/market';
import {
  analyzeStrategyPayoff,
  buildStrategyTemplateLegs,
  type StrategyLeg,
} from './payoff-engine';
import { resolveOptionLotMeta } from '../../services/trading/ExchangeSpecEngine';

type MarketType = 'NSE' | 'CRYPTO';

const TEMPLATE_OPTIONS: ReadonlyArray<{ id: StrategyPayoffTemplateId; label: string }> = [
  { id: 'IRON_CONDOR', label: 'Iron Condor' },
  { id: 'SHORT_STRANGLE', label: 'Short Strangle' },
  { id: 'SHORT_STRADDLE', label: 'Short Straddle' },
  { id: 'IRON_FLY', label: 'Iron Fly' },
  { id: 'BULL_PUT_SPREAD', label: 'Bull Put Spread' },
  { id: 'BEAR_CALL_SPREAD', label: 'Bear Call Spread' },
  { id: 'BULL_CALL_DEBIT', label: 'Bull Call Spread' },
  { id: 'BEAR_PUT_DEBIT', label: 'Bear Put Spread' },
  { id: 'CUSTOM', label: 'Custom' },
];

const NSE_PRESETS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'RELIANCE', 'TCS'] as const;
const CRYPTO_PRESETS = ['BTC', 'ETH', 'SOL'] as const;

function normalizeUnderlying(raw: string, market: MarketType): string {
  const clean = raw
    .trim()
    .toUpperCase()
    .replace(/^NSE:/, '')
    .replace(/^FYERS:(?:INDEX|STOCK|EQUITY):/, '')
    .replace(/-EQ$|-INDEX$/, '')
    .replace(/[^A-Z0-9&-]/g, '');
  if (!clean) return market === 'NSE' ? 'NIFTY' : 'BTC';
  if (market === 'CRYPTO') {
    if (clean === 'BTCUSDT' || clean === 'BTCUSD') return 'BTC';
    if (clean === 'ETHUSDT' || clean === 'ETHUSD') return 'ETH';
    if (clean === 'SOLUSDT' || clean === 'SOLUSD') return 'SOL';
    return clean;
  }
  if (clean === 'NIFTY50') return 'NIFTY';
  if (clean === 'NIFTYBANK') return 'BANKNIFTY';
  return clean;
}

function formatMoney(val: number | null, currency: string, signed = false): string {
  if (val === null) return 'Unlimited';
  if (!Number.isFinite(val)) return '--';
  const sign = signed ? (val > 0 ? '+' : val < 0 ? '-' : '') : val < 0 ? '-' : '';
  return `${sign}${currency}${Math.abs(val).toLocaleString('en-US', {
    maximumFractionDigits: Math.abs(val) >= 100 ? 0 : 2,
  })}`;
}

export const StrategyPayoffPanel: React.FC = () => {
  const appTheme = useAppStore((s) => s.appTheme);
  const {
    market,
    underlying,
    selectedExpiry,
    template,
    savedStrategies = [],
  } = useAppStore((s) => s.scannerPreferences.strategyPayoff);
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [searchInput, setSearchInput] = useState<string>(underlying);
  const [saveName, setSaveName] = useState<string>('');
  const [chain, setChain] = useState<OptionChainSnapshot | null>(null);
  const [legs, setLegs] = useState<StrategyLeg[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [daysForward, setDaysForward] = useState<number>(0);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const selectedExpiryRef = useRef(selectedExpiry);
  selectedExpiryRef.current = selectedExpiry;
  const templateRef = useRef(template);
  templateRef.current = template;
  const legsRef = useRef(legs);
  legsRef.current = legs;

  const colors = useMemo(
    () => ({
      bg: isDark ? '#0F131D' : '#FFFFFF',
      cardBg: isDark ? '#151A28' : '#F8FAFC',
      headerBg: isDark ? 'rgba(0, 0, 0, 0.18)' : '#F1F5F9',
      border: isDark ? 'rgba(255, 255, 255, 0.09)' : '#E2E8F0',
      text: isDark ? '#E1E3E6' : '#0F172A',
      subText: isDark ? '#848E9C' : '#64748B',
      inputBg: isDark ? '#0B0E14' : '#FFFFFF',
      grid: isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(15, 23, 42, 0.08)',
    }),
    [isDark],
  );

  const currency = market === 'NSE' ? '₹' : '$';
  const lotSize = useMemo(() => {
    const isNse = market === 'NSE';
    if (chain?.contractMultiplier && chain.contractMultiplier > (isNse ? 1 : 0)) {
      return chain.contractMultiplier;
    }
    return isNse
      ? resolveOptionLotMeta({ underlying, provider: 'NSE' }).lotSize
      : chain?.contractMultiplier && chain.contractMultiplier > 0
        ? chain.contractMultiplier
        : 1;
  }, [chain?.contractMultiplier, market, underlying]);

  const loadReqIdRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadChain = useCallback(
    async (targetMarket: MarketType, targetUnderlying: string, expiryOverride?: string) => {
      const reqId = ++loadReqIdRef.current;
      const provider = targetMarket === 'NSE' ? 'NSE' : 'COINDCX';
      setIsLoading(true);
      setErrorMsg(null);
      try {
        const snap = await backendClient.fetchOptionChain({
          underlying: targetUnderlying,
          provider,
          ...(expiryOverride ? { expiry: expiryOverride } : {}),
        });
        if (!isMountedRef.current || reqId !== loadReqIdRef.current) return;
        setChain(snap);
        const latestPrefs = useAppStore.getState().scannerPreferences.strategyPayoff;
        if (
          snap?.selectedExpiry &&
          snap.selectedExpiry !== latestPrefs.selectedExpiry
        ) {
          updateScannerPreferences({
            strategyPayoff: { selectedExpiry: snap.selectedExpiry },
          });
        }
        const activeTemplate = latestPrefs.template ?? templateRef.current;
        if (activeTemplate === 'CUSTOM') {
          const restored = (latestPrefs.customLegs ?? []).map((l) => ({ ...l }));
          legsRef.current = restored;
          setLegs(restored);
        } else {
          const built = buildStrategyTemplateLegs(activeTemplate, snap);
          legsRef.current = built;
          setLegs(built);
        }
        setDaysForward(0);
        setHoverIdx(null);
        if (snap && snap.coverageStatus === 'UNAVAILABLE' && snap.statusReason) {
          setErrorMsg(snap.statusReason);
        }
      } catch (err) {
        if (!isMountedRef.current || reqId !== loadReqIdRef.current) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load option chain.');
      } finally {
        if (isMountedRef.current && reqId === loadReqIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [updateScannerPreferences],
  );

  useEffect(() => {
    setSearchInput(underlying);
  }, [underlying]);

  useEffect(() => {
    void loadChain(market, underlying, selectedExpiryRef.current || undefined);
  }, [market, underlying, loadChain]);

  const dteDays = useMemo(() => {
    if (typeof chain?.dte === 'number' && Number.isFinite(chain.dte) && chain.dte >= 0) {
      return chain.dte;
    }
    return 7;
  }, [chain?.dte]);

  const availableStrikes = useMemo(() => {
    if (!chain?.strikes) return [];
    return [...chain.strikes].sort((a, b) => a.strike - b.strike);
  }, [chain?.strikes]);

  const strikeMap = useMemo(() => {
    const map = new Map<number, OptionStrikeRow>();
    for (const row of availableStrikes) {
      map.set(row.strike, row);
    }
    return map;
  }, [availableStrikes]);

  const lookupContractQuote = useCallback(
    (strike: number, side: 'CALL' | 'PUT') => {
      const row = strikeMap.get(strike);
      return (side === 'CALL' ? row?.call : row?.put) ?? null;
    },
    [strikeMap],
  );

  const persistCustomLegs = useCallback(
    (nextLegs: StrategyLeg[]) => {
      const cloned = nextLegs.map((l) => ({ ...l }));
      legsRef.current = cloned;
      setLegs(cloned);
      setHoverIdx(null);
      updateScannerPreferences({
        strategyPayoff: {
          template: 'CUSTOM',
          customLegs: cloned,
        },
      });
    },
    [updateScannerPreferences],
  );

  const handleMarketSwitch = (nextMarket: MarketType) => {
    if (nextMarket === market) return;
    const defaultUnd = nextMarket === 'NSE' ? 'NIFTY' : 'BTC';
    selectedExpiryRef.current = '';
    setChain(null);
    setLegs([]);
    legsRef.current = [];
    setHoverIdx(null);
    setSearchInput(defaultUnd);
    updateScannerPreferences({
      strategyPayoff: {
        market: nextMarket,
        underlying: defaultUnd,
        selectedExpiry: '',
        ...(templateRef.current === 'CUSTOM' ? { template: 'IRON_CONDOR' as StrategyPayoffTemplateId } : {}),
        customLegs: [],
      },
    });
  };

  const handleSelectUnderlying = (rawSym: string) => {
    const norm = normalizeUnderlying(rawSym, market);
    if (!norm) return;
    setSearchInput(norm);
    if (norm === underlying) {
      void loadChain(market, norm, selectedExpiry || undefined);
    } else {
      selectedExpiryRef.current = '';
      setChain(null);
      setLegs([]);
      legsRef.current = [];
      setHoverIdx(null);
      updateScannerPreferences({
        strategyPayoff: {
          underlying: norm,
          selectedExpiry: '',
          ...(templateRef.current === 'CUSTOM' ? { template: 'IRON_CONDOR' as StrategyPayoffTemplateId } : {}),
          customLegs: [],
        },
      });
    }
  };

  const handleTemplateSelect = (tplId: StrategyPayoffTemplateId) => {
    if (tplId === 'CUSTOM') {
      persistCustomLegs(legsRef.current);
      return;
    }
    updateScannerPreferences({ strategyPayoff: { template: tplId } });
    if (chain) {
      const built = buildStrategyTemplateLegs(tplId, chain);
      legsRef.current = built;
      setLegs(built);
      setHoverIdx(null);
    }
  };

  const handleClearLegs = () => {
    persistCustomLegs([]);
  };

  const handleAddLeg = () => {
    if (availableStrikes.length === 0) return;
    const spot = chain?.spotPrice || availableStrikes[Math.floor(availableStrikes.length / 2)].strike;
    let atm = availableStrikes[0];
    let bestDiff = Infinity;
    for (const r of availableStrikes) {
      if (Math.abs(r.strike - spot) < bestDiff) {
        bestDiff = Math.abs(r.strike - spot);
        atm = r;
      }
    }
    const q = atm.call ?? atm.put;
    const side: 'CALL' | 'PUT' = atm.call ? 'CALL' : 'PUT';
    const nextLegs: StrategyLeg[] = [
      ...legsRef.current,
      {
        id: `leg-custom-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        action: 'SELL',
        side,
        strike: atm.strike,
        lots: 1,
        premium: Number((q?.ltp && q.ltp > 0 ? q.ltp : 10).toFixed(2)),
        iv: Number((q?.iv && q.iv > 0 ? q.iv : market === 'NSE' ? 16 : 50).toFixed(2)),
        enabled: true,
      },
    ];
    persistCustomLegs(nextLegs);
  };

  const updateLeg = (id: string, patch: Partial<StrategyLeg>, refreshQuote = false) => {
    const nextLegs = legsRef.current.map((leg) => {
      if (leg.id !== id) return leg;
      const nextStrike = patch.strike ?? leg.strike;
      const nextSide = patch.side ?? leg.side;
      if (refreshQuote) {
        const q = lookupContractQuote(nextStrike, nextSide);
        const ltp = q && q.ltp > 0 ? q.ltp : q && q.ask > 0 ? q.ask : leg.premium;
        const iv = q && q.iv > 0 ? q.iv : leg.iv;
        return {
          ...leg,
          ...patch,
          premium: Number(ltp.toFixed(2)),
          iv: Number(iv.toFixed(2)),
        };
      }
      return { ...leg, ...patch };
    });
    persistCustomLegs(nextLegs);
  };

  const deleteLeg = (id: string) => {
    persistCustomLegs(legsRef.current.filter((l) => l.id !== id));
  };

  const handleSaveCustomStrategy = () => {
    const cleanName = saveName.trim().slice(0, 40);
    if (!cleanName || legsRef.current.length === 0) return;
    const snapshotLegs = legsRef.current.map((l) => ({ ...l }));
    const existingIdx = savedStrategies.findIndex(
      (s) => s.name.toLowerCase() === cleanName.toLowerCase(),
    );
    const entry: SavedPayoffStrategy = {
      id: existingIdx >= 0 ? savedStrategies[existingIdx].id : `custom-${Date.now()}`,
      name: cleanName,
      market,
      underlying,
      legs: snapshotLegs,
    };
    const nextSaved =
      existingIdx >= 0
        ? savedStrategies.map((s, i) => (i === existingIdx ? entry : s))
        : [entry, ...savedStrategies].slice(0, 20);
    legsRef.current = snapshotLegs;
    setLegs(snapshotLegs);
    setSaveName('');
    updateScannerPreferences({
      strategyPayoff: {
        template: 'CUSTOM',
        customLegs: snapshotLegs,
        savedStrategies: nextSaved,
      },
    });
  };

  const handleLoadSavedStrategy = (strat: SavedPayoffStrategy) => {
    const cloned = strat.legs.map((l) => ({ ...l }));
    legsRef.current = cloned;
    setLegs(cloned);
    setHoverIdx(null);
    if (strat.market !== market || strat.underlying !== underlying) {
      selectedExpiryRef.current = '';
      setChain(null);
      setSearchInput(strat.underlying);
      updateScannerPreferences({
        strategyPayoff: {
          market: strat.market,
          underlying: strat.underlying,
          selectedExpiry: '',
          template: 'CUSTOM',
          customLegs: cloned,
        },
      });
    } else {
      updateScannerPreferences({
        strategyPayoff: {
          template: 'CUSTOM',
          customLegs: cloned,
        },
      });
    }
  };

  const handleDeleteSavedStrategy = (id: string) => {
    updateScannerPreferences({
      strategyPayoff: {
        savedStrategies: savedStrategies.filter((s) => s.id !== id),
      },
    });
  };

  const spotPrice = chain?.spotPrice || 0;
  const clampedDaysForward = Math.max(0, Math.min(dteDays, daysForward));
  const analysis = useMemo(
    () =>
      analyzeStrategyPayoff(
        legs,
        spotPrice,
        lotSize,
        dteDays,
        clampedDaysForward,
        market === 'NSE' ? 16 : 50,
        market === 'NSE' ? 0.065 : 0.0,
      ),
    [legs, spotPrice, lotSize, dteDays, clampedDaysForward, market],
  );

  // Build SVG geometry
  const svgGeom = useMemo(() => {
    const W = 860;
    const H = 290;
    const padL = 70;
    const padR = 24;
    const padT = 22;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const pts = analysis.points.filter(
      (p) =>
        Number.isFinite(p.spot) &&
        Number.isFinite(p.expiryPnl) &&
        Number.isFinite(p.targetPnl),
    );

    if (pts.length === 0) {
      return {
        W,
        H,
        padL,
        padR,
        padT,
        padB,
        plotW,
        plotH,
        zeroY: padT + plotH / 2,
        expiryPath: '',
        targetPath: '',
        expiryArea: '',
        yTicks: [] as { val: number; y: number }[],
        spotX: null as number | null,
        beCoords: [] as { spot: number; x: number }[],
        toX: (_s: number) => padL,
        toY: (_y: number) => padT + plotH / 2,
      };
    }

    let minY = 0;
    let maxY = 0;
    for (const p of pts) {
      if (p.expiryPnl < minY) minY = p.expiryPnl;
      if (p.expiryPnl > maxY) maxY = p.expiryPnl;
      if (p.targetPnl < minY) minY = p.targetPnl;
      if (p.targetPnl > maxY) maxY = p.targetPnl;
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY) || Math.abs(maxY - minY) < 1e-6) {
      minY = -1000;
      maxY = 1000;
    } else {
      const span = maxY - minY;
      minY -= span * 0.12;
      maxY += span * 0.12;
    }

    const minS = analysis.minSpot;
    const maxS = analysis.maxSpot;
    const toX = (s: number) => padL + ((s - minS) / Math.max(1e-6, maxS - minS)) * plotW;
    const toY = (y: number) => padT + (1 - (y - minY) / (maxY - minY)) * plotH;

    const zeroY = toY(0);
    const expiryCoords = pts.map((p) => ({ x: toX(p.spot), y: toY(p.expiryPnl) }));
    const expiryPath = expiryCoords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const targetPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(p.spot).toFixed(1)} ${toY(p.targetPnl).toFixed(1)}`)
      .join(' ');

    const firstX = expiryCoords[0].x.toFixed(1);
    const lastX = expiryCoords[expiryCoords.length - 1].x.toFixed(1);
    const expiryArea = `${expiryPath} L ${lastX} ${zeroY.toFixed(1)} L ${firstX} ${zeroY.toFixed(1)} Z`;

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const val = minY + t * (maxY - minY);
      return { val, y: toY(val) };
    });

    const spotX =
      spotPrice >= minS && spotPrice <= maxS ? toX(spotPrice) : null;
    const beCoords = analysis.breakevens
      .filter((be) => be >= minS && be <= maxS)
      .map((be) => ({ spot: be, x: toX(be) }));

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      zeroY,
      expiryPath,
      targetPath,
      expiryArea,
      yTicks,
      spotX,
      beCoords,
      toX,
      toY,
    };
  }, [analysis, spotPrice]);

  const handleSvgMouseMove = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      const pts = analysis.points;
      if (pts.length === 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (!rect.width) return;
      const svgX = ((e.clientX - rect.left) / rect.width) * svgGeom.W;
      const rel = (svgX - svgGeom.padL) / svgGeom.plotW;
      if (rel < -0.02 || rel > 1.02) {
        setHoverIdx((prev) => (prev === null ? prev : null));
        return;
      }
      const clamped = Math.max(0, Math.min(1, rel));
      const targetSpot = analysis.minSpot + clamped * (analysis.maxSpot - analysis.minSpot);
      let nextIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const d = Math.abs(pts[i].spot - targetSpot);
        if (d < bestDist) {
          bestDist = d;
          nextIdx = i;
        }
      }
      setHoverIdx((prev) => (prev === nextIdx ? prev : nextIdx));
    },
    [analysis.points, analysis.minSpot, analysis.maxSpot, svgGeom.W, svgGeom.padL, svgGeom.plotW],
  );

  const hoveredPoint = hoverIdx !== null ? analysis.points[hoverIdx] ?? null : null;
  const presets = market === 'NSE' ? NSE_PRESETS : CRYPTO_PRESETS;

  return (
    <div
      data-testid="strategy-payoff-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        background: colors.bg,
        overflow: 'hidden',
      }}
    >
      {/* Top Controls Bar */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
          padding: '12px 16px',
          borderBottom: `1px solid ${colors.border}`,
          background: colors.headerBg,
          flexShrink: 0,
        }}
      >
        {/* Row 1: Market + Underlying + Expiry + Spot Info + Refresh */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <LineChart size={16} color="#2962FF" />
            <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
              Option Strategy Payoff Builder
            </span>

            {/* NSE / Crypto Toggle */}
            <div
              style={{
                display: 'inline-flex',
                padding: 2,
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: colors.inputBg,
                gap: 2,
              }}
            >
              {(['NSE', 'CRYPTO'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  data-testid={`payoff-market-${m}`}
                  onClick={() => handleMarketSwitch(m)}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 4,
                    border: 'none',
                    background: market === m ? '#2962FF' : 'transparent',
                    color: market === m ? '#FFFFFF' : colors.subText,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {m === 'NSE' ? 'NSE' : 'Crypto'}
                </button>
              ))}
            </div>

            {/* Search Underlying */}
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '3px 8px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: colors.inputBg,
              }}
            >
              <Search size={12} color={colors.subText} />
              <input
                type="text"
                data-testid="payoff-search-input"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSelectUnderlying(searchInput);
                }}
                placeholder={market === 'NSE' ? 'NIFTY, RELIANCE...' : 'BTC, ETH...'}
                style={{
                  width: 105,
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: colors.text,
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              />
              <button
                type="button"
                data-testid="payoff-search-btn"
                onClick={() => handleSelectUnderlying(searchInput)}
                style={{
                  padding: '2px 7px',
                  borderRadius: 4,
                  border: 'none',
                  background: '#089981',
                  color: '#FFFFFF',
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Load
              </button>
            </div>

            {/* Quick Presets */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {presets.map((sym) => {
                const active = underlying === sym;
                return (
                  <button
                    key={sym}
                    type="button"
                    data-testid={`payoff-preset-${sym}`}
                    onClick={() => handleSelectUnderlying(sym)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 5,
                      border: `1px solid ${active ? '#2962FF' : colors.border}`,
                      background: active ? 'rgba(41, 98, 255, 0.16)' : colors.inputBg,
                      color: active ? '#2962FF' : colors.text,
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {sym}
                  </button>
                );
              })}
            </div>

            {/* Expiry Select */}
            <select
              aria-label="Strategy Expiry"
              data-testid="payoff-expiry-select"
              value={selectedExpiry}
              onChange={(e) => {
                const nextExp = e.target.value;
                updateScannerPreferences({ strategyPayoff: { selectedExpiry: nextExp } });
                void loadChain(market, underlying, nextExp);
              }}
              style={{
                padding: '4px 8px',
                borderRadius: 5,
                border: `1px solid ${colors.border}`,
                background: colors.inputBg,
                color: colors.text,
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              {(chain?.availableExpiries ?? []).length === 0 ? (
                <option value="">Nearest Expiry</option>
              ) : (
                chain!.availableExpiries.map((exp) => (
                  <option key={exp} value={exp}>
                    {exp}
                  </option>
                ))
              )}
            </select>
          </div>

          <button
            type="button"
            data-testid="payoff-refresh-btn"
            onClick={() => void loadChain(market, underlying, selectedExpiry || undefined)}
            disabled={isLoading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 11px',
              borderRadius: 6,
              border: 'none',
              background: '#2962FF',
              color: '#FFFFFF',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: isLoading ? 'wait' : 'pointer',
              opacity: isLoading ? 0.7 : 1,
            }}
          >
            <RefreshCw size={12} />
            <span>{isLoading ? 'Loading...' : 'Refresh'}</span>
          </button>
        </div>

        {/* Row 2: Strategy Template Pills */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: colors.subText }}>
            Seller / Strategy:
          </span>
          {TEMPLATE_OPTIONS.map((tpl) => {
            const active = template === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                data-testid={`payoff-tpl-${tpl.id}`}
                onClick={() => handleTemplateSelect(tpl.id)}
                style={{
                  padding: '4px 9px',
                  borderRadius: 5,
                  border: `1px solid ${active ? '#2962FF' : colors.border}`,
                  background: active ? '#2962FF' : colors.inputBg,
                  color: active ? '#FFFFFF' : colors.text,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {tpl.label}
              </button>
            );
          })}
          {chain && (
            <span
              data-testid="payoff-spot-meta"
              style={{ marginLeft: 'auto', fontSize: 11, color: colors.subText }}
            >
              Spot:{' '}
              <strong style={{ color: colors.text }}>
                {currency}
                {spotPrice.toLocaleString('en-US', { maximumFractionDigits: 2 })}
              </strong>{' '}
              · Lot: <strong style={{ color: colors.text }}>{lotSize}</strong> · DTE:{' '}
              <strong style={{ color: colors.text }}>{dteDays}d</strong>
            </span>
          )}
        </div>

        {/* Row 3: Save & Load Custom Strategies */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>
              Saved Custom:
            </span>
            {savedStrategies.length === 0 ? (
              <span style={{ fontSize: 10.5, color: colors.subText }}>
                Build/edit any legs below and save preset for 1-click reuse
              </span>
            ) : (
              savedStrategies.map((strat, idx) => (
                <span
                  key={strat.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 7px',
                    borderRadius: 5,
                    border: `1px solid ${colors.border}`,
                    background: colors.inputBg,
                    fontSize: 10.5,
                  }}
                >
                  <button
                    type="button"
                    data-testid={`payoff-load-saved-${idx}`}
                    onClick={() => handleLoadSavedStrategy(strat)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: colors.text,
                      fontWeight: 600,
                      fontSize: 10.5,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    {strat.name} ({strat.underlying} · {strat.legs.length}L)
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${strat.name}`}
                    data-testid={`payoff-delete-saved-${idx}`}
                    onClick={() => handleDeleteSavedStrategy(strat.id)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: colors.subText,
                      cursor: 'pointer',
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                    }}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveCustomStrategy();
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <input
              type="text"
              aria-label="Custom strategy name"
              data-testid="payoff-save-name-input"
              placeholder="Name custom strategy..."
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              style={{
                width: 155,
                padding: '4px 8px',
                borderRadius: 5,
                border: `1px solid ${colors.border}`,
                background: colors.inputBg,
                color: colors.text,
                fontSize: 11,
              }}
            />
            <button
              type="submit"
              data-testid="payoff-save-strategy-btn"
              disabled={legs.length === 0 || saveName.trim().length === 0}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 9px',
                borderRadius: 5,
                border: `1px solid ${colors.border}`,
                background:
                  legs.length === 0 || saveName.trim().length === 0
                    ? colors.inputBg
                    : '#2962FF',
                color:
                  legs.length === 0 || saveName.trim().length === 0
                    ? colors.subText
                    : '#FFFFFF',
                fontSize: 11,
                fontWeight: 600,
                cursor:
                  legs.length === 0 || saveName.trim().length === 0
                    ? 'not-allowed'
                    : 'pointer',
              }}
            >
              <Save size={11} />
              <span>Save</span>
            </button>
          </form>
        </div>
      </div>

      {/* Scrollable Body (block scroll container prevents flexbox vertical clipping) */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '14px 14px 24px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {errorMsg && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid #F23645',
                background: 'rgba(242, 54, 69, 0.1)',
                color: isDark ? '#FF8A80' : '#B91C1C',
                fontSize: 11.5,
              }}
            >
              {errorMsg}
            </div>
          )}

          {/* 5 Summary KPI Cards */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
              gap: 10,
            }}
          >
            <div
              data-testid="payoff-kpi-max-profit"
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: `1px solid ${colors.border}`,
                background: colors.cardBg,
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>
                MAX PROFIT
              </div>
              <div style={{ fontSize: 17, fontWeight: 700, color: '#089981' }}>
                {formatMoney(analysis.maxProfit, currency, false)}
              </div>
              <div style={{ fontSize: 10, color: colors.subText }}>
                Risk : Reward {analysis.riskRewardRatio}
              </div>
            </div>

            <div
              data-testid="payoff-kpi-max-loss"
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: `1px solid ${colors.border}`,
                background: colors.cardBg,
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>
                MAX LOSS
              </div>
              <div style={{ fontSize: 17, fontWeight: 700, color: '#F23645' }}>
                {formatMoney(analysis.maxLoss, currency, false)}
              </div>
              <div style={{ fontSize: 10, color: colors.subText }}>
                {analysis.maxLoss === null
                  ? 'Add protective OTM wings to cap risk'
                  : 'Defined risk strategy'}
              </div>
            </div>

            <div
              data-testid="payoff-kpi-net-credit"
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: `1px solid ${colors.border}`,
                background: colors.cardBg,
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>
                {analysis.netPremiumTotal >= 0 ? 'NET CREDIT RECEIVED' : 'NET DEBIT PAID'}
              </div>
              <div
                style={{
                  fontSize: 17,
                  fontWeight: 700,
                  color: analysis.netPremiumTotal >= 0 ? '#089981' : '#F59E0B',
                }}
              >
                {formatMoney(analysis.netPremiumTotal, currency, true)}
              </div>
              <div style={{ fontSize: 10, color: colors.subText }}>
                {legs.filter((l) => l.enabled).length} active leg(s)
              </div>
            </div>

            <div
              data-testid="payoff-kpi-pop"
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: `1px solid ${colors.border}`,
                background: colors.cardBg,
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>
                PROB OF PROFIT (POP)
              </div>
              <div style={{ fontSize: 17, fontWeight: 700, color: '#2962FF' }}>
                {Number.isFinite(analysis.popPct) ? `${analysis.popPct.toFixed(1)}%` : '--'}
              </div>
              <div style={{ fontSize: 10, color: colors.subText }}>
                BE:{' '}
                {analysis.breakevens.length > 0
                  ? analysis.breakevens.map((b) => b.toLocaleString('en-US')).join(' / ')
                  : '--'}
              </div>
            </div>

            <div
              data-testid="payoff-kpi-greeks"
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: `1px solid ${colors.border}`,
                background: colors.cardBg,
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>
                NET PORTFOLIO GREEKS
              </div>
              <div
                style={{
                  fontSize: 14.5,
                  fontWeight: 700,
                  color: analysis.netThetaPerDay >= 0 ? '#089981' : '#F23645',
                }}
              >
                Θ {formatMoney(analysis.netThetaPerDay, currency, true)} / day
              </div>
              <div style={{ fontSize: 10, color: colors.subText }}>
                Δ {Number.isFinite(analysis.netDelta) ? analysis.netDelta.toFixed(1) : '--'} · V{' '}
                {Number.isFinite(analysis.netVega) ? analysis.netVega.toFixed(1) : '--'}
              </div>
            </div>
          </div>

          {/* Interactive Payoff Graph Card */}
          <section
            data-testid="strategy-payoff-chart-card"
            style={{
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              position: 'relative',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: colors.text, fontWeight: 600 }}>
                  <span style={{ width: 12, height: 3, background: '#089981', display: 'inline-block' }} />
                  Expiry Payoff
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#38BDF8', fontWeight: 600 }}>
                  <span style={{ width: 12, height: 2, borderTop: '2px dashed #38BDF8', display: 'inline-block' }} />
                  {clampedDaysForward === 0 ? 'Today (T+0) MTM' : `Target (T+${clampedDaysForward}d)`}
                </span>
              </div>

              {/* Target Date Theta Simulator Slider */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
                <span style={{ color: colors.subText, fontWeight: 600 }}>
                  Simulate Day ({clampedDaysForward === 0 ? 'Today' : `+${clampedDaysForward}d`} / {dteDays}d):
                </span>
                <input
                  type="range"
                  aria-label="Target Day Simulation"
                  data-testid="payoff-days-slider"
                  min={0}
                  max={dteDays}
                  step={dteDays <= 2 ? 0.1 : 0.5}
                  value={clampedDaysForward}
                  onChange={(e) => setDaysForward(Number(e.target.value))}
                  style={{ width: 130, cursor: 'pointer' }}
                />
              </div>
            </div>

            <div style={{ position: 'relative', width: '100%', minHeight: 270 }}>
              {analysis.points.length === 0 ? (
                <div
                  style={{
                    height: 260,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: colors.subText,
                    fontSize: 12,
                  }}
                >
                  {isLoading
                    ? 'Loading live Option Chain & calculating Payoff...'
                    : 'Add at least 1 active leg to plot payoff diagram.'}
                </div>
              ) : (
                <svg
                  data-testid="strategy-payoff-chart"
                  viewBox={`0 0 ${svgGeom.W} ${svgGeom.H}`}
                  style={{ width: '100%', height: 280, display: 'block', userSelect: 'none' }}
                  onMouseMove={handleSvgMouseMove}
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  <defs>
                    <clipPath id="payoff-profit-clip">
                      <rect
                        x={svgGeom.padL}
                        y={svgGeom.padT}
                        width={svgGeom.plotW}
                        height={Math.max(0, svgGeom.zeroY - svgGeom.padT)}
                      />
                    </clipPath>
                    <clipPath id="payoff-loss-clip">
                      <rect
                        x={svgGeom.padL}
                        y={svgGeom.zeroY}
                        width={svgGeom.plotW}
                        height={Math.max(0, svgGeom.H - svgGeom.padB - svgGeom.zeroY)}
                      />
                    </clipPath>
                  </defs>

                  {/* Horizontal Y gridlines & labels */}
                  {svgGeom.yTicks.map((t, idx) => (
                    <g key={idx}>
                      <line
                        x1={svgGeom.padL}
                        x2={svgGeom.W - svgGeom.padR}
                        y1={t.y}
                        y2={t.y}
                        stroke={colors.grid}
                        strokeWidth={1}
                      />
                      <text
                        x={svgGeom.padL - 8}
                        y={t.y + 3.5}
                        textAnchor="end"
                        fontSize={10}
                        fill={colors.subText}
                      >
                        {formatMoney(t.val, currency, true)}
                      </text>
                    </g>
                  ))}

                  {/* Zero P&L reference line */}
                  <line
                    x1={svgGeom.padL}
                    x2={svgGeom.W - svgGeom.padR}
                    y1={svgGeom.zeroY}
                    y2={svgGeom.zeroY}
                    stroke={isDark ? 'rgba(255,255,255,0.28)' : 'rgba(15,23,42,0.35)'}
                    strokeDasharray="4 4"
                    strokeWidth={1}
                  />

                  {/* Green profit fill & Red loss fill */}
                  <path
                    d={svgGeom.expiryArea}
                    fill="rgba(8, 153, 129, 0.22)"
                    clipPath="url(#payoff-profit-clip)"
                  />
                  <path
                    d={svgGeom.expiryArea}
                    fill="rgba(242, 54, 69, 0.22)"
                    clipPath="url(#payoff-loss-clip)"
                  />

                  {/* Expiry P&L stroke */}
                  <path
                    d={svgGeom.expiryPath}
                    fill="none"
                    stroke="#089981"
                    strokeWidth={2.3}
                    clipPath="url(#payoff-profit-clip)"
                  />
                  <path
                    d={svgGeom.expiryPath}
                    fill="none"
                    stroke="#F23645"
                    strokeWidth={2.3}
                    clipPath="url(#payoff-loss-clip)"
                  />

                  {/* Target Date (T+N) Curve */}
                  <path
                    data-testid="payoff-target-curve"
                    d={svgGeom.targetPath}
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth={2}
                    strokeDasharray="5 3"
                  />

                  {/* Current Spot Vertical Marker */}
                  {svgGeom.spotX !== null && (
                    <g>
                      <line
                        x1={svgGeom.spotX}
                        x2={svgGeom.spotX}
                        y1={svgGeom.padT}
                        y2={svgGeom.H - svgGeom.padB}
                        stroke="#F59E0B"
                        strokeDasharray="3 3"
                        strokeWidth={1.3}
                      />
                      <text
                        x={svgGeom.spotX}
                        y={svgGeom.padT - 6}
                        textAnchor="middle"
                        fontSize={10}
                        fontWeight={700}
                        fill="#F59E0B"
                      >
                        Spot {spotPrice.toLocaleString('en-US')}
                      </text>
                    </g>
                  )}

                  {/* Breakeven Dots */}
                  {svgGeom.beCoords.map((be, i) => (
                    <g key={i}>
                      <circle cx={be.x} cy={svgGeom.zeroY} r={4} fill="#E1E3E6" stroke="#2962FF" strokeWidth={1.5} />
                      <text
                        x={be.x}
                        y={svgGeom.zeroY - 8}
                        textAnchor="middle"
                        fontSize={9.5}
                        fontWeight={700}
                        fill={colors.text}
                      >
                        BE {be.spot.toLocaleString('en-US')}
                      </text>
                    </g>
                  ))}

                  {/* X-axis spot labels */}
                  {[0, 0.25, 0.5, 0.75, 1].map((t, i) => {
                    const s = analysis.minSpot + t * (analysis.maxSpot - analysis.minSpot);
                    const x = svgGeom.toX(s);
                    return (
                      <text
                        key={i}
                        x={x}
                        y={svgGeom.H - 7}
                        textAnchor="middle"
                        fontSize={10}
                        fill={colors.subText}
                      >
                        {s.toLocaleString('en-US', {
                          maximumFractionDigits: analysis.maxSpot < 10 ? 4 : 0,
                        })}
                      </text>
                    );
                  })}

                  {/* Hover Crosshair */}
                  {hoveredPoint && (
                    <g>
                      <line
                        x1={svgGeom.toX(hoveredPoint.spot)}
                        x2={svgGeom.toX(hoveredPoint.spot)}
                        y1={svgGeom.padT}
                        y2={svgGeom.H - svgGeom.padB}
                        stroke={isDark ? 'rgba(255,255,255,0.35)' : 'rgba(15,23,42,0.35)'}
                        strokeWidth={1}
                      />
                      <circle
                        cx={svgGeom.toX(hoveredPoint.spot)}
                        cy={svgGeom.toY(hoveredPoint.expiryPnl)}
                        r={4.5}
                        fill={hoveredPoint.expiryPnl >= 0 ? '#089981' : '#F23645'}
                        stroke="#FFFFFF"
                        strokeWidth={1.3}
                      />
                      <circle
                        cx={svgGeom.toX(hoveredPoint.spot)}
                        cy={svgGeom.toY(hoveredPoint.targetPnl)}
                        r={4}
                        fill="#38BDF8"
                        stroke="#FFFFFF"
                        strokeWidth={1.2}
                      />
                    </g>
                  )}
                </svg>
              )}

              {/* Hover Tooltip */}
              {hoveredPoint && (
                <div
                  data-testid="payoff-hover-tooltip"
                  style={{
                    position: 'absolute',
                    top: 8,
                    right: 14,
                    padding: '8px 11px',
                    borderRadius: 7,
                    border: `1px solid ${colors.border}`,
                    background: isDark ? 'rgba(15, 19, 29, 0.94)' : 'rgba(255, 255, 255, 0.96)',
                    boxShadow: '0 6px 18px rgba(0, 0, 0, 0.24)',
                    fontSize: 11,
                    pointerEvents: 'none',
                    minWidth: 175,
                  }}
                >
                  <div style={{ fontWeight: 700, color: colors.text, marginBottom: 4 }}>
                    Spot @ {currency}
                    {hoveredPoint.spot.toLocaleString('en-US')}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <span style={{ color: colors.subText }}>Expiry P&amp;L:</span>
                    <strong
                      style={{
                        color: hoveredPoint.expiryPnl >= 0 ? '#089981' : '#F23645',
                      }}
                    >
                      {formatMoney(hoveredPoint.expiryPnl, currency, true)}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <span style={{ color: '#38BDF8' }}>
                      {clampedDaysForward === 0 ? 'Today MTM:' : `T+${clampedDaysForward}d P&L:`}
                    </span>
                    <strong
                      style={{
                        color: hoveredPoint.targetPnl >= 0 ? '#089981' : '#F23645',
                      }}
                    >
                      {formatMoney(hoveredPoint.targetPnl, currency, true)}
                    </strong>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Editable Strategy Legs Builder Table */}
          <section
            data-testid="strategy-payoff-legs-table"
            style={{
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '9px 13px',
                borderBottom: `1px solid ${colors.border}`,
                background: colors.headerBg,
              }}
            >
              <span style={{ fontSize: 12.5, fontWeight: 700, color: colors.text }}>
                Strategy Legs ({legs.length})
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  data-testid="payoff-clear-legs-btn"
                  onClick={handleClearLegs}
                  disabled={legs.length === 0}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '4px 9px',
                    borderRadius: 5,
                    border: `1px solid ${colors.border}`,
                    background: colors.inputBg,
                    color: legs.length === 0 ? colors.subText : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: legs.length === 0 ? 'not-allowed' : 'pointer',
                    opacity: legs.length === 0 ? 0.55 : 1,
                  }}
                >
                  <Trash2 size={11} />
                  <span>Clear</span>
                </button>
                <button
                  type="button"
                  data-testid="payoff-add-leg-btn"
                  onClick={handleAddLeg}
                  disabled={availableStrikes.length === 0}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '4px 9px',
                    borderRadius: 5,
                    border: 'none',
                    background: '#089981',
                    color: '#FFFFFF',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: availableStrikes.length === 0 ? 'not-allowed' : 'pointer',
                  }}
                >
                  <Plus size={12} />
                  <span>Add Leg</span>
                </button>
              </div>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr
                    style={{
                      color: colors.subText,
                      textAlign: 'left',
                      borderBottom: `1px solid ${colors.border}`,
                      fontSize: 10.5,
                    }}
                  >
                    <th style={{ padding: '7px 10px' }}>Active</th>
                    <th style={{ padding: '7px 8px' }}>B / S</th>
                    <th style={{ padding: '7px 8px' }}>Type</th>
                    <th style={{ padding: '7px 8px' }}>Strike</th>
                    <th style={{ padding: '7px 8px' }}>Lots (×{lotSize})</th>
                    <th style={{ padding: '7px 8px' }}>Entry Price</th>
                    <th style={{ padding: '7px 8px' }}>IV %</th>
                    <th style={{ padding: '7px 10px', textAlign: 'right' }}>Remove</th>
                  </tr>
                </thead>
                <tbody>
                  {legs.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        style={{ padding: 14, textAlign: 'center', color: colors.subText }}
                      >
                        No strategy legs yet. Pick a template above or click Add Leg.
                      </td>
                    </tr>
                  ) : (
                    legs.map((leg, idx) => (
                      <tr
                        key={leg.id}
                        data-testid={`payoff-leg-row-${idx}`}
                        style={{
                          borderBottom: `1px solid ${colors.border}`,
                          opacity: leg.enabled ? 1 : 0.5,
                        }}
                      >
                        <td style={{ padding: '7px 10px' }}>
                          <input
                            type="checkbox"
                            aria-label={`Enable leg ${idx + 1}`}
                            checked={leg.enabled}
                            onChange={(e) => updateLeg(leg.id, { enabled: e.target.checked })}
                          />
                        </td>
                        <td style={{ padding: '7px 8px' }}>
                          <button
                            type="button"
                            data-testid={`payoff-leg-action-${idx}`}
                            onClick={() =>
                              updateLeg(leg.id, {
                                action: leg.action === 'SELL' ? 'BUY' : 'SELL',
                              })
                            }
                            style={{
                              padding: '3px 9px',
                              borderRadius: 4,
                              border: 'none',
                              background:
                                leg.action === 'SELL'
                                  ? 'rgba(242, 54, 69, 0.18)'
                                  : 'rgba(8, 153, 129, 0.18)',
                              color: leg.action === 'SELL' ? '#F23645' : '#089981',
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            {leg.action}
                          </button>
                        </td>
                        <td style={{ padding: '7px 8px' }}>
                          <button
                            type="button"
                            data-testid={`payoff-leg-side-${idx}`}
                            onClick={() =>
                              updateLeg(
                                leg.id,
                                { side: leg.side === 'CALL' ? 'PUT' : 'CALL' },
                                true,
                              )
                            }
                            style={{
                              padding: '3px 9px',
                              borderRadius: 4,
                              border: `1px solid ${colors.border}`,
                              background: colors.inputBg,
                              color: leg.side === 'CALL' ? '#089981' : '#F23645',
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            {leg.side === 'CALL' ? 'CE' : 'PE'}
                          </button>
                        </td>
                        <td style={{ padding: '7px 8px' }}>
                          <select
                            aria-label={`Leg ${idx + 1} strike`}
                            data-testid={`payoff-leg-strike-${idx}`}
                            value={leg.strike}
                            onChange={(e) =>
                              updateLeg(leg.id, { strike: Number(e.target.value) }, true)
                            }
                            style={{
                              padding: '4px 7px',
                              borderRadius: 5,
                              border: `1px solid ${colors.border}`,
                              background: colors.inputBg,
                              color: colors.text,
                              fontSize: 11.5,
                              fontWeight: 600,
                            }}
                          >
                            {!availableStrikes.some((r) => r.strike === leg.strike) && (
                              <option key={leg.strike} value={leg.strike}>
                                {leg.strike}
                              </option>
                            )}
                            {availableStrikes.map((row) => (
                              <option key={row.strike} value={row.strike}>
                                {row.strike}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td style={{ padding: '7px 8px' }}>
                          <input
                            type="number"
                            min={1}
                            max={10000}
                            aria-label={`Leg ${idx + 1} lots`}
                            data-testid={`payoff-leg-lots-${idx}`}
                            value={leg.lots}
                            onChange={(e) =>
                              updateLeg(leg.id, {
                                lots: Math.max(1, Math.min(10_000, Math.round(Number(e.target.value) || 1))),
                              })
                            }
                            style={{
                              width: 58,
                              padding: '3px 6px',
                              borderRadius: 5,
                              border: `1px solid ${colors.border}`,
                              background: colors.inputBg,
                              color: colors.text,
                              fontSize: 11.5,
                              fontWeight: 600,
                            }}
                          />
                        </td>
                        <td style={{ padding: '7px 8px', fontVariantNumeric: 'tabular-nums' }}>
                          {(() => {
                            const liveQ = lookupContractQuote(leg.strike, leg.side);
                            const liveLtp =
                              liveQ && liveQ.ltp > 0
                                ? liveQ.ltp
                                : liveQ && liveQ.ask > 0
                                  ? liveQ.ask
                                  : null;
                            const isEdited =
                              liveLtp !== null && Math.abs(liveLtp - leg.premium) > 0.01;
                            return (
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                <input
                                  type="number"
                                  min={0}
                                  max={1000000000}
                                  step="0.05"
                                  aria-label={`Leg ${idx + 1} entry price`}
                                  data-testid={`payoff-leg-premium-${idx}`}
                                  value={leg.premium}
                                  onChange={(e) => {
                                    const val = Number(e.target.value);
                                    if (Number.isFinite(val) && val >= 0) {
                                      updateLeg(leg.id, { premium: Math.min(1e9, val) });
                                    }
                                  }}
                                  style={{
                                    width: 74,
                                    padding: '3px 6px',
                                    borderRadius: 5,
                                    border: `1px solid ${isEdited ? '#2962FF' : colors.border}`,
                                    background: colors.inputBg,
                                    color: colors.text,
                                    fontSize: 11.5,
                                    fontWeight: 600,
                                  }}
                                />
                                {liveLtp !== null && (
                                  <button
                                    type="button"
                                    title="Sync entry price to live option LTP"
                                    data-testid={`payoff-leg-sync-ltp-${idx}`}
                                    onClick={() =>
                                      updateLeg(leg.id, { premium: Number(liveLtp.toFixed(2)) })
                                    }
                                    style={{
                                      border: 'none',
                                      background: 'transparent',
                                      color: isEdited ? '#38BDF8' : colors.subText,
                                      fontSize: 10,
                                      fontWeight: isEdited ? 700 : 500,
                                      cursor: 'pointer',
                                      padding: 0,
                                      textDecoration: isEdited ? 'underline' : 'none',
                                    }}
                                  >
                                    LTP {currency}
                                    {liveLtp.toFixed(1)}
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td style={{ padding: '7px 8px', color: colors.subText }}>
                          {Number.isFinite(leg.iv) ? `${leg.iv.toFixed(1)}%` : '--'}
                        </td>
                        <td style={{ padding: '7px 10px', textAlign: 'right' }}>
                          <button
                            type="button"
                            aria-label={`Remove leg ${idx + 1}`}
                            data-testid={`payoff-leg-delete-${idx}`}
                            onClick={() => deleteLeg(leg.id)}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: colors.subText,
                              cursor: 'pointer',
                              padding: 3,
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
