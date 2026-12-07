import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Code2,
  Eraser,
  Eye,
  EyeOff,
  HelpCircle,
  Play,
  Plus,
  Save,
  Sparkles,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { toV2CanonicalInstrumentId, toV2Timeframe, v2Bridge } from '../../services/v2-bridge';
import { useAppStore } from '../../store/useAppStore';
import type {
  PythonScriptDefinition,
  PythonScriptRunResponse,
} from '../../types/market';

const FALLBACK_INDICATOR_TEMPLATE: PythonScriptDefinition = {
  id: 'tpl_supertrend_vwap',
  name: 'Supertrend + VWAP Custom Indicator',
  mode: 'indicator',
  overlay: true,
  builtin: true,
  description: 'Plots Supertrend(10, 3.0) and VWAP directly on the chart canvas.',
  code: `# Custom Overlay Indicator: Supertrend + VWAP
st_line, st_dir = ta.supertrend(high, low, close, period=10, multiplier=3.0)
vwap_line = ta.vwap(high, low, close, volume)

plot(st_line, name="Supertrend (10,3)", color="#089981", width=2, overlay=True)
plot(vwap_line, name="VWAP", color="#38BDF8", width=2, style="dashed", overlay=True)

bull_flip = ta.crossover(close, st_line) & (close > vwap_line)
bear_flip = ta.crossunder(close, st_line) & (close < vwap_line)
signal(bull_flip, label="ST Buy", side="BUY", color="#089981")
signal(bear_flip, label="ST Sell", side="SELL", color="#F23645")
print("Evaluated bars:", len(close))
`,
};

const FALLBACK_BACKTEST_TEMPLATE: PythonScriptDefinition = {
  id: 'tpl_ema_cross_strategy',
  name: 'EMA 9 / 21 Crossover Strategy',
  mode: 'backtest',
  overlay: true,
  builtin: true,
  description: 'EMA 9/21 crossover backtest with Stop Loss & Take Profit.',
  code: `# EMA 9 / 21 Crossover Strategy + Overlay Plots
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)

plot(fast, name="EMA 9", color="#22D3EE", width=2, overlay=True)
plot(slow, name="EMA 21", color="#F59E0B", width=2, overlay=True)

long_entry = ta.crossover(fast, slow)
long_exit = ta.crossunder(fast, slow)
short_entry = ta.crossunder(fast, slow)
short_exit = ta.crossover(fast, slow)

backtest(
    long_entry=long_entry,
    long_exit=long_exit,
    short_entry=short_entry,
    short_exit=short_exit,
    stop_loss_pct=2.0,
    take_profit_pct=4.5,
)
print("EMA Crossover bars evaluated:", len(close))
`,
};

const FALLBACK_DELTA_TEMPLATE: PythonScriptDefinition = {
  id: 'tpl_delta_histogram',
  name: 'Delta Bars (Histogram)',
  mode: 'indicator',
  overlay: false,
  builtin: true,
  description: 'Plots per-bar Orderflow Delta as green/red histogram bars in a lower pane with a 14-bar EMA.',
  code: `# Delta Bars Indicator (Green/Red Histogram + EMA Signal Line)
bar_delta = delta
delta_ema = ta.ema(bar_delta, 14)

plot(
    bar_delta,
    name="Delta Bars",
    plot_type="bar",
    up_color="#089981",
    down_color="#F23645",
    overlay=False,
)
plot(delta_ema, name="Delta EMA 14", color="#FACC15", width=2, overlay=False)

print("Latest Bar Delta:", round(float(bar_delta[-1]), 2) if len(bar_delta) else 0.0)
`,
};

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

