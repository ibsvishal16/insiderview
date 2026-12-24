import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Code2,
  Download,
  Eraser,
  Eye,
  EyeOff,
  HelpCircle,
  Play,
  Plus,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { historicalDataManager } from '../../services/historical-data-manager';
import { toV2CanonicalInstrumentId, toV2Timeframe, v2Bridge } from '../../services/v2-bridge';
import { useAppStore } from '../../store/useAppStore';
import type {
  CanonicalCandle,
  PythonScriptDefinition,
  PythonScriptRunResponse,
} from '../../types/market';

const BLANK_INDICATOR_STUB = `# Custom Indicator
plot(close, name="Close", color="#2962FF", width=2, overlay=True)
`;

const BLANK_STRATEGY_STUB = `# Custom Strategy
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
plot(fast, name="EMA 9", color="#22D3EE", width=2, overlay=True)
plot(slow, name="EMA 21", color="#F59E0B", width=2, overlay=True)
backtest(
    long_entry=ta.crossover(fast, slow),
    long_exit=ta.crossunder(fast, slow),
    short_entry=ta.crossunder(fast, slow),
    short_exit=ta.crossover(fast, slow),
)
`;

type ResultTab = 'summary' | 'trades' | 'logs';
type BacktestRangePreset =
  | 'chart'
  | '7d'
  | '30d'
  | '3m'
  | '6m'
  | '1y'
  | '2y'
  | 'custom_len'
  | 'custom_dates';

