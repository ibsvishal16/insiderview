import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bell,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Copy,
  Cpu,
  Database,
  FileBarChart2,
  Loader2,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Square,
  TrendingUp,
  Wrench,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { historicalDataManager } from '../../services/historical-data-manager';
import {
  QUANT_AVAILABLE_CRITERIA,
  formatGateHeadline,
  getDefaultCriteriaGates,
  parseQuantGoal,
  runQuantAgentSession,
  type QuantAgentRunReport,
  type QuantCandidateResult,
  type QuantCriterionGate,
  type QuantCriterionMetric,
  type QuantDirectionBias,
  type QuantLlmPromptFn,
  type QuantProgressSnapshot,
  type QuantSearchDepth,
  type QuantStrategyFamily,
} from '../../services/quant-agent-engine';
import { useAppStore } from '../../store/useAppStore';
import type { CanonicalCandle, Timeframe } from '../../types/market';
import {
  QuantGauntletVisualizer,
  QuantScoreRing,
  ScoreByAttemptChart,
  UnseenDataSplitSlider,
} from './QuantGauntletCanvas';
import { QuantAutoAlertModal, QuantReportModal } from './QuantReportModal';

export interface QuantAgentPalette {
  bg: string;
  panel: string;
  panelAlt: string;
  border: string;
  text: string;
  subText: string;
  accent: string;
  codeBg: string;
  pillBg: string;
  inputBorder: string;
}

export interface QuantPendingHandoff {
  nonce: number;
  prompt?: string;
  customCode?: string;
  family?: QuantStrategyFamily;
  autoRun?: boolean;
  /** Opens the 3-step Quant 2.0 Pre-Loop Planning Wizard with auto-parsed criteria gates */
  openWizard?: boolean;
}

interface QuantAgentPanelProps {
  isLight: boolean;
  palette: QuantAgentPalette;
  selectedSymbol: string;
  selectedInstrumentId: string;
  activeTimeframe: string;
  hasApiKey: boolean;
  apiModeEnabled: boolean;
  getFreshCandles: () => CanonicalCandle[];
  callLlm?: QuantLlmPromptFn;
  pendingHandoff?: QuantPendingHandoff | null;
  onConsumeHandoff?: () => void;
  onShowToast: (msg: string) => void;
}

const QUANT_PRESETS: Array<{
  label: string;
  prompt: string;
  family: QuantStrategyFamily;
}> = [
  {
    label: 'Auto-Discover',
    prompt: 'Trend & breakout strategy, profit factor 1.5+, drawdown under 20%',
    family: 'auto_discover',
  },
  {
    label: 'Volatility Squeeze',
    prompt: 'Volatility squeeze breakout strategy, profit factor 1.5+, drawdown under 18%',
    family: 'volatility_squeeze',
  },
  {
    label: 'Supertrend + Delta',
    prompt: 'Supertrend trend strategy with orderflow delta filter, PF > 1.5, DD < 20%',
    family: 'supertrend',
  },
  {
    label: 'Donchian Breakout',
    prompt: 'Donchian channel breakout with trailing stop, profit factor 1.5+, DD < 20%',
    family: 'donchian_breakout',
  },
  {
    label: 'Orderflow Delta',
    prompt: 'Institutional orderflow delta impulse + volume expansion strategy, PF > 1.4',
    family: 'delta_orderflow',
  },
];

const FAMILY_OPTIONS: Array<{ value: QuantStrategyFamily; label: string }> = [
  { value: 'auto_discover', label: 'Auto (All 9 Families)' },
  { value: 'ema_cross', label: 'Trend Following (EMA)' },
  { value: 'volatility_squeeze', label: 'Volatility Squeeze' },
  { value: 'donchian_breakout', label: 'Donchian Breakout' },
  { value: 'supertrend', label: 'Supertrend' },
  { value: 'rsi_pullback', label: 'RSI Pullback' },
  { value: 'bollinger_breakout', label: 'Bollinger Bands' },
  { value: 'vwap_reversion', label: 'VWAP + EMA' },
  { value: 'macd_momentum', label: 'MACD Momentum' },
  { value: 'delta_orderflow', label: 'Orderflow Delta' },
  { value: 'custom_script', label: 'Fix & Optimize Code' },
];

function formatShortDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

const EquityCurveSparkline: React.FC<{
  candidate: QuantCandidateResult;
  startMs: number;
  endMs: number;
  isLight: boolean;
}> = ({ candidate, startMs, endMs, isLight }) => {
  const curve = candidate.runResult.backtest?.equityCurve || [];
  if (curve.length < 2) return null;

  const width = 340;
  const height = 82;
  const padX = 4;
  const padY = 8;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  let minEq = Infinity;
  let maxEq = -Infinity;
  for (const pt of curve) {
    if (pt.equity < minEq) minEq = pt.equity;
    if (pt.equity > maxEq) maxEq = pt.equity;
  }
  const span = Math.max(1e-6, maxEq - minEq);
  const startEq = curve[0].equity;
  const endEq = curve[curve.length - 1].equity;
  const isUp = endEq >= startEq;
  const strokeColor = isUp ? '#10B981' : '#F43F5E';

  const maxPts = 130;
  const step = curve.length > maxPts ? (curve.length - 1) / (maxPts - 1) : 1;
  const sampleCount = curve.length > maxPts ? maxPts : curve.length;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const idx = Math.min(curve.length - 1, Math.round(i * step));
    const x = padX + (i / Math.max(1, sampleCount - 1)) * innerW;
    const y = padY + innerH - ((curve[idx].equity - minEq) / span) * innerH;
    pts.push({ x, y });
  }

  const splitFrac = candidate.split.enabled ? (100 - candidate.split.unseenPct) / 100 : 1;
  const splitX = candidate.split.enabled ? padX + innerW * splitFrac : null;
  const trainPts = splitX !== null ? pts.filter((p) => p.x <= splitX + 1.5) : pts;
  const unseenPts = splitX !== null ? pts.filter((p) => p.x >= splitX - 1.5) : [];

  const toLine = (arr: Array<{ x: number; y: number }>) =>
    arr.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const fullLineD = toLine(pts);
  const areaD = `${fullLineD} L${pts[pts.length - 1].x.toFixed(1)},${(padY + innerH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padY + innerH).toFixed(1)} Z`;
  const gradId = `q2eq-${candidate.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 10,
          color: isLight ? '#475569' : '#94A3B8',
        }}
      >
        <span>Backtest data</span>
        {candidate.split.enabled && (
          <span style={{ color: '#38BDF8', fontWeight: 600 }}>
            Unseen data {candidate.split.unseenPct}%
          </span>
        )}
      </div>
      <svg
        data-testid="quant-equity-sparkline"
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 82, display: 'block', borderRadius: 6 }}
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {splitX !== null && (
          <rect
            x={splitX}
            y={0}
            width={width - splitX}
            height={height}
            fill={isLight ? 'rgba(56, 189, 248, 0.09)' : 'rgba(56, 189, 248, 0.08)'}
          />
        )}
        <path d={areaD} fill={`url(#${gradId})`} />
        {trainPts.length >= 2 && (
          <path d={toLine(trainPts)} fill="none" stroke={strokeColor} strokeWidth="1.8" strokeLinejoin="round" />
        )}
        {unseenPts.length >= 2 && (
          <path
            d={toLine(unseenPts)}
            fill="none"
            stroke={strokeColor}
            strokeWidth="1.8"
            strokeDasharray="3.5 2.5"
            strokeLinejoin="round"
          />
        )}
        {splitX !== null && (
          <line
            x1={splitX}
            y1={2}
            x2={splitX}
            y2={height - 2}
            stroke="#38BDF8"
            strokeWidth="1"
            strokeDasharray="3 3"
            opacity="0.7"
          />
        )}
      </svg>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 9.5,
          color: isLight ? '#64748B' : '#64748B',
        }}
      >
        <span>{formatShortDate(startMs)}</span>
        {candidate.split.enabled && <span>{formatShortDate(candidate.split.splitTimeMs)}</span>}
        <span>{formatShortDate(endMs)}</span>
      </div>
    </div>
  );
};