export const PythonStudioModal: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const isOpen = useAppStore((s) => s.isPythonStudioOpen);
  const initialMode = useAppStore((s) => s.pythonStudioInitialMode);
  const setIsOpen = useAppStore((s) => s.setPythonStudioOpen);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);
  const openBottomTradingMode = useAppStore((s) => s.openBottomTradingMode);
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
  const candles = useAppStore((s) => s.candles);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const activePythonOverlays = useAppStore((s) => s.activePythonOverlays);
  const setActivePythonOverlay = useAppStore((s) => s.setActivePythonOverlay);
  const removeActivePythonOverlay = useAppStore((s) => s.removeActivePythonOverlay);
  const clearActivePythonOverlays = useAppStore((s) => s.clearActivePythonOverlays);

  const isLight = appTheme === 'light';
  const safeCandles = Array.isArray(candles) ? candles : [];
  const safeOverlays = Array.isArray(activePythonOverlays) ? activePythonOverlays : [];

  const [templates, setTemplates] = useState<PythonScriptDefinition[]>([
    FALLBACK_BACKTEST_TEMPLATE,
    FALLBACK_DELTA_TEMPLATE,
    FALLBACK_INDICATOR_TEMPLATE,
  ]);
  const [savedScripts, setSavedScripts] = useState<PythonScriptDefinition[]>([]);
  const [selectedId, setSelectedId] = useState<string>('tpl_ema_cross_strategy');
  const [scriptName, setScriptName] = useState<string>(FALLBACK_BACKTEST_TEMPLATE.name);
  const [mode, setMode] = useState<'indicator' | 'backtest'>('backtest');
  const [code, setCode] = useState<string>(FALLBACK_BACKTEST_TEMPLATE.code);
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
  const [customEndDate, setCustomEndDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [showDocs, setShowDocs] = useState<boolean>(false);
  const [resultTab, setResultTab] = useState<ResultTab>('summary');
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<PythonScriptRunResponse | null>(null);

  const loadScripts = useCallback(async () => {
    const res = await backendClient.fetchPythonScripts();
    if (Array.isArray(res.templates) && res.templates.length > 0) {
      setTemplates(res.templates);
    }
    if (Array.isArray(res.scripts)) {
      setSavedScripts(res.scripts);
    }
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    void loadScripts();
  }, [isVisible, loadScripts]);

  useEffect(() => {
    if (!isVisible) return;
    setMode(initialMode);
    if (initialMode === 'indicator' && selectedId === 'tpl_ema_cross_strategy') {
      const indTpl = templates.find((t) => t.mode === 'indicator') ?? FALLBACK_INDICATOR_TEMPLATE;
      setSelectedId(indTpl.id);
      setScriptName(indTpl.name);
      setCode(indTpl.code);
    } else if (initialMode === 'backtest' && selectedId === 'tpl_supertrend_vwap') {
      const btTpl = templates.find((t) => t.mode === 'backtest') ?? FALLBACK_BACKTEST_TEMPLATE;
      setSelectedId(btTpl.id);
      setScriptName(btTpl.name);
      setCode(btTpl.code);
    }
  }, [isVisible, initialMode]);

  const appliedDraftNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isVisible || !pythonStudioDraft) return;
    if (appliedDraftNonceRef.current === pythonStudioDraft.nonce) return;
    appliedDraftNonceRef.current = pythonStudioDraft.nonce;
    setMode(pythonStudioDraft.mode);
    setSelectedId(`draft_${pythonStudioDraft.nonce}`);
    setScriptName(
      pythonStudioDraft.name ||
        (pythonStudioDraft.mode === 'backtest' ? 'AI Custom Strategy' : 'AI Custom Indicator'),
    );
    setCode(pythonStudioDraft.code);
    setRunResult(null);
    setStatusMsg('Loaded AI draft code into Python Studio. Click Compile / Run to execute.');
  }, [isVisible, pythonStudioDraft]);

  useEffect(() => {
    if (embedded || !isOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [embedded, isOpen, setIsOpen]);

  const selectScript = (item: PythonScriptDefinition) => {
    setSelectedId(item.id);
    setScriptName(item.name);
    setMode(item.mode);
    setCode(item.code);
    setStatusMsg(null);
  };

  const handleNewScript = (nextMode: 'indicator' | 'backtest') => {
    const template =
      nextMode === 'backtest'
        ? templates.find((t) => t.mode === 'backtest') ?? FALLBACK_BACKTEST_TEMPLATE
        : templates.find((t) => t.mode === 'indicator') ?? FALLBACK_INDICATOR_TEMPLATE;
    setSelectedId(`draft_${Date.now()}`);
    setScriptName(nextMode === 'backtest' ? 'My Python Strategy' : 'My Custom Indicator');
    setMode(nextMode);
    setCode(template.code);
    setRunResult(null);
    setStatusMsg(null);
  };

  const handleSaveScript = async () => {
    if (!scriptName.trim() || !code.trim()) return;
    setIsSaving(true);
    setStatusMsg(null);
    try {
      const payloadId = selectedId.startsWith('tpl_') || selectedId.startsWith('draft_') ? undefined : selectedId;
      const res = await backendClient.savePythonScript({
        id: payloadId,
        name: scriptName.trim(),
        mode,
        overlay: true,
        code,
      });
      if (res.ok) {
        if (Array.isArray(res.scripts)) {
          setSavedScripts(res.scripts);
        }
        if (res.script) setSelectedId(res.script.id);
        setStatusMsg('Saved script to local SQLite workspace.');
      } else {
        setStatusMsg('Unable to save script right now.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteScript = async (id: string) => {
    const res = await backendClient.deletePythonScript(id);
    if (res.ok) {
      if (Array.isArray(res.scripts)) {
        setSavedScripts(res.scripts);
      } else {
        setSavedScripts((prev) => prev.filter((s) => s.id !== id));
      }
      removeActivePythonOverlay(id);
      if (selectedId === id) {
        const fallback = templates[0] ?? FALLBACK_BACKTEST_TEMPLATE;
        selectScript(fallback);
      }
    }
  };

  const handleRun = async (plotOnChart = true) => {
    setIsRunning(true);
    setStatusMsg(null);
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
      if (v2Bridge.isActive() && v2Bridge.client && mode === 'backtest') {
        const instId = toV2CanonicalInstrumentId(selectedInstrumentId || selectedSymbol);
        const tf = toV2Timeframe(activeTimeframe);
        const v2Res = await v2Bridge.client.backtestClient.runBacktest({
          instrument_id: instId,
          timeframe: tf,
          code,
          initial_capital: cap,
          limit: useChartCandles ? Math.max(50, safeCandles.length) : 1000,
          ...(startTimeMs !== undefined ? { start_time: new Date(startTimeMs).toISOString() } : {}),
          ...(endTimeMs !== undefined ? { end_time: new Date(endTimeMs).toISOString() } : {}),
        });
        let peakEq = Math.max(1e-6, v2Res.metrics.initial_capital);
        const mappedEquityCurve = v2Res.equity_curve.map((pt) => {
          if (pt.equity > peakEq) peakEq = pt.equity;
          const dd = peakEq > 0 ? ((peakEq - pt.equity) / peakEq) * 100 : 0;
          return {
            timeSec: Math.floor(pt.timestamp_ms / 1000),
            equity: pt.equity,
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
        const mappedRes: PythonScriptRunResponse = {
          ok: true,
          symbol: selectedSymbol,
          timeframe: tf,
          candleCount: v2Res.candles_count,
          elapsedMs: v2Res.metrics.execution_time_ms,
          plots: [],
          markers: mappedMarkers,
          logs: [`platform_v2 sandbox backtest completed (${v2Res.candles_count} bars)`],
          backtest: {
            metrics: {
              initialCapital: v2Res.metrics.initial_capital,
              finalEquity: v2Res.metrics.final_equity,
              netProfit: v2Res.metrics.net_pnl,
              netProfitPct:
                v2Res.metrics.initial_capital > 0
                  ? (v2Res.metrics.net_pnl / v2Res.metrics.initial_capital) * 100
                  : 0,
              totalTrades: v2Res.metrics.total_trades,
              winningTrades: Math.round(
                (v2Res.metrics.win_rate_pct / 100) * v2Res.metrics.total_trades,
              ),
              losingTrades: Math.max(
                0,
                v2Res.metrics.total_trades -
                  Math.round((v2Res.metrics.win_rate_pct / 100) * v2Res.metrics.total_trades),
              ),
              winRatePct: v2Res.metrics.win_rate_pct,
              profitFactor: v2Res.metrics.profit_factor ?? 0,
              expectancy:
                v2Res.metrics.total_trades > 0
                  ? v2Res.metrics.net_pnl / v2Res.metrics.total_trades
                  : 0,
              grossProfit: Math.max(0, v2Res.metrics.net_pnl),
              grossLoss: Math.min(0, v2Res.metrics.net_pnl),
              maxDrawdown:
                (v2Res.metrics.initial_capital * v2Res.metrics.max_drawdown_pct) / 100,
              maxDrawdownPct: v2Res.metrics.max_drawdown_pct,
              sharpeRatio: v2Res.metrics.sharpe_ratio,
              avgWin: 0,
              avgLoss: 0,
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
              pnl: tr.pnl,
              pnlPct:
                tr.entry_price > 0
                  ? ((tr.exit_price - tr.entry_price) / tr.entry_price) * 100 * (tr.side === 'BUY' ? 1 : -1)
                  : 0,
              exitReason: tr.reason,
              barsHeld: 1,
            })),
            markers: mappedMarkers,
          },
        };
        setRunResult(mappedRes);
        if (plotOnChart) {
          setActivePythonOverlay(selectedId, scriptName || 'Python Strategy', [], mappedRes.markers);
        }
        setResultTab('summary');
        return;
      }

      const res = await backendClient.runPythonScript({
        code,
        candles: useChartCandles
          ? safeCandles.map((c) => ({
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
            }))
          : [],
        symbol: selectedSymbol,
        timeframe: activeTimeframe,
        instrumentId: selectedInstrumentId,
        mode,
        initialCapital: cap,
        feeBps: fee,
        slippageBps: slip,
        ...(lookbackDays !== undefined ? { lookbackDays } : {}),
        ...(startTimeMs !== undefined ? { startTimeMs } : {}),
        ...(endTimeMs !== undefined ? { endTimeMs } : {}),
      });
      const normalizedRes: PythonScriptRunResponse = {
        ...res,
        ok: Boolean(res?.ok),
        symbol: res?.symbol || selectedSymbol,
        timeframe: res?.timeframe || activeTimeframe,
        candleCount: typeof res?.candleCount === 'number' ? res.candleCount : safeCandles.length,
        plots: Array.isArray(res?.plots) ? res.plots : [],
        markers: Array.isArray(res?.markers) ? res.markers : [],
        logs: Array.isArray(res?.logs) ? res.logs : [],
        backtest: res?.backtest ?? null,
      };
      setRunResult(normalizedRes);
      if (normalizedRes.ok) {
        if (plotOnChart) {
          setActivePythonOverlay(
            selectedId,
            scriptName || 'Python Script',
            normalizedRes.plots,
            normalizedRes.markers,
          );
        }
        if (normalizedRes.backtest) {
          setResultTab('summary');
        } else {
          setResultTab('logs');
        }
      } else {
        setResultTab('logs');
      }
    } finally {
      setIsRunning(false);
    }
  };

  const safeSavedScripts = Array.isArray(savedScripts) ? savedScripts : [];
  const isPlottedOnChart = safeOverlays.some((o) => o.scriptId === selectedId);

  const equitySvgData = useMemo(() => {
    const curve = runResult?.backtest?.equityCurve ?? [];
    if (curve.length < 2) return null;
    const width = 580;
    const height = 140;
    let minEq = Infinity;
    let maxEq = -Infinity;
    for (const pt of curve) {
      if (pt.equity < minEq) minEq = pt.equity;
      if (pt.equity > maxEq) maxEq = pt.equity;
    }
    const span = Math.max(1e-6, maxEq - minEq);
    const coords = curve.map((pt, idx) => {
      const x = (idx / Math.max(1, curve.length - 1)) * (width - 16) + 8;
      const y = height - 12 - ((pt.equity - minEq) / span) * (height - 24);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const initCap = runResult?.backtest?.metrics.initialCapital ?? curve[0].equity;
    const baseY = height - 12 - ((Math.max(minEq, Math.min(maxEq, initCap)) - minEq) / span) * (height - 24);
    const isProfit = (runResult?.backtest?.metrics.netProfit ?? 0) >= 0;
    return { width, height, points: coords.join(' '), baseY, isProfit };
  }, [runResult]);

  if (!isVisible) return null;

  const palette = {
    overlay: isLight ? 'rgba(15, 23, 42, 0.45)' : 'rgba(2, 6, 23, 0.76)',
    bg: isLight ? '#FFFFFF' : '#0F1629',
    panel: isLight ? '#F8FAFC' : '#0B1020',
    card: isLight ? '#F1F5F9' : '#161F36',
    editorBg: isLight ? '#F8FAFC' : '#080C16',
    border: isLight ? '#E2E8F0' : 'rgba(148, 163, 184, 0.16)',
    text: isLight ? '#0F172A' : '#F1F5F9',
    subText: isLight ? '#475569' : '#94A3B8',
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
        style={
          embedded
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
                width: 'min(1160px, 96vw)',
                height: 'min(800px, 92vh)',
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
        {/* Top Studio Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 16px',
            borderBottom: `1px solid ${palette.border}`,
            background: palette.panel,
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Code2 size={18} color="#38BDF8" />
            <div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>Python Script Studio &amp; Strategy Backtester</div>
              <div style={{ fontSize: 11, color: palette.subText }}>
                Target: <strong>{selectedSymbol}</strong> ({activeTimeframe}) · {safeCandles.length} candles loaded
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="py-open-ai-btn"
              onClick={() => {
                if (embedded) {
                  openBottomTradingMode('ai');
                } else {
                  setIsOpen(false);
                  setAiAssistantOpen(true);
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 10px',
                borderRadius: 6,
                border: `1px solid ${isLight ? '#CBD5E1' : '#1E293B'}`,
                backgroundColor: isLight ? '#F0F9FF' : '#0F1B33',
                color: '#38BDF8',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              <Sparkles size={13} />
              <span>Ask Gemini AI</span>
            </button>
            <button
              type="button"
              data-testid="py-docs-toggle-btn"
              onClick={() => setShowDocs((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 10px',
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                background: showDocs ? 'rgba(56, 189, 248, 0.16)' : palette.bg,
                color: palette.text,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              <HelpCircle size={13} color="#38BDF8" />
              <span>ta.* Docs</span>
            </button>

            {safeOverlays.length > 0 && (
              <button
                type="button"
                data-testid="py-clear-chart-btn"
                onClick={() => clearActivePythonOverlays()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '5px 10px',
                  borderRadius: 6,
                  border: `1px solid ${palette.border}`,
                  background: palette.bg,
                  color: '#F23645',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                <EyeOff size={13} />
                <span>Clear Chart ({safeOverlays.length})</span>
              </button>
            )}

            <button
              type="button"
              data-testid="python-studio-close-btn"
              aria-label="Close Python Studio"
              onClick={handleClose}
              style={{
                border: `1px solid ${palette.border}`,
                background: palette.bg,
                color: palette.subText,
                width: 30,
                height: 30,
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

        {/* Body */}
        <div style={{ flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden' }}>
          {/* Left Scripts & Templates Sidebar */}
          <aside
            style={{
              width: 245,
              flexShrink: 0,
              borderRight: `1px solid ${palette.border}`,
              background: palette.panel,
              display: 'flex',
              flexDirection: 'column',
              overflowY: 'auto',
              padding: 10,
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                data-testid="py-new-indicator-btn"
                onClick={() => handleNewScript('indicator')}
                style={{
                  flex: 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: `1px solid ${palette.border}`,
                  background: palette.card,
                  color: palette.text,
                  fontSize: 11.5,
                  cursor: 'pointer',
                }}
              >
                <Plus size={12} />
                <span>Indicator</span>
              </button>
              <button
                type="button"
                data-testid="py-new-strategy-btn"
                onClick={() => handleNewScript('backtest')}
                style={{
                  flex: 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: `1px solid ${palette.border}`,
                  background: palette.card,
                  color: palette.text,
                  fontSize: 11.5,
                  cursor: 'pointer',
                }}
              >
                <Plus size={12} />
                <span>Strategy</span>
              </button>
            </div>

            {safeSavedScripts.length > 0 && (
              <div>
                <div style={{ fontSize: 10.5, fontWeight: 600, color: palette.subText, marginBottom: 5 }}>
                  MY SAVED SCRIPTS ({safeSavedScripts.length})
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {safeSavedScripts.map((sc) => {
                    const active = selectedId === sc.id;
                    return (
                      <div
                        key={sc.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          borderRadius: 6,
                          border: `1px solid ${active ? palette.accent : 'transparent'}`,
                          background: active ? 'rgba(41, 98, 255, 0.16)' : 'transparent',
                        }}
                      >
                        <button
                          type="button"
                          data-testid={`py-script-item-${sc.id}`}
                          onClick={() => selectScript(sc)}
                          style={{
                            flex: 1,
                            border: 'none',
                            background: 'transparent',
                            color: palette.text,
                            padding: '7px 8px',
                            textAlign: 'left',
                            fontSize: 12,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            minWidth: 0,
                          }}
                        >
                          {sc.mode === 'backtest' ? (
                            <TrendingUp size={13} color="#10B981" />
                          ) : (
                            <Activity size={13} color="#38BDF8" />
                          )}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {sc.name}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${sc.name}`}
                          onClick={() => void handleDeleteScript(sc.id)}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: palette.subText,
                            padding: '6px 7px',
                            cursor: 'pointer',
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: palette.subText, marginBottom: 5 }}>
                STARTER TEMPLATES
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {templates.map((tpl) => {
                  const active = selectedId === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      data-testid={`py-template-${tpl.id}`}
                      onClick={() => selectScript(tpl)}
                      style={{
                        border: `1px solid ${active ? palette.accent : palette.border}`,
                        background: active ? 'rgba(41, 98, 255, 0.16)' : palette.card,
                        color: palette.text,
                        padding: '8px 9px',
                        borderRadius: 6,
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
                        {tpl.mode === 'backtest' ? (
                          <TrendingUp size={13} color="#10B981" />
                        ) : (
                          <Activity size={13} color="#38BDF8" />
                        )}
                        <span>{tpl.name}</span>
                      </div>
                      {tpl.description && (
                        <div style={{ fontSize: 10.5, color: palette.subText, marginTop: 3, lineHeight: 1.35 }}>
                          {tpl.description}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>

          {/* Right Workspace: Editor + Results */}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {/* Editor Action Strip */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 14px',
                borderBottom: `1px solid ${palette.border}`,
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  data-testid="py-script-name-input"
                  value={scriptName}
                  onChange={(e) => setScriptName(e.target.value)}
                  placeholder="Script Name"
                  style={{
                    padding: '5px 9px',
                    borderRadius: 6,
                    border: `1px solid ${palette.border}`,
                    background: palette.panel,
                    color: palette.text,
                    fontSize: 12.5,
                    fontWeight: 600,
                    width: 210,
                  }}
                />
                <div style={{ display: 'inline-flex', borderRadius: 6, overflow: 'hidden', border: `1px solid ${palette.border}` }}>
                  {(['indicator', 'backtest'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      data-testid={`py-mode-${m}`}
                      onClick={() => setMode(m)}
                      style={{
                        border: 'none',
                        padding: '5px 10px',
                        fontSize: 11.5,
                        cursor: 'pointer',
                        background: mode === m ? palette.accent : palette.panel,
                        color: mode === m ? '#FFFFFF' : palette.subText,
                      }}
                    >
                      {m === 'indicator' ? 'Indicator' : 'Backtester'}
                    </button>
                  ))}
                </div>
                {mode === 'backtest' && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: palette.subText, flexWrap: 'wrap' }}>
                    <label>
                      Range:
                      <select
                        data-testid="py-range-select"
                        value={rangePreset}
                        onChange={(e) => setRangePreset(e.target.value as BacktestRangePreset)}
                        style={{
                          marginLeft: 4,
                          padding: '3px 6px',
                          borderRadius: 4,
                          border: `1px solid ${palette.border}`,
                          background: palette.panel,
                          color: palette.text,
                          fontSize: 11,
                        }}
                      >
                        <option value="chart">Chart Bars ({safeCandles.length})</option>
                        <option value="7d">7 Days</option>
                        <option value="30d">30 Days</option>
                        <option value="3m">3 Months</option>
                        <option value="6m">6 Months</option>
                        <option value="1y">1 Year</option>
                        <option value="2y">2 Years</option>
                        <option value="custom_len">Custom (Days/Mo/Yr)</option>
                        <option value="custom_dates">Date Range</option>
                      </select>
                    </label>
                    {rangePreset === 'custom_len' && (
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="number"
                          min={1}
                          data-testid="py-custom-len-input"
                          value={customLenValue}
                          onChange={(e) => setCustomLenValue(e.target.value)}
                          style={{
                            width: 52,
                            padding: '3px 5px',
                            borderRadius: 4,
                            border: `1px solid ${palette.border}`,
                            background: palette.panel,
                            color: palette.text,
                            fontSize: 11,
                          }}
                        />
                        <select
                          data-testid="py-custom-unit-select"
                          value={customLenUnit}
                          onChange={(e) => setCustomLenUnit(e.target.value as 'days' | 'months' | 'years')}
                          style={{
                            padding: '3px 5px',
                            borderRadius: 4,
                            border: `1px solid ${palette.border}`,
                            background: palette.panel,
                            color: palette.text,
                            fontSize: 11,
                          }}
                        >
                          <option value="days">Days</option>
                          <option value="months">Months</option>
                          <option value="years">Years</option>
                        </select>
                      </div>
                    )}
                    {rangePreset === 'custom_dates' && (
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="date"
                          data-testid="py-start-date-input"
                          value={customStartDate}
                          onChange={(e) => setCustomStartDate(e.target.value)}
                          style={{
                            padding: '2px 5px',
                            borderRadius: 4,
                            border: `1px solid ${palette.border}`,
                            background: palette.panel,
                            color: palette.text,
                            fontSize: 11,
                          }}
                        />
                        <span>→</span>
                        <input
                          type="date"
                          data-testid="py-end-date-input"
                          value={customEndDate}
                          onChange={(e) => setCustomEndDate(e.target.value)}
                          style={{
                            padding: '2px 5px',
                            borderRadius: 4,
                            border: `1px solid ${palette.border}`,
                            background: palette.panel,
                            color: palette.text,
                            fontSize: 11,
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
                          width: 72,
                          marginLeft: 4,
                          padding: '3px 5px',
                          borderRadius: 4,
                          border: `1px solid ${palette.border}`,
                          background: palette.panel,
                          color: palette.text,
                          fontSize: 11,
                        }}
                      />
                    </label>
                    <label>
                      Fee bps:
                      <input
                        type="number"
                        value={feeBps}
                        onChange={(e) => setFeeBps(e.target.value)}
                        style={{
                          width: 44,
                          marginLeft: 4,
                          padding: '3px 5px',
                          borderRadius: 4,
                          border: `1px solid ${palette.border}`,
                          background: palette.panel,
                          color: palette.text,
                          fontSize: 11,
                        }}
                      />
                    </label>
                    <label>
                      Slip bps:
                      <input
                        type="number"
                        value={slippageBps}
                        onChange={(e) => setSlippageBps(e.target.value)}
                        style={{
                          width: 44,
                          marginLeft: 4,
                          padding: '3px 5px',
                          borderRadius: 4,
                          border: `1px solid ${palette.border}`,
                          background: palette.panel,
                          color: palette.text,
                          fontSize: 11,
                        }}
                      />
                    </label>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <button
                  type="button"
                  data-testid="py-clear-code-btn"
                  title="Clear Python code editor"
                  onClick={() => {
                    setCode('');
                    setRunResult(null);
                    setStatusMsg('Code editor cleared.');
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '6px 11px',
                    borderRadius: 6,
                    border: `1px solid ${palette.border}`,
                    background: palette.card,
                    color: palette.subText,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  <Eraser size={13} />
                  <span>Clear</span>
                </button>

                <button
                  type="button"
                  data-testid="py-save-script-btn"
                  disabled={isSaving}
                  onClick={() => void handleSaveScript()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '6px 11px',
                    borderRadius: 6,
                    border: `1px solid ${palette.border}`,
                    background: palette.card,
                    color: palette.text,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  <Save size={13} />
                  <span>{isSaving ? 'Saving...' : 'Save'}</span>
                </button>

                {isPlottedOnChart && (
                  <button
                    type="button"
                    data-testid="py-remove-overlay-btn"
                    onClick={() => removeActivePythonOverlay(selectedId)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '6px 11px',
                      borderRadius: 6,
                      border: '1px solid rgba(16, 185, 129, 0.4)',
                      background: 'rgba(16, 185, 129, 0.14)',
                      color: '#10B981',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    <Eye size={13} />
                    <span>Plotted</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="py-run-script-btn"
                  disabled={isRunning}
                  onClick={() => void handleRun(true)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '6px 14px',
                    borderRadius: 6,
                    border: 'none',
                    background: palette.accent,
                    color: '#FFFFFF',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: isRunning ? 'wait' : 'pointer',
                  }}
                >
                  <Play size={13} />
                  <span>{isRunning ? 'Running...' : mode === 'backtest' ? 'Run & Backtest' : 'Run & Plot'}</span>
                </button>
              </div>
            </div>

            {showDocs && (
              <div
                data-testid="py-docs-panel"
                style={{
                  padding: '8px 14px',
                  borderBottom: `1px solid ${palette.border}`,
                  background: 'rgba(56, 189, 248, 0.08)',
                  fontSize: 11.5,
                  lineHeight: 1.5,
                  color: palette.text,
                }}
              >
                <strong>Inputs:</strong> <code>open, high, low, close, volume, delta, time</code> (NumPy arrays) ·{' '}
                <strong>TA:</strong>{' '}
                <code>ta.sma, ta.ema, ta.wma, ta.rsi, ta.macd, ta.bb, ta.atr, ta.vwap, ta.supertrend, ta.delta, ta.cvd, ta.crossover, ta.crossunder, ta.highest, ta.lowest, ta.stdev, ta.zscore</code>
                <br />
                <strong>Outputs:</strong>{' '}
                <code>plot(arr, name, color, width, style, overlay=True, plot_type="line"|"bar", up_color, down_color)</code> ·{' '}
                <code>signal(cond, label, side="BUY"|"SELL")</code> ·{' '}
                <code>backtest(long_entry, long_exit, short_entry, short_exit, stop_loss_pct, take_profit_pct)</code>
              </div>
            )}

            {/* Code Editor */}
            <div style={{ height: '42%', minHeight: 170, display: 'flex', flexDirection: 'column', borderBottom: `1px solid ${palette.border}` }}>
              <textarea
                data-testid="py-code-editor"
                value={code}
                spellCheck={false}
                onChange={(e) => setCode(e.target.value)}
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
                  padding: '12px 14px',
                  background: palette.editorBg,
                  color: palette.text,
                  fontFamily: 'ui-monospace, "JetBrains Mono", Consolas, monospace',
                  fontSize: 12.5,
                  lineHeight: 1.55,
                  boxSizing: 'border-box',
                }}
              />
            </div>

            {/* Bottom Results Pane */}
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 14px',
                  borderBottom: `1px solid ${palette.border}`,
                  background: palette.panel,
                }}
              >
                <div style={{ display: 'flex', gap: 6 }}>
                  {(
                    [
                      { id: 'summary', label: 'Backtest Summary & Equity' },
                      { id: 'trades', label: `Trades (${safeBtTrades.length})` },
                      { id: 'logs', label: `Console & Plots (${safePlots.length})` },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      data-testid={`py-result-tab-${t.id}`}
                      onClick={() => setResultTab(t.id)}
                      style={{
                        border: 'none',
                        padding: '4px 10px',
                        borderRadius: 5,
                        fontSize: 11.5,
                        cursor: 'pointer',
                        background: resultTab === t.id ? palette.accent : 'transparent',
                        color: resultTab === t.id ? '#FFFFFF' : palette.subText,
                      }}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <div style={{ fontSize: 11, color: palette.subText }}>
                  {statusMsg ??
                    (runResult?.ok
                      ? `Executed in ${runResult.elapsedMs ?? 0}ms · ${runResult.candleCount} bars${
                          runResult.startTimeSec && runResult.endTimeSec
                            ? ` (${formatShortDateUtc(runResult.startTimeSec)} → ${formatShortDateUtc(runResult.endTimeSec)})`
                            : ''
                        }`
                      : '')}
                </div>
              </div>

              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 14px' }}>
                {runResult && !runResult.ok && (
                  <div
                    data-testid="py-error-box"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 6,
                      background: 'rgba(242, 54, 69, 0.14)',
                      border: '1px solid rgba(242, 54, 69, 0.4)',
                      color: '#FB7185',
                      fontSize: 12,
                      fontFamily: 'ui-monospace, Consolas, monospace',
                      marginBottom: 10,
                    }}
                  >
                    {runResult.error || 'Script execution failed.'}
                  </div>
                )}

                {!runResult ? (
                  <div style={{ padding: 24, textAlign: 'center', color: palette.subText, fontSize: 12.5 }}>
                    Click <strong>{mode === 'backtest' ? 'Run & Backtest' : 'Run & Plot'}</strong> (or press{' '}
                    <code>Ctrl + Enter</code>) to evaluate your Python script on <strong>{selectedSymbol}</strong>.
                  </div>
                ) : resultTab === 'summary' ? (
                  bt ? (
                    <div data-testid="py-backtest-summary" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(110px, 1fr))', gap: 8 }}>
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
                            label: 'Avg Hold / Expectancy',
                            val: `${bt.metrics.avgHoldBars} bars · $${bt.metrics.expectancy}`,
                            color: palette.text,
                          },
                        ].map((k) => (
                          <div
                            key={k.label}
                            style={{
                              padding: '8px 10px',
                              borderRadius: 7,
                              border: `1px solid ${palette.border}`,
                              background: palette.card,
                            }}
                          >
                            <div style={{ fontSize: 10.5, color: palette.subText }}>{k.label}</div>
                            <div style={{ fontSize: 13, fontWeight: 600, color: k.color, marginTop: 3 }}>{k.val}</div>
                          </div>
                        ))}
                      </div>

                      {equitySvgData && (
                        <div
                          style={{
                            borderRadius: 8,
                            border: `1px solid ${palette.border}`,
                            background: palette.editorBg,
                            padding: 10,
                          }}
                        >
                          <div style={{ fontSize: 11, color: palette.subText, marginBottom: 4 }}>
                            Simulated Equity Curve (${bt.metrics.initialCapital.toLocaleString()} → ${bt.metrics.finalEquity.toLocaleString()})
                          </div>
                          <svg
                            viewBox={`0 0 ${equitySvgData.width} ${equitySvgData.height}`}
                            style={{ width: '100%', height: 130, display: 'block' }}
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
                      )}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12.5, color: palette.subText }}>
                      Indicator executed cleanly ({safePlots.length} plot series, {safeMarkers.length} signal markers).
                      Switch mode to <strong>Backtester</strong> and call <code>backtest(...)</code> to see P&amp;L and equity curve metrics.
                    </div>
                  )
                ) : resultTab === 'trades' ? (
                  bt && safeBtTrades.length > 0 ? (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr style={{ textAlign: 'left', color: palette.subText, borderBottom: `1px solid ${palette.border}` }}>
                          <th style={{ padding: '6px 8px' }}>#</th>
                          <th style={{ padding: '6px 8px' }}>Side</th>
                          <th style={{ padding: '6px 8px' }}>Entry Price</th>
                          <th style={{ padding: '6px 8px' }}>Exit Price</th>
                          <th style={{ padding: '6px 8px' }}>P&amp;L</th>
                          <th style={{ padding: '6px 8px' }}>Return %</th>
                          <th style={{ padding: '6px 8px' }}>Reason</th>
                          <th style={{ padding: '6px 8px' }}>Bars</th>
                        </tr>
                      </thead>
                      <tbody>
                        {safeBtTrades.map((tr) => (
                          <tr key={tr.id} style={{ borderBottom: `1px solid ${palette.border}` }}>
                            <td style={{ padding: '6px 8px' }}>{tr.id}</td>
                            <td style={{ padding: '6px 8px', color: tr.side === 'LONG' ? '#10B981' : '#F23645', fontWeight: 600 }}>
                              {tr.side}
                            </td>
                            <td style={{ padding: '6px 8px' }}>{tr.entryPrice}</td>
                            <td style={{ padding: '6px 8px' }}>{tr.exitPrice}</td>
                            <td style={{ padding: '6px 8px', color: tr.pnl >= 0 ? '#10B981' : '#F23645', fontWeight: 600 }}>
                              {tr.pnl >= 0 ? '+' : ''}{tr.pnl}
                            </td>
                            <td style={{ padding: '6px 8px', color: tr.pnlPct >= 0 ? '#10B981' : '#F23645' }}>
                              {tr.pnlPct >= 0 ? '+' : ''}{tr.pnlPct}%
                            </td>
                            <td style={{ padding: '6px 8px', color: palette.subText }}>{tr.exitReason}</td>
                            <td style={{ padding: '6px 8px' }}>{tr.barsHeld}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div style={{ color: palette.subText, fontSize: 12 }}>No closed trades in this backtest run.</div>
                  )
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
                    <div style={{ color: palette.subText }}>
                      Plotted Series: {safePlots.map((p) => `${p.name} (${Array.isArray(p.data) ? p.data.length : 0} pts)`).join(', ') || 'None'}
                    </div>
                    {safeLogs.length > 0 ? (
                      <pre
                        style={{
                          margin: 0,
                          padding: 10,
                          borderRadius: 6,
                          background: palette.editorBg,
                          border: `1px solid ${palette.border}`,
                          color: '#38BDF8',
                          fontFamily: 'ui-monospace, Consolas, monospace',
                          fontSize: 11.5,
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
          </div>
        </div>
      </div>
  );

  if (embedded) {
    return studioBody;
  }

  return (
    <div
      data-testid="python-studio-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Python Custom Indicator & Strategy Backtester"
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