function formatShortDateUtc(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return '';
  return new Date(sec * 1000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export const PythonStudioModal: React.FC<{
  embedded?: boolean;
  dockSide?: 'right' | 'modal';
}> = ({ embedded = false, dockSide = 'modal' }) => {
  const isOpen = useAppStore((s) => s.isPythonStudioOpen);
  const initialMode = useAppStore((s) => s.pythonStudioInitialMode);
  const setIsOpen = useAppStore((s) => s.setPythonStudioOpen);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);
  const customScriptPanelWidth = useAppStore((s) => s.customScriptPanelWidth);
  const setCustomScriptPanelWidth = useAppStore((s) => s.setCustomScriptPanelWidth);
  const upsertCustomScript = useAppStore((s) => s.upsertCustomScript);

  const isRightDocked = dockSide === 'right';
  const isVisible = embedded || isOpen;

  const handleClose = useCallback(() => {
    if (embedded) {
      setPaperBottomPanelOpen(false);
    } else {
      setIsOpen(false);
    }
  }, [embedded, setIsOpen, setPaperBottomPanelOpen]);

  const pythonStudioDraft = useAppStore((s) => s.pythonStudioDraft);
  const setAiAssistantOpen = useAppStore((s) => s.setAiAssistantOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const candleCount = useAppStore((s) => (Array.isArray(s.candles) ? s.candles.length : 0));
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const activePythonOverlays = useAppStore((s) => s.activePythonOverlays);
  const setActivePythonOverlay = useAppStore((s) => s.setActivePythonOverlay);
  const removeActivePythonOverlay = useAppStore((s) => s.removeActivePythonOverlay);
  const clearActivePythonOverlays = useAppStore((s) => s.clearActivePythonOverlays);

  const isLight = appTheme === 'light';
  const safeOverlays = Array.isArray(activePythonOverlays) ? activePythonOverlays : [];
  const runSeqRef = useRef(0);
  const runAbortRef = useRef<AbortController | null>(null);
  const [visibleTradesLimit, setVisibleTradesLimit] = useState(200);

  useEffect(() => {
    return () => {
      runSeqRef.current += 1;
      runAbortRef.current?.abort();
      runAbortRef.current = null;
    };
  }, []);

  // Cancel in-flight runs and clear stale backtest results when switching instrument or timeframe
  const prevRunContextRef = useRef<string>(`${selectedInstrumentId}::${activeTimeframe}`);
  useEffect(() => {
    const ctxKey = `${selectedInstrumentId}::${activeTimeframe}`;
    if (prevRunContextRef.current === ctxKey) return;
    prevRunContextRef.current = ctxKey;
    runSeqRef.current += 1;
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setIsRunning(false);
    setRunResult(null);
  }, [selectedInstrumentId, activeTimeframe]);

  const getFreshChartCandles = useCallback((): CanonicalCandle[] => {
    const st = useAppStore.getState();
    const targetId = st.selectedInstrumentId || st.selectedSymbol;
    const hdmWin = targetId
      ? historicalDataManager.peekSeriesWindow(targetId, st.activeTimeframe)
      : null;
    const base =
      hdmWin && hdmWin.candles.length > 0
        ? hdmWin.candles
        : Array.isArray(st.candles)
          ? st.candles
          : [];
    const live = st.latestLiveCandle;
    if (
      live &&
      base.length > 0 &&
      live.timeframe === st.activeTimeframe &&
      (!live.instrumentId ||
        live.instrumentId === st.selectedInstrumentId ||
        live.symbol === st.selectedSymbol)
    ) {
      const last = base[base.length - 1];
      if (last.openTimeMs === live.openTimeMs) {
        return [...base.slice(0, -1), live];
      }
      if (live.openTimeMs > last.openTimeMs) {
        return [...base, live];
      }
    }
    return base;
  }, []);

  const [selectedId, setSelectedId] = useState<string>(() => `draft_${Date.now()}`);
  const [scriptName, setScriptName] = useState<string>('Untitled script');
  const [mode, setMode] = useState<'indicator' | 'backtest'>(initialMode);
  const [code, setCode] = useState<string>(
    initialMode === 'backtest' ? BLANK_STRATEGY_STUB : BLANK_INDICATOR_STUB,
  );
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  const [initialCapital, setInitialCapital] = useState<string>('100000');
  const [feeBps, setFeeBps] = useState<string>('4');
  const [slippageBps, setSlippageBps] = useState<string>('2');
  const [rangePreset, setRangePreset] = useState<BacktestRangePreset>('chart');
  const [customLenValue, setCustomLenValue] = useState<string>('90');
  const [customLenUnit, setCustomLenUnit] = useState<'days' | 'months' | 'years'>('days');
  const [customStartDate, setCustomStartDate] = useState<string>(() => {
    const d = new Date(Date.now() - 30 * 86_400_000);
    return d.toISOString().slice(0, 10);
  });
  const [customEndDate, setCustomEndDate] = useState<string>(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [showDocs, setShowDocs] = useState<boolean>(false);
  const [resultTab, setResultTab] = useState<ResultTab>('summary');
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<PythonScriptRunResponse | null>(null);
  const [isResizing, setIsResizing] = useState<boolean>(false);

  const gutterRef = useRef<HTMLDivElement | null>(null);
  const resizeDragRef = useRef<{ startX: number; startW: number } | null>(null);

  // Sync any existing SQLite saved scripts into useAppStore.customScripts on open (never loads builtin templates!)
  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    void backendClient
      .fetchPythonScripts()
      .then((res) => {
        if (cancelled || !Array.isArray(res?.scripts) || res.scripts.length === 0) return;
        const existing = useAppStore.getState().customScripts;
        const existingIds = new Set(existing.map((s) => s.id));
        for (const sc of res.scripts) {
          if (!sc.builtin && !existingIds.has(sc.id)) {
            upsertCustomScript(sc);
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isVisible, upsertCustomScript]);

  useEffect(() => {
    if (!isVisible) return;
    setMode(initialMode);
    setCode((prev) => {
      if (prev === BLANK_INDICATOR_STUB && initialMode === 'backtest') {
        return BLANK_STRATEGY_STUB;
      }
      if (prev === BLANK_STRATEGY_STUB && initialMode === 'indicator') {
        return BLANK_INDICATOR_STUB;
      }
      return prev;
    });
  }, [isVisible, initialMode]);

  const appliedDraftNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isVisible || !pythonStudioDraft) return;
    if (appliedDraftNonceRef.current === pythonStudioDraft.nonce) return;
    appliedDraftNonceRef.current = pythonStudioDraft.nonce;
    setMode(pythonStudioDraft.mode);
    setSelectedId(pythonStudioDraft.id || `draft_${pythonStudioDraft.nonce}`);
    setScriptName(
      pythonStudioDraft.name ||
        (pythonStudioDraft.mode === 'backtest' ? 'My Custom Strategy' : 'My Custom Indicator'),
    );
    setCode(pythonStudioDraft.code);
    setRunResult(null);
    setStatusMsg('Loaded script into Custom Script editor. Click Add to chart to compile.');
  }, [isVisible, pythonStudioDraft]);

  useEffect(() => {
    if (embedded || isRightDocked || !isOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [embedded, isRightDocked, isOpen, setIsOpen]);

  // Right-side split resize drag handler (matching screenshot divider pill)
  useEffect(() => {
    if (!isResizing) return;
    const onMove = (e: MouseEvent) => {
      const drag = resizeDragRef.current;
      if (!drag) return;
      const delta = drag.startX - e.clientX;
      setCustomScriptPanelWidth(drag.startW + delta);
    };
    const onUp = () => {
      resizeDragRef.current = null;
      setIsResizing(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isResizing, setCustomScriptPanelWidth]);

  const handleNewScript = (nextMode: 'indicator' | 'backtest') => {
    setSelectedId(`draft_${Date.now()}`);
    setScriptName('Untitled script');
    setMode(nextMode);
    setCode(nextMode === 'backtest' ? BLANK_STRATEGY_STUB : BLANK_INDICATOR_STUB);
    setRunResult(null);
    setStatusMsg(null);
  };

  const persistCompiledOrSavedScript = useCallback(
    async (callBackendSave: boolean): Promise<PythonScriptDefinition> => {
      const cleanName = scriptName.trim() || 'Untitled script';
      let savedLocal = upsertCustomScript({
        id: selectedId,
        name: cleanName,
        mode,
        overlay: true,
        code,
      });

      if (callBackendSave) {
        try {
          const payloadId =
            savedLocal.id.startsWith('draft_') || savedLocal.id.startsWith('tpl_')
              ? undefined
              : savedLocal.id;
          const res = await backendClient.savePythonScript({
            id: payloadId,
            name: cleanName,
            mode,
            overlay: true,
            code,
          });
          if (res?.ok && res.script) {
            savedLocal = upsertCustomScript({
              ...res.script,
              name: res.script.name || cleanName,
              mode: res.script.mode || mode,
              code: res.script.code || code,
            });
          }
        } catch {
          // Local store persistence already succeeded
        }
      }

      setSelectedId(savedLocal.id);
      return savedLocal;
    },
    [code, mode, scriptName, selectedId, upsertCustomScript],
  );

  const handleSaveScript = async () => {
    if (!code.trim()) return;
    setIsSaving(true);
    setStatusMsg(null);
    try {
      const saved = await persistCompiledOrSavedScript(true);
      const sectionLabel = saved.mode === 'backtest' ? 'My Strategy' : 'My Indicator';
      setStatusMsg(`Saved "${saved.name}" to ${sectionLabel}.`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleRun = async (plotOnChart = true) => {
    const seq = ++runSeqRef.current;
    runAbortRef.current?.abort();
    const ac = new AbortController();
    runAbortRef.current = ac;

    const runInstId = selectedInstrumentId;
    const runSymbol = selectedSymbol;
    const runTf = activeTimeframe;
    const freshCandles = getFreshChartCandles();

    setIsRunning(true);
    setStatusMsg(null);
    setVisibleTradesLimit(200);
    try {
      const cap = Math.max(100, Number(initialCapital) || 100_000);
      const fee = Math.max(0, Number(feeBps) || 0);
      const slip = Math.max(0, Number(slippageBps) || 0);

      let lookbackDays: number | undefined;
      let startTimeMs: number | undefined;
      let endTimeMs: number | undefined;

      if (rangePreset === '7d') lookbackDays = 7;
      else if (rangePreset === '30d') lookbackDays = 30;
      else if (rangePreset === '3m') lookbackDays = 90;
      else if (rangePreset === '6m') lookbackDays = 180;
      else if (rangePreset === '1y') lookbackDays = 365;
      else if (rangePreset === '2y') lookbackDays = 730;
      else if (rangePreset === 'custom_len') {
        const val = Math.max(1, Number(customLenValue) || 1);
        const mult = customLenUnit === 'years' ? 365 : customLenUnit === 'months' ? 30 : 1;
        lookbackDays = Math.min(3650, val * mult);
      } else if (rangePreset === 'custom_dates') {
        const sMs = Date.parse(`${customStartDate}T00:00:00Z`);
        const eMs = Date.parse(`${customEndDate}T23:59:59Z`);
        if (Number.isFinite(sMs) && Number.isFinite(eMs)) {
          startTimeMs = Math.min(sMs, eMs);
          endTimeMs = Math.max(sMs, eMs);
        }
      }

      const useChartCandles = rangePreset === 'chart';
      const isV2SupportedTf = ['1m', '5m', '15m', '30m', '1h'].includes(String(runTf).toLowerCase());
      if (v2Bridge.isActive() && v2Bridge.client && mode === 'backtest' && isV2SupportedTf) {
        const instId = toV2CanonicalInstrumentId(runInstId || runSymbol);
        const tf = toV2Timeframe(runTf);
        const effectiveEndMs = endTimeMs ?? (lookbackDays !== undefined ? Date.now() : undefined);
        const effectiveStartMs =
          startTimeMs ??
          (lookbackDays !== undefined && effectiveEndMs !== undefined
            ? effectiveEndMs - lookbackDays * 86_400_000
            : undefined);
        const tfBarMsMap: Record<string, number> = {
          '1m': 60_000,
          '5m': 300_000,
          '15m': 900_000,
          '30m': 1_800_000,
          '1h': 3_600_000,
        };
        const barMs = tfBarMsMap[String(runTf).toLowerCase()] ?? 3_600_000;
        const dynamicRangeLimit =
          effectiveStartMs !== undefined && effectiveEndMs !== undefined && effectiveEndMs > effectiveStartMs
            ? Math.max(50, Math.min(20_000, Math.ceil((effectiveEndMs - effectiveStartMs) / barMs) + 20))
            : 2000;
        const v2Res = await v2Bridge.client.backtestClient.runBacktest(
          {
            instrument_id: instId,
            timeframe: tf,
            code,
            initial_capital: cap,
            fee_bps: fee,
            slippage_bps: slip,
            limit: useChartCandles ? Math.max(50, freshCandles.length) : dynamicRangeLimit,
            ...(effectiveStartMs !== undefined ? { start_time: new Date(effectiveStartMs).toISOString() } : {}),
            ...(effectiveEndMs !== undefined ? { end_time: new Date(effectiveEndMs).toISOString() } : {}),
          },
          ac.signal,
        );
        if (seq !== runSeqRef.current || ac.signal.aborted) return;
        const stNow = useAppStore.getState();
        if (stNow.selectedInstrumentId !== runInstId || stNow.activeTimeframe !== runTf) return;

        let peakEq = Math.max(1e-6, v2Res.metrics.initial_capital);
        let maxDdAbs = 0;
        const mappedEquityCurve = v2Res.equity_curve.map((pt) => {
          if (pt.equity > peakEq) peakEq = pt.equity;
          const ddAbs = Math.max(0, peakEq - pt.equity);
          if (ddAbs > maxDdAbs) maxDdAbs = ddAbs;
          const dd = peakEq > 0 ? (ddAbs / peakEq) * 100 : 0;
          return {
            timeSec: Math.floor(pt.timestamp_ms / 1000),
            equity: Number(pt.equity.toFixed(2)),
            drawdownPct: Number(dd.toFixed(2)),
          };
        });
        const mappedMarkers = v2Res.trade_markers.map((m) => ({
          timeSec: Math.floor(m.timestamp_ms / 1000),
          side: m.side,
          label: `${m.side} (${m.reason})`,
          color: m.side === 'BUY' ? '#089981' : '#F23645',
          price: m.price,
        }));
        let grossProfit = 0;
        let grossLoss = 0;
        let winCount = 0;
        let lossCount = 0;
        for (const tr of v2Res.trades) {
          if (tr.pnl > 0) {
            grossProfit += tr.pnl;
            winCount += 1;
          } else if (tr.pnl < 0) {
            grossLoss += Math.abs(tr.pnl);
            lossCount += 1;
          }
        }
        const hasTradesArr = v2Res.trades.length > 0;
        const resolvedWins = hasTradesArr
          ? winCount
          : Math.round((v2Res.metrics.win_rate_pct / 100) * v2Res.metrics.total_trades);
        const resolvedLosses = hasTradesArr
          ? lossCount
          : Math.max(0, v2Res.metrics.total_trades - resolvedWins);
        const resolvedPf =
          v2Res.metrics.profit_factor !== null && Number.isFinite(v2Res.metrics.profit_factor)
            ? Number(v2Res.metrics.profit_factor.toFixed(2))
            : grossProfit > 0 && grossLoss === 0
              ? 99.9
              : 0;
        const resolvedMaxDd =
          mappedEquityCurve.length > 0
            ? Number(maxDdAbs.toFixed(2))
            : Number(((v2Res.metrics.initial_capital * v2Res.metrics.max_drawdown_pct) / 100).toFixed(2));
        const mappedRes: PythonScriptRunResponse = {
          ok: true,
          symbol: runSymbol,
          timeframe: tf,
          candleCount: v2Res.candles_count,
          elapsedMs: v2Res.metrics.execution_time_ms,
          plots: [],
          markers: mappedMarkers,
          logs: [`Sandbox backtest completed (${v2Res.candles_count} bars)`],
          backtest: {
            metrics: {
              initialCapital: Number(v2Res.metrics.initial_capital.toFixed(2)),
              finalEquity: Number(v2Res.metrics.final_equity.toFixed(2)),
              netProfit: Number(v2Res.metrics.net_pnl.toFixed(2)),
              netProfitPct:
                v2Res.metrics.initial_capital > 0
                  ? Number(((v2Res.metrics.net_pnl / v2Res.metrics.initial_capital) * 100).toFixed(2))
                  : 0,
              totalTrades: v2Res.metrics.total_trades,
              winningTrades: resolvedWins,
              losingTrades: resolvedLosses,
              winRatePct: Number(v2Res.metrics.win_rate_pct.toFixed(2)),
              profitFactor: resolvedPf,
              expectancy:
                v2Res.metrics.total_trades > 0
                  ? Number((v2Res.metrics.net_pnl / v2Res.metrics.total_trades).toFixed(2))
                  : 0,
              grossProfit: Number(grossProfit.toFixed(2)),
              grossLoss: Number(grossLoss.toFixed(2)),
              maxDrawdown: resolvedMaxDd,
              maxDrawdownPct: Number(v2Res.metrics.max_drawdown_pct.toFixed(2)),
              sharpeRatio: Number(v2Res.metrics.sharpe_ratio.toFixed(2)),
              avgWin: resolvedWins > 0 ? Number((grossProfit / resolvedWins).toFixed(2)) : 0,
              avgLoss: resolvedLosses > 0 ? Number((-grossLoss / resolvedLosses).toFixed(2)) : 0,
              avgHoldBars: 0,
            },
            equityCurve: mappedEquityCurve,
            trades: v2Res.trades.map((tr, idx) => ({
              id: idx + 1,
              side: tr.side === 'BUY' ? 'LONG' : 'SHORT',
              entryTimeSec: Math.floor(tr.entry_ts_ms / 1000),
              exitTimeSec: Math.floor(tr.exit_ts_ms / 1000),
              entryPrice: tr.entry_price,
              exitPrice: tr.exit_price,
              qty: tr.lot_size,
              pnl: Number(tr.pnl.toFixed(2)),
              pnlPct:
                tr.entry_price > 0
                  ? Number(
                      (
                        ((tr.exit_price - tr.entry_price) / tr.entry_price) *
                        100 *
                        (tr.side === 'BUY' ? 1 : -1)
                      ).toFixed(2),
                    )
                  : 0,
              exitReason: tr.reason,
              barsHeld: 1,
            })),
            markers: mappedMarkers,
          },
        };
        setRunResult(mappedRes);
        const saved = await persistCompiledOrSavedScript(false);
        if (seq !== runSeqRef.current || ac.signal.aborted) return;
        const stPostSave = useAppStore.getState();
        if (
          plotOnChart &&
          stPostSave.selectedInstrumentId === runInstId &&
          stPostSave.activeTimeframe === runTf
        ) {
          setActivePythonOverlay(saved.id, saved.name, [], mappedRes.markers);
        }
        setStatusMsg(`Compiled & added to My Strategy`);
        setResultTab('summary');
        return;
      }

      const res = await backendClient.runPythonScript({
        code,
        candles: useChartCandles
          ? freshCandles.map((c) => ({
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              ...(typeof c.buyVolume === 'number' ? { buyVolume: c.buyVolume } : {}),
              ...(typeof c.sellVolume === 'number' ? { sellVolume: c.sellVolume } : {}),
            }))
          : [],
        symbol: runSymbol,
        timeframe: runTf,
        instrumentId: runInstId,
        mode,
        initialCapital: cap,
        feeBps: fee,
        slippageBps: slip,
        signal: ac.signal,
        ...(lookbackDays !== undefined ? { lookbackDays } : {}),
        ...(startTimeMs !== undefined ? { startTimeMs } : {}),
        ...(endTimeMs !== undefined ? { endTimeMs } : {}),
      });
      if (seq !== runSeqRef.current || ac.signal.aborted) return;
      const stAfter = useAppStore.getState();
      if (stAfter.selectedInstrumentId !== runInstId || stAfter.activeTimeframe !== runTf) return;

      const normalizedRes: PythonScriptRunResponse = {
        ...res,
        ok: Boolean(res?.ok),
        symbol: res?.symbol || runSymbol,
        timeframe: res?.timeframe || runTf,
        candleCount: typeof res?.candleCount === 'number' ? res.candleCount : freshCandles.length,
        plots: Array.isArray(res?.plots) ? res.plots : [],
        markers: Array.isArray(res?.markers) ? res.markers : [],
        logs: Array.isArray(res?.logs) ? res.logs : [],
        backtest: res?.backtest ?? null,
      };
      setRunResult(normalizedRes);
      if (normalizedRes.ok) {
        const saved = await persistCompiledOrSavedScript(false);
        if (seq !== runSeqRef.current || ac.signal.aborted) return;
        const targetSection = saved.mode === 'backtest' ? 'My Strategy' : 'My Indicator';
        setStatusMsg(`Compiled & added to ${targetSection}`);
        const stPostLocalSave = useAppStore.getState();
        if (
          plotOnChart &&
          stPostLocalSave.selectedInstrumentId === runInstId &&
          stPostLocalSave.activeTimeframe === runTf
        ) {
          setActivePythonOverlay(saved.id, saved.name, normalizedRes.plots, normalizedRes.markers);
        }
        setResultTab(normalizedRes.backtest ? 'summary' : 'logs');
      } else {
        // Clear any stale previous plot for this script so broken code never shows outdated lines
        if (plotOnChart && selectedId) {
          removeActivePythonOverlay(selectedId);
        }
        setResultTab('logs');
      }
    } catch (err) {
      if (seq !== runSeqRef.current || ac.signal.aborted) return;
      const message = err instanceof Error ? err.message : String(err || 'Script execution failed');
      setRunResult({
        ok: false,
        error: message,
        symbol: runSymbol,
        timeframe: runTf,
        candleCount: freshCandles.length,
        plots: [],
        markers: [],
        logs: [`Error: ${message}`],
        backtest: null,
      });
      if (plotOnChart && selectedId) {
        removeActivePythonOverlay(selectedId);
      }
      setResultTab('logs');
    } finally {
      if (seq === runSeqRef.current) {
        setIsRunning(false);
      }
    }
  };

  const isPlottedOnChart = safeOverlays.some((o) => o.scriptId === selectedId);
  const lineCount = useMemo(() => Math.max(12, code.split('\n').length), [code]);
  const gutterLineNumbers = useMemo(
    () => Array.from({ length: lineCount }, (_, idx) => idx + 1),
    [lineCount],
  );

  const updateCursorFromElement = (el: HTMLTextAreaElement) => {
    const pos = el.selectionStart || 0;
    const before = el.value.slice(0, pos);
    const lines = before.split('\n');
    setCursorPos({ line: lines.length, col: lines[lines.length - 1].length + 1 });
  };

  const equitySvgData = useMemo(() => {
    const rawCurve = (runResult?.backtest?.equityCurve ?? []).filter(
      (pt) => pt && Number.isFinite(pt.equity) && Number.isFinite(pt.drawdownPct),
    );
    if (rawCurve.length < 2) return null;
    // Downsample large curves (up to 35k bars) to <= 600 SVG vertices preserving min/max extrema
    // and exact original index positions so X-axis proportions remain accurate.
    const totalLen = rawCurve.length;
    let sampled: Array<{ idx: number; pt: (typeof rawCurve)[number] }>;
    if (totalLen > 600) {
      const buckets = 300;
      const bucketSize = totalLen / buckets;
      sampled = [{ idx: 0, pt: rawCurve[0] }];
      for (let b = 0; b < buckets; b += 1) {
        const s = Math.max(1, Math.floor(b * bucketSize));
        const e = Math.min(totalLen - 1, Math.floor((b + 1) * bucketSize));
        if (s >= e) continue;
        let minIdx = s;
        let maxIdx = s;
        for (let i = s + 1; i < e; i += 1) {
          if (rawCurve[i].equity < rawCurve[minIdx].equity) minIdx = i;
          if (rawCurve[i].equity > rawCurve[maxIdx].equity) maxIdx = i;
        }
        if (minIdx <= maxIdx) {
          sampled.push({ idx: minIdx, pt: rawCurve[minIdx] });
          if (maxIdx !== minIdx) sampled.push({ idx: maxIdx, pt: rawCurve[maxIdx] });
        } else {
          sampled.push({ idx: maxIdx, pt: rawCurve[maxIdx] }, { idx: minIdx, pt: rawCurve[minIdx] });
        }
      }
      sampled.push({ idx: totalLen - 1, pt: rawCurve[totalLen - 1] });
    } else {
      sampled = rawCurve.map((pt, idx) => ({ idx, pt }));
    }
    const width = 540;
    const height = 128;
    let minEq = Infinity;
    let maxEq = -Infinity;
    for (const { pt } of sampled) {
      if (pt.equity < minEq) minEq = pt.equity;
      if (pt.equity > maxEq) maxEq = pt.equity;
    }
    if (!Number.isFinite(minEq) || !Number.isFinite(maxEq)) return null;
    const span = Math.max(1e-6, maxEq - minEq);
    const maxIdxDenom = Math.max(1, totalLen - 1);
    const coords = sampled.map(({ idx, pt }) => {
      const x = (idx / maxIdxDenom) * (width - 16) + 8;
      const y = height - 12 - ((pt.equity - minEq) / span) * (height - 24);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const rawInitCap = runResult?.backtest?.metrics.initialCapital;
    const initCap = Number.isFinite(rawInitCap) ? rawInitCap! : sampled[0].pt.equity;
    const baseY =
      height - 12 - ((Math.max(minEq, Math.min(maxEq, initCap)) - minEq) / span) * (height - 24);
    const isProfit = (runResult?.backtest?.metrics.netProfit ?? 0) >= 0;
    const ddHeight = 76;
    let maxDdPct = 1;
    for (const { pt } of sampled) {
      const ddVal = Math.max(0, pt.drawdownPct);
      if (ddVal > maxDdPct) maxDdPct = ddVal;
    }
    const ddCoords = sampled.map(({ idx, pt }) => {
      const x = (idx / maxIdxDenom) * (width - 16) + 8;
      const y = 8 + (Math.max(0, pt.drawdownPct) / maxDdPct) * (ddHeight - 16);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const ddAreaPath = `M 8,8 L ${ddCoords.join(' L ')} L ${(width - 8).toFixed(1)},8 Z`;
    return {
      width,
      height,
      points: coords.join(' '),
      baseY,
      isProfit,
      ddHeight,
      ddPoints: ddCoords.join(' '),
      ddAreaPath,
      maxDdPct,
    };
  }, [runResult]);

  const handleExportBacktestCsv = useCallback(() => {
    const trades = runResult?.backtest?.trades ?? [];
    if (trades.length === 0) return;
    const escapeCsv = (val: unknown): string => {
      const s = String(val ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const safeIso = (sec: number): string => {
      if (!Number.isFinite(sec)) return '';
      const d = new Date(sec * 1000);
      return Number.isNaN(d.getTime()) ? '' : d.toISOString();
    };
    const headers = [
      'ID',
      'Side',
      'EntryTime',
      'ExitTime',
      'EntryPrice',
      'ExitPrice',
      'Qty',
      'PnL',
      'PnLPct',
      'Reason',
      'BarsHeld',
    ];
    const rows = trades.map((t) =>
      [
        t.id,
        t.side,
        safeIso(t.entryTimeSec),
        safeIso(t.exitTimeSec),
        t.entryPrice,
        t.exitPrice,
        t.qty,
        t.pnl,
        t.pnlPct,
        t.exitReason,
        t.barsHeld,
      ]
        .map(escapeCsv)
        .join(','),
    );
    const blob = new Blob([[headers.join(','), ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `insiderview-backtest-${(selectedSymbol || 'strategy').toLowerCase()}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }, [runResult, selectedSymbol]);

  if (!isVisible) return null;

  const palette = {
    overlay: isLight ? 'rgba(15, 23, 42, 0.45)' : 'rgba(2, 6, 23, 0.76)',
    bg: isLight ? '#FFFFFF' : '#111520',
    panel: isLight ? '#F8FAFC' : '#0D111A',
    card: isLight ? '#F1F5F9' : '#161B28',
    editorBg: isLight ? '#FFFFFF' : '#0B0E16',
    gutterBg: isLight ? '#F8FAFC' : '#0E121C',
    border: isLight ? '#E2E8F0' : 'rgba(148, 163, 184, 0.16)',
    text: isLight ? '#0F172A' : '#E2E8F0',
    subText: isLight ? '#64748B' : '#94A3B8',
    accent: '#2962FF',
  };

  const bt = runResult?.backtest;
  const safePlots = Array.isArray(runResult?.plots) ? runResult.plots : [];
  const safeMarkers = Array.isArray(runResult?.markers) ? runResult.markers : [];
  const safeLogs = Array.isArray(runResult?.logs) ? runResult.logs : [];
  const safeBtTrades = Array.isArray(bt?.trades) ? bt.trades : [];

  const studioBody = (
    <div
      data-testid="python-studio-modal"
      data-dock-side={isRightDocked ? 'right' : embedded ? 'embedded' : 'modal'}
      style={
        isRightDocked
          ? {
              position: 'relative',
              width: customScriptPanelWidth,
              minWidth: 340,
              maxWidth: '62vw',
              height: '100%',
              flexShrink: 0,
              background: palette.bg,
              borderLeft: `1px solid ${palette.border}`,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              color: palette.text,
              zIndex: 18,
            }
          : embedded
            ? {
                width: '100%',
                height: '100%',
                flex: 1,
                minHeight: 0,
                background: palette.bg,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                color: palette.text,
              }
            : {
                width: 'min(920px, 95vw)',
                height: 'min(760px, 92vh)',
                background: palette.bg,
                border: `1px solid ${palette.border}`,
                borderRadius: 12,
                boxShadow: '0 24px 64px rgba(0, 0, 0, 0.6)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                color: palette.text,
              }
      }
    >
      {/* Left vertical resize handle with pill indicator (matching reference right split layout) */}
      {isRightDocked && (
        <div
          data-testid="custom-script-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Custom Script panel"
          onMouseDown={(e) => {
            e.preventDefault();
            resizeDragRef.current = { startX: e.clientX, startW: customScriptPanelWidth };
            setIsResizing(true);
          }}
          style={{
            position: 'absolute',
            left: -4,
            top: 0,
            bottom: 0,
            width: 8,
            cursor: 'col-resize',
            zIndex: 30,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              width: 3,
              height: 44,
              borderRadius: 999,
              backgroundColor: isResizing ? palette.accent : isLight ? '#94A3B8' : '#475569',
              opacity: isResizing ? 1 : 0.75,
            }}
          />
        </div>
      )}

      {/* Row 1: Minimal Header ("Custom Script" + Docs / AI / Close) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          borderBottom: `1px solid ${palette.border}`,
          background: palette.panel,
          gap: 8,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <Code2 size={16} color={palette.accent} />
          <span style={{ fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap' }}>Custom Script</span>
          <span
            style={{
              fontSize: 10.5,
              color: palette.subText,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            · {selectedSymbol} ({activeTimeframe})
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          <button
            type="button"
            data-testid="py-open-ai-btn"
            onClick={() => {
              setIsOpen(false);
              setAiAssistantOpen(true);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 8px',
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              backgroundColor: isLight ? '#F0F9FF' : 'rgba(56, 189, 248, 0.1)',
              color: '#38BDF8',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Sparkles size={12} />
            <span>AI</span>
          </button>

          <button
            type="button"
            data-testid="py-docs-toggle-btn"
            onClick={() => setShowDocs((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 8px',
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              background: showDocs ? 'rgba(56, 189, 248, 0.16)' : 'transparent',
              color: palette.subText,
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            <HelpCircle size={12} color="#38BDF8" />
            <span>Docs</span>
          </button>

          {safeOverlays.length > 0 && (
            <button
              type="button"
              data-testid="py-clear-chart-btn"
              onClick={() => clearActivePythonOverlays()}
              title="Remove all custom script plots from chart"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 7px',
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                background: 'transparent',
                color: '#F23645',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              <EyeOff size={12} />
              <span>({safeOverlays.length})</span>
            </button>
          )}

          <button
            type="button"
            data-testid="python-studio-close-btn"
            aria-label="Close Custom Script"
            onClick={handleClose}
            style={{
              border: 'none',
              background: 'transparent',
              color: palette.subText,
              width: 26,
              height: 26,
              borderRadius: 6,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Row 2: Clean Script Toolbar (Untitled script | Indicator/Strategy | Add to chart | Save) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          borderBottom: `1px solid ${palette.border}`,
          gap: 6,
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 180px' }}>
          <input
            type="text"
            data-testid="py-script-name-input"
            value={scriptName}
            onChange={(e) => setScriptName(e.target.value)}
            placeholder="Untitled script"
            style={{
              padding: '4px 8px',
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              background: palette.panel,
              color: palette.text,
              fontSize: 12.5,
              fontWeight: 700,
              minWidth: 110,
              flex: '1 1 130px',
              maxWidth: 210,
            }}
          />

          <div
            style={{
              display: 'inline-flex',
              borderRadius: 6,
              overflow: 'hidden',
              border: `1px solid ${palette.border}`,
              flexShrink: 0,
            }}
          >
            {(['indicator', 'backtest'] as const).map((m) => (
              <button
                key={m}
                type="button"
                data-testid={`py-mode-${m}`}
                onClick={() => {
                  if (m !== mode) {
                    setMode(m);
                    if (!selectedId.startsWith('draft_')) {
                      setSelectedId(`draft_${Date.now()}`);
                    }
                  }
                }}
                style={{
                  border: 'none',
                  padding: '4px 8px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: mode === m ? palette.accent : palette.panel,
                  color: mode === m ? '#FFFFFF' : palette.subText,
                }}
              >
                {m === 'indicator' ? 'Indicator' : 'Strategy'}
              </button>
            ))}
          </div>

          <button
            type="button"
            data-testid="py-new-indicator-btn"
            title="New blank script"
            onClick={() => handleNewScript(mode)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              background: palette.panel,
              color: palette.subText,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <Plus size={13} />
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="py-run-script-btn"
            disabled={isRunning}
            onClick={() => void handleRun(true)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 11px',
              borderRadius: 6,
              border: 'none',
              background: palette.accent,
              color: '#FFFFFF',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: isRunning ? 'wait' : 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Play size={12} />
            <span>{isRunning ? 'Compiling...' : 'Add to chart'}</span>
          </button>

          <button
            type="button"
            data-testid="py-save-script-btn"
            disabled={isSaving}
            onClick={() => void handleSaveScript()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '5px 9px',
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              background: palette.card,
              color: palette.text,
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Save size={12} />
            <span>{isSaving ? 'Saving...' : 'Save'}</span>
          </button>

          {isPlottedOnChart && (
            <button
              type="button"
              data-testid="py-remove-overlay-btn"
              onClick={() => removeActivePythonOverlay(selectedId)}
              title="Remove this script from chart"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 8px',
                borderRadius: 6,
                border: '1px solid rgba(16, 185, 129, 0.4)',
                background: 'rgba(16, 185, 129, 0.14)',
                color: '#10B981',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Eye size={12} />
              <span>Plotted</span>
            </button>
          )}

          <button
            type="button"
            data-testid="py-clear-code-btn"
            title="Clear code editor"
            onClick={() => {
              setCode('');
              setRunResult(null);
              setStatusMsg('Code editor cleared.');
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              background: 'transparent',
              color: palette.subText,
              cursor: 'pointer',
            }}
          >
            <Eraser size={12} />
          </button>
        </div>
      </div>

      {/* Strategy Backtest Parameters Strip (only when Strategy mode is selected) */}
      {mode === 'backtest' && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 12px',
            borderBottom: `1px solid ${palette.border}`,
            background: palette.panel,
            fontSize: 10.5,
            color: palette.subText,
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          <label>
            Range:
            <select
              data-testid="py-range-select"
              value={rangePreset}
              onChange={(e) => setRangePreset(e.target.value as BacktestRangePreset)}
              style={{
                marginLeft: 4,
                padding: '2px 5px',
                borderRadius: 4,
                border: `1px solid ${palette.border}`,
                background: palette.bg,
                color: palette.text,
                fontSize: 10.5,
              }}
            >
              <option value="chart">Chart ({candleCount})</option>
              <option value="7d">7D</option>
              <option value="30d">30D</option>
              <option value="3m">3M</option>
              <option value="6m">6M</option>
              <option value="1y">1Y</option>
              <option value="2y">2Y</option>
              <option value="custom_len">Custom</option>
              <option value="custom_dates">Dates</option>
            </select>
          </label>
          {rangePreset === 'custom_len' && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <input
                type="number"
                min={1}
                data-testid="py-custom-len-input"
                value={customLenValue}
                onChange={(e) => setCustomLenValue(e.target.value)}
                style={{
                  width: 44,
                  padding: '2px 4px',
                  borderRadius: 4,
                  border: `1px solid ${palette.border}`,
                  background: palette.bg,
                  color: palette.text,
                  fontSize: 10.5,
                }}
              />
              <select
                data-testid="py-custom-unit-select"
                value={customLenUnit}
                onChange={(e) => setCustomLenUnit(e.target.value as 'days' | 'months' | 'years')}
                style={{
                  padding: '2px 4px',
                  borderRadius: 4,
                  border: `1px solid ${palette.border}`,
                  background: palette.bg,
                  color: palette.text,
                  fontSize: 10.5,
                }}
              >
                <option value="days">Days</option>
                <option value="months">Months</option>
                <option value="years">Years</option>
              </select>
            </div>
          )}
          {rangePreset === 'custom_dates' && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <input
                type="date"
                data-testid="py-start-date-input"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                style={{
                  padding: '1px 4px',
                  borderRadius: 4,
                  border: `1px solid ${palette.border}`,
                  background: palette.bg,
                  color: palette.text,
                  fontSize: 10.5,
                }}
              />
              <span>→</span>
              <input
                type="date"
                data-testid="py-end-date-input"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                style={{
                  padding: '1px 4px',
                  borderRadius: 4,
                  border: `1px solid ${palette.border}`,
                  background: palette.bg,
                  color: palette.text,
                  fontSize: 10.5,
                }}
              />
            </div>
          )}
          <label>
            Cap:
            <input
              type="number"
              data-testid="py-capital-input"
              value={initialCapital}
              onChange={(e) => setInitialCapital(e.target.value)}
              style={{
                width: 64,
                marginLeft: 3,
                padding: '2px 4px',
                borderRadius: 4,
                border: `1px solid ${palette.border}`,
                background: palette.bg,
                color: palette.text,
                fontSize: 10.5,
              }}
            />
          </label>
          <label>
            Fee:
            <input
              type="number"
              value={feeBps}
              onChange={(e) => setFeeBps(e.target.value)}
              style={{
                width: 36,
                marginLeft: 3,
                padding: '2px 4px',
                borderRadius: 4,
                border: `1px solid ${palette.border}`,
                background: palette.bg,
                color: palette.text,
                fontSize: 10.5,
              }}
            />
          </label>
          <label>
            Slip:
            <input
              type="number"
              value={slippageBps}
              onChange={(e) => setSlippageBps(e.target.value)}
              style={{
                width: 36,
                marginLeft: 3,
                padding: '2px 4px',
                borderRadius: 4,
                border: `1px solid ${palette.border}`,
                background: palette.bg,
                color: palette.text,
                fontSize: 10.5,
              }}
            />
          </label>
          <select
            data-testid="py-cost-preset-select"
            title="Brokerage & Slippage Preset"
            defaultValue="custom"
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'binance') {
                setFeeBps('4');
                setSlippageBps('2');
              } else if (v === 'coindcx') {
                setFeeBps('5');
                setSlippageBps('2');
              } else if (v === 'nse' || v === 'nse_fno') {
                setFeeBps('3');
                setSlippageBps('1');
              } else if (v === 'zero') {
                setFeeBps('0');
                setSlippageBps('0');
              }
            }}
            style={{
              padding: '2px 5px',
              borderRadius: 4,
              border: `1px solid ${palette.border}`,
              background: palette.bg,
              color: palette.text,
              fontSize: 10.5,
            }}
          >
            <option value="custom">Cost Preset...</option>
            <option value="binance">Binance (4/2)</option>
            <option value="coindcx">CoinDCX (5/2)</option>
            <option value="nse_fno">NSE F&amp;O (3/1)</option>
            <option value="zero">Zero (0/0)</option>
          </select>
        </div>
      )}

      {showDocs && (
        <div
          data-testid="py-docs-panel"
          style={{
            padding: '8px 12px',
            borderBottom: `1px solid ${palette.border}`,
            background: 'rgba(56, 189, 248, 0.08)',
            fontSize: 11,
            lineHeight: 1.5,
            color: palette.text,
            flexShrink: 0,
          }}
        >
          <strong>Inputs:</strong> <code>open, high, low, close, volume, delta, time</code> ·{' '}
          <strong>TA:</strong>{' '}
          <code>ta.sma, ta.ema, ta.rsi, ta.macd, ta.bb, ta.atr, ta.vwap, ta.supertrend, ta.crossover, ta.crossunder</code>
          <br />
          <strong>Outputs:</strong> <code>plot(arr, name, color, width, overlay=True)</code> ·{' '}
          <code>signal(cond, label, side="BUY"|"SELL")</code> ·{' '}
          <code>backtest(long_entry, long_exit, short_entry, short_exit, stop_loss_pct, take_profit_pct)</code>
        </div>
      )}

      {/* Full-Width Code Editor with Line-Number Gutter (Zero Templates Sidebar!) */}
      <div
        style={{
          flex: runResult ? '0 0 46%' : '1 1 auto',
          minHeight: 180,
          display: 'flex',
          flexDirection: 'row',
          overflow: 'hidden',
          borderBottom: `1px solid ${palette.border}`,
          background: palette.editorBg,
        }}
      >
        <div
          ref={gutterRef}
          aria-hidden="true"
          style={{
            width: 38,
            flexShrink: 0,
            background: palette.gutterBg,
            borderRight: `1px solid ${palette.border}`,
            padding: '12px 6px 12px 0',
            textAlign: 'right',
            fontFamily: 'ui-monospace, "JetBrains Mono", Consolas, monospace',
            fontSize: 12,
            lineHeight: '20px',
            color: palette.subText,
            opacity: 0.65,
            userSelect: 'none',
            overflow: 'hidden',
          }}
        >
          {gutterLineNumbers.map((lineNum) => (
            <div key={lineNum}>{lineNum}</div>
          ))}
        </div>
        <textarea
          data-testid="py-code-editor"
          value={code}
          spellCheck={false}
          onChange={(e) => {
            setCode(e.target.value);
            updateCursorFromElement(e.target);
          }}
          onScroll={(e) => {
            if (gutterRef.current) {
              gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }
          }}
          onClick={(e) => updateCursorFromElement(e.currentTarget)}
          onKeyUp={(e) => updateCursorFromElement(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.key === 'Tab') {
              e.preventDefault();
              const el = e.currentTarget;
              const start = el.selectionStart;
              const end = el.selectionEnd;
              const nextVal = code.slice(0, start) + '    ' + code.slice(end);
              setCode(nextVal);
              window.requestAnimationFrame(() => {
                el.selectionStart = el.selectionEnd = start + 4;
                updateCursorFromElement(el);
              });
            } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleRun(true);
            }
          }}
          style={{
            flex: 1,
            width: '100%',
            resize: 'none',
            border: 'none',
            outline: 'none',
            padding: '12px 12px',
            background: palette.editorBg,
            color: palette.text,
            fontFamily: 'ui-monospace, "JetBrains Mono", Consolas, monospace',
            fontSize: 12.5,
            lineHeight: '20px',
            boxSizing: 'border-box',
          }}
        />
      </div>

      {/* Results & Backtest Output Drawer (Expands cleanly after compile/run) */}
      {runResult && (
        <div
          style={{
            flex: '1 1 54%',
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '5px 10px',
              borderBottom: `1px solid ${palette.border}`,
              background: palette.panel,
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', gap: 4 }}>
              {(
                [
                  { id: 'summary', label: 'Summary & Equity' },
                  { id: 'trades', label: `Trades (${safeBtTrades.length})` },
                  { id: 'logs', label: `Console (${safePlots.length})` },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  data-testid={`py-result-tab-${t.id}`}
                  onClick={() => setResultTab(t.id)}
                  style={{
                    border: 'none',
                    padding: '3px 8px',
                    borderRadius: 5,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    background: resultTab === t.id ? palette.accent : 'transparent',
                    color: resultTab === t.id ? '#FFFFFF' : palette.subText,
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setRunResult(null)}
              title="Collapse results"
              style={{
                border: 'none',
                background: 'transparent',
                color: palette.subText,
                cursor: 'pointer',
                padding: 2,
              }}
            >
              <X size={13} />
            </button>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px' }}>
            {!runResult.ok && (
              <div
                data-testid="py-error-box"
                style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  background: 'rgba(242, 54, 69, 0.14)',
                  border: '1px solid rgba(242, 54, 69, 0.4)',
                  color: '#FB7185',
                  fontSize: 11.5,
                  fontFamily: 'ui-monospace, Consolas, monospace',
                  marginBottom: 8,
                }}
              >
                {runResult.error || 'Script execution failed.'}
              </div>
            )}

            {resultTab === 'summary' ? (
              bt ? (
                <div
                  data-testid="py-backtest-summary"
                  style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))',
                      gap: 6,
                    }}
                  >
                    {[
                      {
                        label: 'Net Profit',
                        val: `${bt.metrics.netProfit >= 0 ? '+' : ''}$${bt.metrics.netProfit.toLocaleString()} (${bt.metrics.netProfitPct}%)`,
                        color: bt.metrics.netProfit >= 0 ? '#10B981' : '#F23645',
                      },
                      {
                        label: 'Win Rate',
                        val: `${bt.metrics.winRatePct}% (${bt.metrics.winningTrades}W/${bt.metrics.losingTrades}L)`,
                        color: bt.metrics.winRatePct >= 50 ? '#10B981' : palette.text,
                      },
                      {
                        label: 'Profit Factor',
                        val: String(bt.metrics.profitFactor),
                        color: bt.metrics.profitFactor >= 1.3 ? '#10B981' : palette.text,
                      },
                      {
                        label: 'Max Drawdown',
                        val: `-$${bt.metrics.maxDrawdown.toLocaleString()} (${bt.metrics.maxDrawdownPct}%)`,
                        color: '#F23645',
                      },
                      {
                        label: 'Sharpe Ratio',
                        val: String(bt.metrics.sharpeRatio),
                        color: bt.metrics.sharpeRatio >= 1 ? '#38BDF8' : palette.text,
                      },
                      {
                        label: 'Expectancy',
                        val: `$${bt.metrics.expectancy} · ${bt.metrics.avgHoldBars}b`,
                        color: palette.text,
                      },
                    ].map((k) => (
                      <div
                        key={k.label}
                        style={{
                          padding: '6px 8px',
                          borderRadius: 6,
                          border: `1px solid ${palette.border}`,
                          background: palette.card,
                        }}
                      >
                        <div style={{ fontSize: 10, color: palette.subText }}>{k.label}</div>
                        <div
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            color: k.color,
                            marginTop: 2,
                          }}
                        >
                          {k.val}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div
                    data-testid="py-pro-metrics-bar"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: `1px solid ${palette.border}`,
                      background: palette.card,
                      fontSize: 10.5,
                      fontFamily: 'monospace',
                    }}
                  >
                    <span>
                      Sortino: <strong>{bt.metrics.sortinoRatio ?? '--'}</strong>
                    </span>
                    <span>
                      Calmar: <strong>{bt.metrics.calmarRatio ?? '--'}</strong>
                    </span>
                    <span>
                      Streaks:{' '}
                      <strong>
                        {bt.metrics.maxConsecutiveWins ?? 0}W / {bt.metrics.maxConsecutiveLosses ?? 0}L
                      </strong>
                    </span>
                    <span>
                      Fees: <strong>${(bt.metrics.totalFeesPaid ?? 0).toLocaleString()}</strong>
                    </span>
                    {safeBtTrades.length > 0 && (
                      <button
                        type="button"
                        data-testid="py-export-csv-btn"
                        onClick={handleExportBacktestCsv}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 7px',
                          borderRadius: 5,
                          border: `1px solid ${palette.border}`,
                          background: palette.panel,
                          color: palette.text,
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                      >
                        <Download size={10} />
                        <span>CSV</span>
                      </button>
                    )}
                  </div>

                  {equitySvgData && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div
                        style={{
                          borderRadius: 7,
                          border: `1px solid ${palette.border}`,
                          background: palette.editorBg,
                          padding: 8,
                        }}
                      >
                        <div style={{ fontSize: 10.5, color: palette.subText, marginBottom: 4 }}>
                          Equity Curve (${bt.metrics.initialCapital.toLocaleString()} → $
                          {bt.metrics.finalEquity.toLocaleString()})
                        </div>
                        <svg
                          data-testid="py-equity-svg"
                          viewBox={`0 0 ${equitySvgData.width} ${equitySvgData.height}`}
                          style={{ width: '100%', height: 104, display: 'block' }}
                        >
                          <line
                            x1="8"
                            y1={equitySvgData.baseY}
                            x2={equitySvgData.width - 8}
                            y2={equitySvgData.baseY}
                            stroke="rgba(148,163,184,0.28)"
                            strokeDasharray="4 4"
                          />
                          <polyline
                            fill="none"
                            stroke={equitySvgData.isProfit ? '#10B981' : '#F23645'}
                            strokeWidth="2"
                            points={equitySvgData.points}
                          />
                        </svg>
                      </div>

                      <div
                        style={{
                          borderRadius: 7,
                          border: `1px solid ${palette.border}`,
                          background: palette.editorBg,
                          padding: 8,
                        }}
                      >
                        <div style={{ fontSize: 10.5, color: palette.subText, marginBottom: 4 }}>
                          Underwater Drawdown (Max -{bt.metrics.maxDrawdownPct}%)
                        </div>
                        <svg
                          data-testid="py-drawdown-svg"
                          viewBox={`0 0 ${equitySvgData.width} ${equitySvgData.ddHeight}`}
                          style={{ width: '100%', height: 72, display: 'block' }}
                        >
                          <line
                            x1="8"
                            y1="8"
                            x2={equitySvgData.width - 8}
                            y2="8"
                            stroke="rgba(148,163,184,0.25)"
                            strokeDasharray="3 3"
                          />
                          <path d={equitySvgData.ddAreaPath} fill="rgba(242, 54, 69, 0.22)" />
                          <polyline
                            fill="none"
                            stroke="#F23645"
                            strokeWidth="1.8"
                            points={equitySvgData.ddPoints}
                          />
                        </svg>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: palette.subText }}>
                  Indicator compiled cleanly ({safePlots.length} plot series, {safeMarkers.length}{' '}
                  markers) and saved to <strong>My Indicator</strong>.
                </div>
              )
            ) : resultTab === 'trades' ? (
              bt && safeBtTrades.length > 0 ? (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                  <thead>
                    <tr
                      style={{
                        textAlign: 'left',
                        color: palette.subText,
                        borderBottom: `1px solid ${palette.border}`,
                      }}
                    >
                      <th style={{ padding: '5px 6px' }}>#</th>
                      <th style={{ padding: '5px 6px' }}>Side</th>
                      <th style={{ padding: '5px 6px' }}>Entry</th>
                      <th style={{ padding: '5px 6px' }}>Exit</th>
                      <th style={{ padding: '5px 6px' }}>P&amp;L</th>
                      <th style={{ padding: '5px 6px' }}>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {safeBtTrades.slice(0, visibleTradesLimit).map((tr) => (
                      <tr key={tr.id} style={{ borderBottom: `1px solid ${palette.border}` }}>
                        <td style={{ padding: '5px 6px' }}>{tr.id}</td>
                        <td
                          style={{
                            padding: '5px 6px',
                            color: tr.side === 'LONG' ? '#10B981' : '#F23645',
                            fontWeight: 600,
                          }}
                        >
                          {tr.side}
                        </td>
                        <td style={{ padding: '5px 6px' }}>{tr.entryPrice}</td>
                        <td style={{ padding: '5px 6px' }}>{tr.exitPrice}</td>
                        <td
                          style={{
                            padding: '5px 6px',
                            color: tr.pnl >= 0 ? '#10B981' : '#F23645',
                            fontWeight: 600,
                          }}
                        >
                          {tr.pnl >= 0 ? '+' : ''}
                          {tr.pnl} ({tr.pnlPct >= 0 ? '+' : ''}
                          {tr.pnlPct}%)
                        </td>
                        <td style={{ padding: '5px 6px', color: palette.subText }}>
                          {tr.exitReason}
                        </td>
                      </tr>
                    ))}
                    {safeBtTrades.length > visibleTradesLimit && (
                      <tr>
                        <td colSpan={6} style={{ padding: '8px 6px', textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => setVisibleTradesLimit((n) => n + 200)}
                            style={{
                              padding: '4px 10px',
                              borderRadius: 5,
                              border: `1px solid ${palette.border}`,
                              background: palette.card,
                              color: palette.text,
                              fontSize: 11,
                              cursor: 'pointer',
                            }}
                          >
                            Show more trades ({visibleTradesLimit} / {safeBtTrades.length})
                          </button>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              ) : (
                <div style={{ color: palette.subText, fontSize: 11.5 }}>
                  No closed trades in this backtest run.
                </div>
              )
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5 }}>
                <div style={{ color: palette.subText }}>
                  Plotted:{' '}
                  {safePlots
                    .map((p) => `${p.name} (${Array.isArray(p.data) ? p.data.length : 0} pts)`)
                    .join(', ') || 'None'}
                </div>
                {safeLogs.length > 0 ? (
                  <pre
                    style={{
                      margin: 0,
                      padding: 8,
                      borderRadius: 6,
                      background: palette.editorBg,
                      border: `1px solid ${palette.border}`,
                      color: '#38BDF8',
                      fontFamily: 'ui-monospace, Consolas, monospace',
                      fontSize: 11,
                    }}
                  >
                    {safeLogs.join('\n')}
                  </pre>
                ) : (
                  <div style={{ color: palette.subText }}>No print() logs emitted.</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Clean Footer Status Strip (matching screenshot bottom "Line X, Col Y · Custom Script") */}
      <div
        data-testid="custom-script-status-bar"
        style={{
          height: 24,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 12px',
          borderTop: `1px solid ${palette.border}`,
          background: palette.panel,
          fontSize: 10.5,
          color: palette.subText,
        }}
      >
        <span
          style={{
            color: statusMsg?.startsWith('Compiled') || statusMsg?.startsWith('Saved') ? '#10B981' : palette.subText,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {statusMsg ??
            (runResult?.ok
              ? `Executed in ${runResult.elapsedMs ?? 0}ms · ${runResult.candleCount} bars${
                  runResult.startTimeSec && runResult.endTimeSec
                    ? ` (${formatShortDateUtc(runResult.startTimeSec)} → ${formatShortDateUtc(runResult.endTimeSec)})`
                    : ''
                }`
              : 'Press Ctrl+Enter or Add to chart to compile')}
        </span>
        <span style={{ whiteSpace: 'nowrap', fontFamily: 'monospace' }}>
          Line {cursorPos.line}, Col {cursorPos.col} · Custom Script
        </span>
      </div>
    </div>
  );

  if (embedded || isRightDocked) {
    return studioBody;
  }

  return (
    <div
      data-testid="python-studio-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Custom Script Editor"
      onClick={(e) => {
        if (e.target === e.currentTarget) setIsOpen(false);
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: palette.overlay,
        backdropFilter: 'blur(5px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
      }}
    >
      {studioBody}
    </div>
  );
};