export const QuantAgentPanel: React.FC<QuantAgentPanelProps> = ({
  isLight,
  palette,
  selectedSymbol,
  selectedInstrumentId,
  activeTimeframe,
  hasApiKey,
  apiModeEnabled,
  getFreshCandles,
  callLlm,
  pendingHandoff,
  onConsumeHandoff,
  onShowToast,
}) => {
  const openPythonStudioWithDraft = useAppStore((s) => s.openPythonStudioWithDraft);
  const upsertCustomScript = useAppStore((s) => s.upsertCustomScript);
  const setActivePythonOverlay = useAppStore((s) => s.setActivePythonOverlay);
  const removeActivePythonOverlay = useAppStore((s) => s.removeActivePythonOverlay);
  const activePythonOverlays = useAppStore((s) => s.activePythonOverlays);
  const liveCandleCount = useAppStore((s) => (Array.isArray(s.candles) ? s.candles.length : 0));

  // Composer & Planning State
  const [goalPrompt, setGoalPrompt] = useState(
    `${selectedSymbol} ${activeTimeframe} trend strategy, profit factor 1.5+, drawdown under 20%`,
  );
  const [family, setFamily] = useState<QuantStrategyFamily>('auto_discover');
  const [direction, setDirection] = useState<QuantDirectionBias>('both');
  const [unseenPct, setUnseenPct] = useState<number>(30);
  const [gates, setGates] = useState<[QuantCriterionGate, QuantCriterionGate]>(() =>
    getDefaultCriteriaGates(),
  );
  const [depth, setDepth] = useState<QuantSearchDepth>('standard');
  const [useAiSeed, setUseAiSeed] = useState<boolean>(Boolean(hasApiKey && apiModeEnabled));
  const [customCode, setCustomCode] = useState<string>('');
  const [showCustomCodeBox, setShowCustomCodeBox] = useState<boolean>(false);

  // Quant 2.0 Interactive 3-Step Pre-Loop Wizard ('closed' | 1 | 2 | 3)
  const [wizardStep, setWizardStep] = useState<0 | 1 | 2 | 3>(0);

  // Results & View Mode State
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [hydratingHistory, setHydratingHistory] = useState<boolean>(false);
  const [progress, setProgress] = useState<QuantProgressSnapshot | null>(null);
  const [report, setReport] = useState<QuantAgentRunReport | null>(null);
  const [loopViewMode, setLoopViewMode] = useState<'loop' | 'plan'>('loop');
  const [resultSubTab, setResultSubTab] = useState<'strategies' | 'score_by_attempt'>('strategies');
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [showCodePreview, setShowCodePreview] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [plottedScriptMap, setPlottedScriptMap] = useState<Record<string, string>>({});

  // Full Report & Auto-Alert Modals
  const [reportModalCandidate, setReportModalCandidate] = useState<QuantCandidateResult | null>(null);
  const [alertModalCandidate, setAlertModalCandidate] = useState<QuantCandidateResult | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef<number>(0);
  const isRunningRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const stopRequestedRef = useRef<boolean>(false);
  const userCustomizedPlanRef = useRef<boolean>(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHandoffNonceRef = useRef<number | null>(null);

  const canUseGeminiApi = Boolean(hasApiKey && apiModeEnabled && callLlm);

  useEffect(() => {
    setUseAiSeed(canUseGeminiApi);
  }, [canUseGeminiApi]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      isRunningRef.current = false;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const prevCtxRef = useRef(`${selectedInstrumentId}::${activeTimeframe}`);
  useEffect(() => {
    const key = `${selectedInstrumentId}::${activeTimeframe}`;
    if (prevCtxRef.current === key) return;
    prevCtxRef.current = key;
    runSeqRef.current += 1;
    stopRequestedRef.current = false;
    userCustomizedPlanRef.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    isRunningRef.current = false;
    setIsRunning(false);
    setProgress(null);
    setReport(null);
    setSelectedCandidateId(null);
    setReportModalCandidate(null);
    setAlertModalCandidate(null);
    setGoalPrompt(
      `${selectedSymbol} ${activeTimeframe} trend strategy, profit factor 1.5+, drawdown under 20%`,
    );
  }, [selectedInstrumentId, selectedSymbol, activeTimeframe]);

  const freshCandlesNow = useMemo(
    () => getFreshCandles(),
    // Re-read candles only when chart context, bar count, wizard step, or run report changes (not every keystroke)
    [getFreshCandles, liveCandleCount, selectedInstrumentId, selectedSymbol, activeTimeframe, wizardStep, report],
  );
  const currentBarCount = Math.max(freshCandlesNow.length, liveCandleCount);
  const lastClosePrice = freshCandlesNow[freshCandlesNow.length - 1]?.close ?? 0;

  const handleLoadDeeperHistory = useCallback(async () => {
    const targetId = selectedInstrumentId || selectedSymbol;
    if (!targetId || hydratingHistory) return;
    const ctxKey = `${selectedInstrumentId}::${activeTimeframe}`;
    setHydratingHistory(true);
    try {
      let loadedCount = getFreshCandles().length;
      for (let page = 0; page < 2; page += 1) {
        const pageRes = await historicalDataManager.loadOlderPage({
          instrumentId: selectedInstrumentId || undefined,
          symbol: selectedSymbol,
          timeframe: activeTimeframe as Timeframe,
        });
        if (!mountedRef.current || prevCtxRef.current !== ctxKey) return;
        if (!pageRes || pageRes.addedCount <= 0) break;
        loadedCount = pageRes.candles.length;
        if (loadedCount >= 1200) break;
      }
      if (mountedRef.current && prevCtxRef.current === ctxKey) {
        onShowToast(`Hydrated ${loadedCount} bars for ${selectedSymbol} (${activeTimeframe})`);
      }
    } catch {
      if (mountedRef.current && prevCtxRef.current === ctxKey) {
        onShowToast(`Using ${getFreshCandles().length} loaded bars for ${selectedSymbol}`);
      }
    } finally {
      if (mountedRef.current && prevCtxRef.current === ctxKey) {
        setHydratingHistory(false);
      }
    }
  }, [activeTimeframe, getFreshCandles, hydratingHistory, onShowToast, selectedInstrumentId, selectedSymbol]);

  const handleOpenPlanWizard = useCallback(() => {
    const parsed = parseQuantGoal(goalPrompt, family === 'auto_discover' ? undefined : family);
    setDirection(parsed.direction);
    setGates(getDefaultCriteriaGates(parsed));
    userCustomizedPlanRef.current = true;
    setWizardStep(1);
    setLoopViewMode('plan');
  }, [family, goalPrompt]);

  const updateGate = useCallback((idx: 0 | 1, patch: Partial<QuantCriterionGate>) => {
    userCustomizedPlanRef.current = true;
    setGates((prev) => {
      const copy: [QuantCriterionGate, QuantCriterionGate] = [{ ...prev[0] }, { ...prev[1] }];
      copy[idx] = { ...copy[idx], ...patch };
      return copy;
    });
  }, []);

  const handleChangeGateMetric = useCallback((idx: 0 | 1, metric: QuantCriterionMetric) => {
    const spec = QUANT_AVAILABLE_CRITERIA.find((c) => c.metric === metric);
    if (!spec) return;
    updateGate(idx, {
      metric: spec.metric,
      label: spec.label,
      sublabel: spec.sublabel,
      operator: spec.defaultOperator,
      threshold: spec.defaultThreshold,
      unit: spec.unit,
    });
  }, [updateGate]);

  const executeQuantRun = useCallback(
    async (override?: {
      prompt?: string;
      family?: QuantStrategyFamily;
      customCode?: string;
    }) => {
      if (isRunningRef.current) return;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      const seq = ++runSeqRef.current;
      isRunningRef.current = true;
      stopRequestedRef.current = false;

      const activePrompt = (override?.prompt ?? goalPrompt).trim();
      const activeFamily = override?.family ?? family;
      const activeCustomCode = (override?.customCode ?? customCode).trim();

      // If user clicked Execute directly without customizing the 3-step Wizard, honor typed/preset goal targets!
      let effectiveDirection = direction;
      let effectiveGates = gates;
      if (!userCustomizedPlanRef.current || override?.prompt) {
        const parsedGoal = parseQuantGoal(
          activePrompt,
          activeFamily === 'auto_discover' ? undefined : activeFamily,
        );
        effectiveDirection = parsedGoal.direction;
        effectiveGates = getDefaultCriteriaGates(parsedGoal);
        setDirection(effectiveDirection);
        setGates(effectiveGates);
      }

      setWizardStep(0);
      setLoopViewMode('loop');
      setResultSubTab('strategies');
      setIsRunning(true);
      setReport(null);
      setSelectedCandidateId(null);
      setShowCodePreview(false);

      try {
        let freshCandles = getFreshCandles();
        const targetId = selectedInstrumentId || selectedSymbol;
        if (freshCandles.length > 0 && freshCandles.length < 350 && targetId) {
          try {
            const older = await historicalDataManager.loadOlderPage({
              instrumentId: selectedInstrumentId || undefined,
              symbol: selectedSymbol,
              timeframe: activeTimeframe as Timeframe,
            });
            if (older && older.addedCount > 0) {
              freshCandles = getFreshCandles();
            }
          } catch {
            // Proceed cleanly with loaded bars
          }
        }

        if (ac.signal.aborted || !mountedRef.current || runSeqRef.current !== seq) return;

        const result = await runQuantAgentSession({
          prompt: activePrompt,
          candles: freshCandles.map((c) => ({
            openTimeMs: c.openTimeMs,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume,
            ...(typeof c.buyVolume === 'number' ? { buyVolume: c.buyVolume } : {}),
            ...(typeof c.sellVolume === 'number' ? { sellVolume: c.sellVolume } : {}),
          })),
          symbol: selectedSymbol,
          timeframe: activeTimeframe,
          familyOverride: activeFamily,
          directionOverride: effectiveDirection,
          depth,
          unseenPct,
          criteriaGates: effectiveGates,
          customCode: activeCustomCode || undefined,
          useAiSeed: Boolean(useAiSeed && canUseGeminiApi),
          callLlm: useAiSeed && canUseGeminiApi ? callLlm : undefined,
          signal: ac.signal,
          onProgress: (snap) => {
            if (!ac.signal.aborted && mountedRef.current && runSeqRef.current === seq) {
              setProgress(snap);
            }
          },
        });

        // Discard results if unmounted or symbol/timeframe changed mid-run; keep partial report on explicit user Stop
        if (!mountedRef.current || runSeqRef.current !== seq) return;
        if (ac.signal.aborted && !stopRequestedRef.current) return;

        setReport(result);
        if (result.winner) {
          setSelectedCandidateId(result.winner.id);
        }
      } catch (err) {
        if (mountedRef.current && runSeqRef.current === seq) {
          onShowToast(err instanceof Error ? err.message : 'Quant 2.0 Backtest Loop failed');
        }
      } finally {
        if (abortRef.current === ac) {
          abortRef.current = null;
        }
        if (runSeqRef.current === seq) {
          isRunningRef.current = false;
          if (mountedRef.current) {
            setIsRunning(false);
          }
        }
      }
    },
    [
      activeTimeframe,
      callLlm,
      customCode,
      depth,
      direction,
      family,
      gates,
      getFreshCandles,
      goalPrompt,
      hasApiKey,
      onShowToast,
      selectedInstrumentId,
      selectedSymbol,
      unseenPct,
      useAiSeed,
    ],
  );

  // Consume external handoff from Chat code cards ("Optimize") or Chat Backtest Loop CTA
  useEffect(() => {
    if (!pendingHandoff) return;
    if (lastHandoffNonceRef.current === pendingHandoff.nonce) return;
    lastHandoffNonceRef.current = pendingHandoff.nonce;

    const nextPrompt =
      pendingHandoff.prompt || 'Self-heal and optimize risk-adjusted parameters for this strategy';
    const parsed = parseQuantGoal(
      nextPrompt,
      pendingHandoff.family === 'auto_discover' ? undefined : pendingHandoff.family,
    );
    const nextFamily =
      pendingHandoff.family || (pendingHandoff.customCode ? 'custom_script' : parsed.family);
    setGoalPrompt(nextPrompt);
    setFamily(nextFamily);
    setDirection(parsed.direction);
    setGates(getDefaultCriteriaGates(parsed));
    if (pendingHandoff.customCode) {
      setCustomCode(pendingHandoff.customCode);
      setShowCustomCodeBox(true);
    }
    onConsumeHandoff?.();
    if (pendingHandoff.openWizard) {
      setReport(null);
      setLoopViewMode('plan');
      setWizardStep(1);
    } else if (pendingHandoff.autoRun) {
      void executeQuantRun({
        prompt: nextPrompt,
        family: nextFamily,
        customCode: pendingHandoff.customCode,
      });
    }
  }, [executeQuantRun, onConsumeHandoff, pendingHandoff]);

  const handleStopRun = useCallback(() => {
    stopRequestedRef.current = true;
    abortRef.current?.abort();
    onShowToast('Stopping Backtest Loop after current attempt...');
  }, [onShowToast]);

  const showcaseList = useMemo(() => {
    if (!report) return [];
    return report.passingStrategies.length > 0 ? report.passingStrategies : report.leaderboard;
  }, [report]);

  const activeCandidate: QuantCandidateResult | null = useMemo(() => {
    if (!report) return null;
    if (selectedCandidateId) {
      const fromShow = showcaseList.find((c) => c.id === selectedCandidateId);
      if (fromShow) return fromShow;
      const fromBoard = report.leaderboard.find((c) => c.id === selectedCandidateId);
      if (fromBoard) return fromBoard;
    }
    return showcaseList[0] ?? report.winner;
  }, [report, selectedCandidateId, showcaseList]);

  const activeShowcaseIndex = useMemo(() => {
    if (!activeCandidate || showcaseList.length === 0) return 0;
    const idx = showcaseList.findIndex((c) => c.id === activeCandidate.id);
    return idx >= 0 ? idx : 0;
  }, [activeCandidate, showcaseList]);

  const handlePlotOnChart = useCallback(
    (candidate: QuantCandidateResult) => {
      const scriptName = `Quant · ${candidate.name} (${selectedSymbol})`;
      const saved = upsertCustomScript({
        name: scriptName,
        mode: 'backtest',
        overlay: true,
        description: `Quant 2.0 [${candidate.score0to100}/100] · PF ${candidate.metrics.profitFactor.toFixed(2)} · Win ${candidate.metrics.winRatePct.toFixed(1)}% · DD ${candidate.metrics.maxDrawdownPct.toFixed(1)}%`,
        code: candidate.code,
        builtin: false,
      });
      setActivePythonOverlay(
        saved.id,
        saved.name,
        candidate.runResult.plots,
        candidate.runResult.markers,
      );
      setPlottedScriptMap((prev) => ({ ...prev, [candidate.id]: saved.id }));
      void backendClient
        .savePythonScript({
          id: saved.id,
          name: saved.name,
          mode: 'backtest',
          description: saved.description,
          code: saved.code,
        })
        .catch(() => {});
      onShowToast(`Added "${candidate.name}" (${candidate.runResult.markers.length} signals) to ${selectedSymbol}`);
    },
    [onShowToast, selectedSymbol, setActivePythonOverlay, upsertCustomScript],
  );

  const handleRemoveFromChart = useCallback(
    (candidate: QuantCandidateResult) => {
      const scriptId = plottedScriptMap[candidate.id];
      if (!scriptId) return;
      removeActivePythonOverlay(scriptId);
      setPlottedScriptMap((prev) => {
        const copy = { ...prev };
        delete copy[candidate.id];
        return copy;
      });
      onShowToast(`Removed "${candidate.name}" from chart`);
    },
    [onShowToast, plottedScriptMap, removeActivePythonOverlay],
  );

  const handleCopyCode = useCallback(
    (candidate: QuantCandidateResult) => {
      try {
        void navigator.clipboard?.writeText(candidate.code)?.catch(() => undefined);
      } catch {
        // Ignore headless clipboard restriction
      }
      setCopiedId(candidate.id);
      onShowToast('Strategy Python code copied');
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) {
          setCopiedId((cur) => (cur === candidate.id ? null : cur));
        }
      }, 1500);
    },
    [onShowToast],
  );

  const isCandidatePlotted = useCallback(
    (candidate: QuantCandidateResult): boolean => {
      const scriptId = plottedScriptMap[candidate.id];
      if (!scriptId) return false;
      return Array.isArray(activePythonOverlays) && activePythonOverlays.some((o) => o.scriptId === scriptId);
    },
    [activePythonOverlays, plottedScriptMap],
  );

  const selectStyle: React.CSSProperties = {
    padding: '5px 7px',
    borderRadius: 6,
    border: `1px solid ${palette.border}`,
    backgroundColor: palette.panel,
    color: palette.text,
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, Ubuntu, sans-serif",
    fontSize: 12,
    fontWeight: 400,
    outline: 'none',
    minWidth: 0,
  };

  return (
    <div
      data-testid="quant-agent-panel"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflowY: 'auto',
        padding: '10px 12px 14px',
        gap: 10,
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, Ubuntu, sans-serif",
        fontSize: 13,
        fontWeight: 400,
        lineHeight: '18px',
        WebkitFontSmoothing: 'antialiased',
        MozOsxFontSmoothing: 'grayscale',
      }}
    >
      {/* Top Status Strip: Symbol · Bars · Plan/Loop Switcher · Deeper Bars */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '6px 9px',
          borderRadius: 8,
          backgroundColor: palette.panelAlt,
          border: `1px solid ${palette.border}`,
          fontSize: 12.5,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
          <Cpu size={13} color="#38BDF8" style={{ flexShrink: 0 }} />
          <span style={{ fontWeight: 600, color: palette.text, whiteSpace: 'nowrap' }}>
            {selectedSymbol} · {activeTimeframe}
          </span>
          <span style={{ color: palette.subText, fontSize: 11.5, fontWeight: 400 }}>({currentBarCount}b)</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          {report && !isRunning && (
            <div
              style={{
                display: 'inline-flex',
                padding: 2,
                borderRadius: 6,
                backgroundColor: palette.panel,
                border: `1px solid ${palette.border}`,
              }}
            >
              {(['plan', 'loop'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  data-testid={`quant-mode-${m}-btn`}
                  onClick={() => setLoopViewMode(m)}
                  style={{
                    padding: '2px 7px',
                    borderRadius: 4,
                    border: 'none',
                    fontSize: 11.5,
                    fontWeight: loopViewMode === m ? 600 : 400,
                    cursor: 'pointer',
                    backgroundColor: loopViewMode === m ? palette.accent : 'transparent',
                    color: loopViewMode === m ? '#FFFFFF' : palette.subText,
                  }}
                >
                  {m === 'plan' ? 'Plan' : 'Loop'}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            data-testid="quant-load-deeper-btn"
            disabled={hydratingHistory || isRunning}
            onClick={() => void handleLoadDeeperHistory()}
            title="Load extra historical pages for stronger Unseen OOS proof"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 7px',
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              backgroundColor: palette.panel,
              color: '#38BDF8',
              fontSize: 11.5,
              fontWeight: 400,
              cursor: hydratingHistory || isRunning ? 'wait' : 'pointer',
            }}
          >
            {hydratingHistory ? <Loader2 size={10} className="animate-spin" /> : <Database size={10} />}
            <span>{hydratingHistory ? 'Loading...' : 'Deeper'}</span>
          </button>
        </div>
      </div>

      {/* Quant 2.0 "Backtest loop" Composer Box (shown when idle or in 'plan' view) */}
      {(!report || loopViewMode === 'plan') && !isRunning && (
        <div
          style={{
            borderRadius: 11,
            border: `1px solid ${palette.inputBorder}`,
            backgroundColor: palette.panel,
            padding: '10px 10px 9px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {/* Backtest loop Cyan Pill + Custom Seed Toggle */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '2px 8px',
                borderRadius: 6,
                backgroundColor: 'rgba(56, 189, 248, 0.14)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                color: '#38BDF8',
                fontSize: 10.5,
                fontWeight: 700,
              }}
            >
              <RefreshCw size={10} />
              <span>Backtest loop</span>
            </span>

            <button
              type="button"
              data-testid="quant-toggle-custom-code-btn"
              onClick={() => {
                const next = !showCustomCodeBox;
                setShowCustomCodeBox(next);
                if (next && !customCode.trim()) setFamily('custom_script');
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                border: 'none',
                background: 'transparent',
                color: showCustomCodeBox ? '#A78BFA' : palette.subText,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              <Wrench size={10} />
              <span>{showCustomCodeBox ? 'Hide Seed Code' : 'Fix Custom Code'}</span>
            </button>
          </div>

          <textarea
            data-testid="quant-goal-input"
            rows={2}
            value={goalPrompt}
            onChange={(e) => {
              userCustomizedPlanRef.current = false;
              setGoalPrompt(e.target.value);
            }}
            placeholder="e.g. BTC 1h trend strategy, profit factor 1.5+, drawdown under 20%"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              resize: 'none',
              border: 'none',
              background: 'transparent',
              color: palette.text,
              fontSize: 12.5,
              lineHeight: 1.4,
              outline: 'none',
              fontFamily: 'inherit',
            }}
          />

          {showCustomCodeBox && (
            <textarea
              data-testid="quant-custom-code-input"
              rows={4}
              value={customCode}
              onChange={(e) => setCustomCode(e.target.value)}
              placeholder="Paste Python-DSL strategy code to auto-debug & optimize..."
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '7px 8px',
                borderRadius: 7,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.codeBg,
                color: '#E2E8F0',
                fontSize: 11,
                lineHeight: 1.4,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                outline: 'none',
              }}
            />
          )}

          {/* Quick Strategy Presets */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {QUANT_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  const parsed = parseQuantGoal(
                    preset.prompt,
                    preset.family === 'auto_discover' ? undefined : preset.family,
                  );
                  userCustomizedPlanRef.current = false;
                  setGoalPrompt(preset.prompt);
                  setFamily(preset.family);
                  setDirection(parsed.direction);
                  setGates(getDefaultCriteriaGates(parsed));
                }}
                style={{
                  padding: '3px 8px',
                  borderRadius: 999,
                  border: `1px solid ${family === preset.family ? '#38BDF8' : palette.border}`,
                  backgroundColor: family === preset.family ? 'rgba(56, 189, 248, 0.14)' : palette.pillBg,
                  color: family === preset.family ? '#38BDF8' : palette.subText,
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {/* Compact Selectors Row */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <select
              data-testid="quant-family-select"
              value={family}
              onChange={(e) => {
                const next = e.target.value as QuantStrategyFamily;
                setFamily(next);
                if (next === 'custom_script') setShowCustomCodeBox(true);
              }}
              style={selectStyle}
            >
              {FAMILY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              data-testid="quant-depth-select"
              value={depth}
              onChange={(e) => setDepth(e.target.value as QuantSearchDepth)}
              style={selectStyle}
            >
              <option value="fast">Fast (24 attempts)</option>
              <option value="standard">Standard (44 attempts)</option>
              <option value="deep">Deep (76 attempts)</option>
            </select>
          </div>

          {/* Active Plan Summary Chips + Action Buttons */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 10, color: palette.subText }}>
            <span style={{ padding: '2px 6px', borderRadius: 5, backgroundColor: palette.panelAlt, border: `1px solid ${palette.border}` }}>
              {direction === 'both' ? 'Long & Short' : direction === 'long_only' ? 'Long Only' : 'Short Only'}
            </span>
            <span style={{ padding: '2px 6px', borderRadius: 5, backgroundColor: palette.panelAlt, border: `1px solid ${palette.border}`, color: '#38BDF8' }}>
              Unseen {unseenPct}%
            </span>
            <span style={{ padding: '2px 6px', borderRadius: 5, backgroundColor: palette.panelAlt, border: `1px solid ${palette.border}` }}>
              {formatGateHeadline(gates[0])}
            </span>
            <span style={{ padding: '2px 6px', borderRadius: 5, backgroundColor: palette.panelAlt, border: `1px solid ${palette.border}` }}>
              {formatGateHeadline(gates[1])}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <button
              type="button"
              data-testid="quant-open-wizard-btn"
              onClick={handleOpenPlanWizard}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 10px',
                borderRadius: 8,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panelAlt,
                color: palette.text,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <SlidersHorizontal size={11} color="#38BDF8" />
              <span>Configure Plan (3 Steps)</span>
            </button>

            <button
              type="button"
              data-testid="quant-run-btn"
              onClick={() => void executeQuantRun()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 14px',
                borderRadius: 8,
                border: 'none',
                backgroundColor: isLight ? '#0F172A' : '#F8FAFC',
                color: isLight ? '#FFFFFF' : '#0F172A',
                fontSize: 11.5,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              <Play size={11} fill="currentColor" />
              <span>Execute</span>
            </button>
          </div>
        </div>
      )}

      {/* QUANT 2.0 INTERACTIVE 3-STEP PRE-LOOP WIZARD ("A few questions before the plan · 1 of 3 -> 3 of 3") */}
      {wizardStep > 0 && !isRunning && (
        <div
          data-testid="quant-wizard-card"
          style={{
            borderRadius: 12,
            border: '1px solid rgba(56, 189, 248, 0.35)',
            backgroundColor: palette.panel,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {/* Wizard Header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: palette.subText }}>
            <span style={{ fontWeight: 600 }}>A few questions before the plan</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              {[1, 2, 3].map((s) => (
                <span
                  key={s}
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 99,
                    backgroundColor: s <= wizardStep ? '#38BDF8' : palette.border,
                  }}
                />
              ))}
              <span style={{ fontWeight: 700, color: palette.text, marginLeft: 3 }}>{wizardStep} of 3</span>
            </div>
          </div>

          {/* Step 1 of 3: Which way should it trade? */}
          {wizardStep === 1 && (
            <div data-testid="quant-wizard-step-1" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: palette.text }}>
                Which way should it trade?
              </div>
              {(
                [
                  { key: 'A', val: 'both', label: 'Long and short', recommended: true },
                  { key: 'B', val: 'long_only', label: 'Long only', recommended: false },
                  { key: 'C', val: 'short_only', label: 'Short only', recommended: false },
                ] as const
              ).map((opt) => {
                const active = direction === opt.val;
                return (
                  <button
                    key={opt.val}
                    type="button"
                    data-testid={`quant-dir-opt-${opt.val}`}
                    onClick={() => setDirection(opt.val)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: `1px solid ${active ? '#38BDF8' : palette.border}`,
                      backgroundColor: active ? 'rgba(56, 189, 248, 0.12)' : palette.panelAlt,
                      color: palette.text,
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: 5,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 11,
                          fontWeight: 800,
                          backgroundColor: active ? '#F8FAFC' : palette.panel,
                          color: active ? '#0F172A' : palette.subText,
                        }}
                      >
                        {opt.key}
                      </span>
                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>{opt.label}</span>
                    </div>
                    {opt.recommended && (
                      <span
                        style={{
                          fontSize: 10,
                          padding: '2px 7px',
                          borderRadius: 5,
                          backgroundColor: palette.panel,
                          color: palette.subText,
                          fontWeight: 600,
                        }}
                      >
                        Recommended
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Step 2 of 3: How much data should it never see? (Interactive Drag Slider!) */}
          {wizardStep === 2 && (
            <div data-testid="quant-wizard-step-2" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: palette.text }}>
                How much data should it never see?
              </div>
              <UnseenDataSplitSlider
                candles={freshCandlesNow}
                unseenPct={unseenPct}
                onChangeUnseenPct={setUnseenPct}
                isLight={isLight}
              />
            </div>
          )}

          {/* Step 3 of 3: Criteria Gates & Execute */}
          {wizardStep === 3 && (
            <div data-testid="quant-wizard-step-3" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: palette.text }}>
                Set pass criteria gates
              </div>
              {([0, 1] as const).map((idx) => {
                const g = gates[idx];
                const spec = QUANT_AVAILABLE_CRITERIA.find((c) => c.metric === g.metric);
                return (
                  <div
                    key={g.id}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 48px 72px',
                      gap: 6,
                      alignItems: 'center',
                    }}
                  >
                    <select
                      data-testid={`quant-gate-metric-${idx}`}
                      value={g.metric}
                      onChange={(e) => handleChangeGateMetric(idx, e.target.value as QuantCriterionMetric)}
                      style={selectStyle}
                    >
                      {QUANT_AVAILABLE_CRITERIA.map((c) => (
                        <option key={c.metric} value={c.metric}>
                          Gate {idx + 2}: {c.sublabel}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => updateGate(idx, { operator: g.operator === '>=' ? '<=' : '>=' })}
                      style={{
                        ...selectStyle,
                        fontWeight: 800,
                        textAlign: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      {g.operator === '>=' ? '≥' : '≤'}
                    </button>
                    <input
                      type="number"
                      data-testid={`quant-gate-threshold-${idx}`}
                      value={g.threshold}
                      min={spec?.min ?? 0}
                      max={spec?.max ?? 100}
                      step={spec?.step ?? 0.1}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === '') return;
                        const num = Number(raw);
                        if (!Number.isFinite(num)) return;
                        const lo = spec?.min ?? 0;
                        const hi = spec?.max ?? 100;
                        updateGate(idx, { threshold: Math.max(lo, Math.min(hi, num)) });
                      }}
                      style={selectStyle}
                    />
                  </div>
                );
              })}

              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11,
                  color: canUseGeminiApi ? palette.text : palette.subText,
                }}
              >
                <input
                  type="checkbox"
                  checked={useAiSeed && canUseGeminiApi}
                  disabled={!canUseGeminiApi}
                  onChange={(e) => setUseAiSeed(e.target.checked)}
                  style={{ accentColor: '#38BDF8' }}
                />
                <Sparkles size={11} color={canUseGeminiApi ? '#38BDF8' : palette.subText} />
                <span>
                  {canUseGeminiApi
                    ? 'Include Gemini AI Seed + Auto-Repair'
                    : '100% Free Local Engine (0ms)'}
                </span>
              </label>
            </div>
          )}

          {/* Wizard Footer */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {wizardStep > 1 && (
                <button
                  type="button"
                  onClick={() => setWizardStep((s) => (s > 1 ? ((s - 1) as 1 | 2) : 1))}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    border: 'none',
                    background: 'transparent',
                    color: palette.subText,
                    fontSize: 11.5,
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  <ArrowLeft size={12} />
                  <span>Back</span>
                </button>
              )}
              <button
                type="button"
                data-testid="quant-wizard-skip-btn"
                onClick={() => void executeQuantRun()}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: palette.subText,
                  fontSize: 11.5,
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                Skip all
              </button>
            </div>

            {wizardStep < 3 ? (
              <button
                type="button"
                data-testid="quant-wizard-next-btn"
                onClick={() => setWizardStep((s) => (s < 3 ? ((s + 1) as 2 | 3) : 3))}
                style={{
                  padding: '6px 14px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: isLight ? '#0F172A' : '#F8FAFC',
                  color: isLight ? '#FFFFFF' : '#0F172A',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Continue ↵
              </button>
            ) : (
              <button
                type="button"
                data-testid="quant-wizard-execute-btn"
                onClick={() => void executeQuantRun()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 16px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: isLight ? '#0F172A' : '#F8FAFC',
                  color: isLight ? '#FFFFFF' : '#0F172A',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                <Play size={11} fill="currentColor" />
                <span>Execute</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* LIVE 4-PILLAR LUMINOUS BACKTEST LOOP GAUNTLET */}
      {(isRunning || (report && loopViewMode === 'loop')) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <QuantGauntletVisualizer
            attempts={isRunning ? progress?.recentAttempts || [] : report?.allAttempts || []}
            latestAttempt={
              isRunning
                ? progress?.latestAttempt ?? null
                : report?.allAttempts[report.allAttempts.length - 1] ?? null
            }
            testedCount={isRunning ? progress?.testedCount ?? 0 : report?.totalTested ?? 0}
            totalPlanned={
              isRunning
                ? progress?.totalPlanned ?? 0
                : Math.max(report?.totalTested ?? 0, report?.aborted ? progress?.totalPlanned ?? report?.totalTested ?? 0 : report?.totalTested ?? 0)
            }
            passedCount={isRunning ? progress?.passedCount ?? 0 : report?.passedCount ?? 0}
            failedCount={isRunning ? progress?.failedCount ?? 0 : report?.failedCount ?? 0}
            elapsedMs={isRunning ? progress?.elapsedMs ?? 0 : report?.elapsedMs ?? 0}
            unseenPct={isRunning ? progress?.unseenPct ?? unseenPct : report?.unseenPct ?? unseenPct}
            gates={isRunning ? progress?.gates ?? gates : report?.gates ?? gates}
            isRunning={isRunning}
            aborted={Boolean(!isRunning && report?.aborted)}
          />

          {isRunning && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 11, color: palette.subText }}>
                {progress?.bestSoFar
                  ? `Best so far: ${progress.bestSoFar.name} (${progress.bestSoFar.score0to100}/100)`
                  : 'Testing strategies through 4 criteria pillars...'}
              </span>
              <button
                type="button"
                data-testid="quant-stop-btn"
                onClick={handleStopRun}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '4px 10px',
                  borderRadius: 6,
                  border: '1px solid rgba(244, 63, 94, 0.45)',
                  backgroundColor: 'rgba(244, 63, 94, 0.14)',
                  color: '#FB7185',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Square size={10} fill="currentColor" />
                <span>Stop</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* History Adequacy Warning */}
      {report?.historyWarning && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '7px 10px',
            borderRadius: 8,
            backgroundColor: 'rgba(245, 158, 11, 0.12)',
            border: '1px solid rgba(245, 158, 11, 0.35)',
            color: isLight ? '#B45309' : '#FBBF24',
            fontSize: 10.5,
          }}
        >
          <AlertTriangle size={12} style={{ flexShrink: 0 }} />
          <span>{report.historyWarning}</span>
        </div>
      )}

      {/* QUANT 2.0 RESULTS HEADER: "Found N strategies" + Strategies | Score by attempt */}
      {report && !isRunning && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                fontSize: 10,
                fontWeight: 800,
                padding: '2px 7px',
                borderRadius: 5,
                backgroundColor: report.passedCount > 0 ? 'rgba(16, 185, 129, 0.18)' : 'rgba(245, 158, 11, 0.18)',
                color: report.passedCount > 0 ? '#34D399' : '#FBBF24',
              }}
            >
              Done
            </span>
            <span style={{ fontSize: 12.5, fontWeight: 800, color: palette.text }}>
              {report.passedCount > 0
                ? `Found ${report.passedCount} passing ${report.passedCount === 1 ? 'strategy' : 'strategies'}`
                : `Top ${showcaseList.length} closest strategies`}
            </span>
          </div>

          <div
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 7,
              backgroundColor: palette.panelAlt,
              border: `1px solid ${palette.border}`,
            }}
          >
            <button
              type="button"
              data-testid="quant-view-strategies-btn"
              onClick={() => setResultSubTab('strategies')}
              style={{
                padding: '3px 7px',
                borderRadius: 5,
                border: 'none',
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
                backgroundColor: resultSubTab === 'strategies' ? palette.panel : 'transparent',
                color: resultSubTab === 'strategies' ? palette.text : palette.subText,
              }}
            >
              Strategies
            </button>
            <button
              type="button"
              data-testid="quant-view-score-attempt-btn"
              onClick={() => setResultSubTab('score_by_attempt')}
              style={{
                padding: '3px 7px',
                borderRadius: 5,
                border: 'none',
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
                backgroundColor: resultSubTab === 'score_by_attempt' ? palette.panel : 'transparent',
                color: resultSubTab === 'score_by_attempt' ? palette.text : palette.subText,
              }}
            >
              Score by attempt
            </button>
          </div>
        </div>
      )}

      {/* Score by Attempt Scatter View */}
      {report && !isRunning && resultSubTab === 'score_by_attempt' && (
        <ScoreByAttemptChart attempts={report.allAttempts} isLight={isLight} />
      )}

      {/* QUANT 2.0 EMERALD STRATEGY SHOWCASE CARD ("Held up out of sample" · Circular 100 Ring · Open report · Add to chart) */}
      {activeCandidate && report && !isRunning && resultSubTab === 'strategies' && (
        <div
          data-testid="quant-winner-card"
          style={{
            borderRadius: 12,
            border: activeCandidate.passedAllGates
              ? '1px solid rgba(16, 185, 129, 0.55)'
              : `1px solid ${palette.border}`,
            backgroundColor: palette.panel,
            padding: '11px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            boxShadow: activeCandidate.passedAllGates
              ? '0 0 24px rgba(16, 185, 129, 0.1)'
              : 'none',
          }}
        >
          {/* Strategy Name + < 1 of N > Pager */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 99,
                  backgroundColor: activeCandidate.passedAllGates ? '#10B981' : '#38BDF8',
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: palette.subText,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {activeCandidate.name} #{activeCandidate.attemptNumber}
              </span>
            </div>

            {showcaseList.length > 1 && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  aria-label="Previous strategy"
                  onClick={() => {
                    const prev = (activeShowcaseIndex - 1 + showcaseList.length) % showcaseList.length;
                    setSelectedCandidateId(showcaseList[prev].id);
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: palette.subText,
                    cursor: 'pointer',
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <ChevronLeft size={13} />
                </button>
                <span style={{ fontSize: 10.5, fontWeight: 700, color: palette.subText }}>
                  {activeShowcaseIndex + 1} of {showcaseList.length}
                </span>
                <button
                  type="button"
                  aria-label="Next strategy"
                  onClick={() => {
                    const next = (activeShowcaseIndex + 1) % showcaseList.length;
                    setSelectedCandidateId(showcaseList[next].id);
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: palette.subText,
                    cursor: 'pointer',
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <ChevronRight size={13} />
                </button>
              </div>
            )}
          </div>

          {/* Primary Actions Row (Open report | Add to chart | Auto-Alert) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="quant-open-report-btn"
              onClick={() => setReportModalCandidate(activeCandidate)}
              style={{
                flex: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                padding: '6px 9px',
                borderRadius: 7,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panelAlt,
                color: palette.text,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <FileBarChart2 size={12} color="#38BDF8" />
              <span>Open report</span>
            </button>

            {isCandidatePlotted(activeCandidate) ? (
              <button
                type="button"
                data-testid="quant-remove-chart-btn"
                onClick={() => handleRemoveFromChart(activeCandidate)}
                style={{
                  flex: 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  padding: '6px 9px',
                  borderRadius: 7,
                  border: '1px solid rgba(16, 185, 129, 0.5)',
                  backgroundColor: 'rgba(16, 185, 129, 0.16)',
                  color: '#34D399',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Check size={12} />
                <span>Plotted · Remove</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="quant-plot-chart-btn"
                onClick={() => handlePlotOnChart(activeCandidate)}
                style={{
                  flex: 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  padding: '6px 9px',
                  borderRadius: 7,
                  border: 'none',
                  backgroundColor: isLight ? '#0F172A' : '#F8FAFC',
                  color: isLight ? '#FFFFFF' : '#0F172A',
                  fontSize: 11.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                <TrendingUp size={12} />
                <span>Add to chart</span>
              </button>
            )}

            <button
              type="button"
              data-testid="quant-auto-alert-btn"
              title="Auto-create live strategy alert with Quant"
              onClick={() => setAlertModalCandidate(activeCandidate)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '6px 8px',
                borderRadius: 7,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panelAlt,
                color: '#38BDF8',
                cursor: 'pointer',
              }}
            >
              <Bell size={13} />
            </button>
          </div>

          {/* Circular Score Ring + "Held up out of sample" + Plain-English Explanation */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
            <QuantScoreRing score={activeCandidate.score0to100} size={46} />
            <div style={{ minWidth: 0 }}>
              <div
                data-testid="quant-winner-grade"
                style={{ fontSize: 13.5, fontWeight: 800, color: palette.text, lineHeight: 1.2 }}
              >
                {activeCandidate.heldUpOutOfSample
                  ? 'Held up out of sample'
                  : activeCandidate.passedAllGates
                    ? 'Passed all criteria gates'
                    : `Grade ${activeCandidate.grade} · Best candidate`}
              </div>
              <div style={{ fontSize: 11, color: palette.subText, marginTop: 3, lineHeight: 1.35 }}>
                {activeCandidate.plainEnglishSummary}
              </div>
            </div>
          </div>

          {/* Backtest vs Unseen Data Equity Curve */}
          <EquityCurveSparkline
            candidate={activeCandidate}
            startMs={report.regime.startTimeMs}
            endMs={report.regime.endTimeMs}
            isLight={isLight}
          />

          {/* Compact 6-Metric Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
            {[
              {
                label: 'Net Profit',
                value: `${activeCandidate.metrics.netProfitPct >= 0 ? '+' : ''}${activeCandidate.metrics.netProfitPct.toFixed(2)}%`,
                color: activeCandidate.metrics.netProfitPct >= 0 ? '#10B981' : '#FB7185',
              },
              {
                label: 'Profit Factor',
                value: activeCandidate.metrics.profitFactor.toFixed(2),
                color: activeCandidate.metrics.profitFactor >= 1.4 ? '#10B981' : palette.text,
              },
              {
                label: 'Unseen OOS PF',
                value:
                  activeCandidate.split.enabled && activeCandidate.split.outOfSampleMetrics
                    ? activeCandidate.split.outOfSampleMetrics.profitFactor.toFixed(2)
                    : 'N/A',
                color: '#38BDF8',
              },
              {
                label: 'Win Rate',
                value: `${activeCandidate.metrics.winRatePct.toFixed(1)}%`,
                color: palette.text,
              },
              {
                label: 'Max DD',
                value: `${activeCandidate.metrics.maxDrawdownPct.toFixed(1)}%`,
                color: activeCandidate.metrics.maxDrawdownPct <= 15 ? '#10B981' : '#F59E0B',
              },
              {
                label: 'Trades · Sharpe',
                value: `${activeCandidate.metrics.totalTrades} · ${activeCandidate.metrics.sharpeRatio.toFixed(2)}`,
                color: palette.text,
              },
            ].map((m) => (
              <div
                key={m.label}
                style={{
                  padding: '5px 7px',
                  borderRadius: 7,
                  backgroundColor: palette.panelAlt,
                  border: `1px solid ${palette.border}`,
                }}
              >
                <div style={{ fontSize: 9.5, color: palette.subText }}>{m.label}</div>
                <div style={{ fontSize: 12, fontWeight: 800, color: m.color, marginTop: 1 }}>{m.value}</div>
              </div>
            ))}
          </div>

          {/* Secondary Utility Row: Edit in Studio | Copy | Inspect Code */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <div style={{ display: 'flex', gap: 5 }}>
              <button
                type="button"
                data-testid="quant-open-studio-btn"
                onClick={() =>
                  openPythonStudioWithDraft({
                    code: activeCandidate.code,
                    mode: 'backtest',
                    name: `Quant · ${activeCandidate.name}`,
                  })
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: `1px solid ${palette.border}`,
                  backgroundColor: palette.panelAlt,
                  color: palette.text,
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Code2 size={11} color="#38BDF8" />
                <span>Edit in Studio</span>
              </button>

              <button
                type="button"
                data-testid="quant-copy-code-btn"
                onClick={() => handleCopyCode(activeCandidate)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: `1px solid ${palette.border}`,
                  backgroundColor: palette.panelAlt,
                  color: palette.subText,
                  fontSize: 10.5,
                  cursor: 'pointer',
                }}
              >
                {copiedId === activeCandidate.id ? <Check size={11} color="#10B981" /> : <Copy size={11} />}
                <span>{copiedId === activeCandidate.id ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="quant-toggle-code-preview-btn"
              onClick={() => setShowCodePreview((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                border: 'none',
                background: 'transparent',
                color: '#38BDF8',
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {showCodePreview ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>{showCodePreview ? 'Hide Code' : 'Code'}</span>
            </button>
          </div>

          {showCodePreview && (
            <pre
              data-testid="quant-code-preview"
              style={{
                margin: 0,
                padding: 9,
                borderRadius: 7,
                backgroundColor: palette.codeBg,
                color: '#E2E8F0',
                fontSize: 11,
                lineHeight: 1.45,
                overflowX: 'auto',
                maxHeight: 190,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              }}
            >
              {activeCandidate.code}
            </pre>
          )}
        </div>
      )}

      {/* Ranked Leaderboard */}
      {report && !isRunning && report.leaderboard.length > 1 && (
        <div
          data-testid="quant-leaderboard"
          style={{
            borderRadius: 10,
            border: `1px solid ${palette.border}`,
            backgroundColor: palette.panel,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '7px 10px',
              backgroundColor: palette.panelAlt,
              borderBottom: `1px solid ${palette.border}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 10.5,
              fontWeight: 700,
              color: palette.text,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Activity size={12} color="#38BDF8" />
              <span>Top {report.leaderboard.length} Strategies</span>
            </span>
            <span style={{ fontSize: 10, color: palette.subText }}>Click to inspect</span>
          </div>

          {report.leaderboard.map((cand) => {
            const selected = activeCandidate?.id === cand.id;
            return (
              <button
                key={cand.id}
                type="button"
                data-testid={`quant-leaderboard-row-${cand.rank}`}
                onClick={() => {
                  setSelectedCandidateId(cand.id);
                  setResultSubTab('strategies');
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '7px 10px',
                  border: 'none',
                  borderBottom: `1px solid ${palette.border}`,
                  backgroundColor: selected
                    ? isLight
                      ? 'rgba(56, 189, 248, 0.1)'
                      : 'rgba(56, 189, 248, 0.15)'
                    : 'transparent',
                  color: palette.text,
                  cursor: 'pointer',
                  textAlign: 'left',
                  width: '100%',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 800,
                      color: cand.passedAllGates ? '#10B981' : palette.subText,
                      width: 18,
                      flexShrink: 0,
                    }}
                  >
                    #{cand.rank}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {cand.name}
                    </div>
                    <div style={{ fontSize: 10, color: palette.subText }}>
                      PF {cand.metrics.profitFactor.toFixed(2)}
                      {cand.split.outOfSampleMetrics
                        ? ` · OOS ${cand.split.outOfSampleMetrics.profitFactor.toFixed(2)}`
                        : ''}
                      {` · DD ${cand.metrics.maxDrawdownPct.toFixed(1)}% · ${cand.metrics.totalTrades}t`}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: cand.metrics.netProfitPct >= 0 ? '#10B981' : '#FB7185',
                    }}
                  >
                    {cand.metrics.netProfitPct >= 0 ? '+' : ''}
                    {cand.metrics.netProfitPct.toFixed(1)}%
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 800,
                      padding: '1px 5px',
                      borderRadius: 4,
                      backgroundColor: cand.passedAllGates ? 'rgba(16,185,129,0.18)' : palette.panelAlt,
                      color: cand.passedAllGates ? '#34D399' : palette.subText,
                    }}
                  >
                    {cand.score0to100}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      <div
        data-testid="quant-panel-disclaimer"
        style={{
          fontSize: 10,
          lineHeight: 1.4,
          color: palette.subText,
          padding: '6px 8px',
          borderRadius: 6,
          border: `1px solid ${palette.border}`,
        }}
      >
        Hypothetical backtest &amp; Monte Carlo output for research only — not SEBI-registered investment advice.
      </div>

      {/* Full 4-Tab Institutional Report Modal + Prop Firms + 2,000-Run Monte Carlo Stress-Test */}
      {reportModalCandidate && (
        <QuantReportModal
          candidate={reportModalCandidate}
          symbol={selectedSymbol}
          timeframe={activeTimeframe}
          isLight={isLight}
          onClose={() => setReportModalCandidate(null)}
          onAddToChart={(cand) => {
            handlePlotOnChart(cand);
            setReportModalCandidate(null);
          }}
          onOpenAutoAlert={(cand) => {
            setReportModalCandidate(null);
            setAlertModalCandidate(cand);
          }}
        />
      )}

      {/* Auto-Create Alert with Quant Modal */}
      {alertModalCandidate && (
        <QuantAutoAlertModal
          candidate={alertModalCandidate}
          symbol={selectedSymbol}
          instrumentId={selectedInstrumentId}
          timeframe={activeTimeframe}
          lastPrice={lastClosePrice}
          isLight={isLight}
          onClose={() => setAlertModalCandidate(null)}
          onCreated={(msg) => onShowToast(msg)}
        />
      )}
    </div>
  );
};
