import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Cpu,
  Crosshair,
  KeyRound,
  MessageSquarePlus,
  NotebookPen,
  PanelLeft,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import {
  fetchCloudTapeAiQuota,
  requestCloudStrategyCoder,
  requestCloudTapeAiAnalysis,
  type CloudTapeAiQuota,
} from '../../services/cloudTapeAiClient';
import { historicalDataManager } from '../../services/historical-data-manager';
import { toV2CanonicalInstrumentId, toV2Timeframe, v2Bridge } from '../../services/v2-bridge';
import { useAppStore } from '../../store/useAppStore';
import {
  buildAiLiveContext,
  computeAiChartLevels,
  formatAiPrice,
} from '../../utils/aiLiveContext';
import { checkClientSecurityGuardrail, isMarketTapeAiPrompt } from '../../utils/aiSecurityGuard';
import { collectLiveMarketTapeSnapshot } from '../../utils/marketTapeSnapshot';
import { captureActiveChartDataUrl } from '../../utils/chart-screenshot';
import { WELCOME_FOLLOW_UPS } from '../../utils/offlineAiKnowledge';
import {
  createDefaultDrawingVisibility,
  getDefaultDrawingStyleForTool,
  type ChartDrawingObject,
} from '../../chart-engine/drawing-tools';
import { runLocalPythonStrategy } from '../../chart-engine/local-python-strategy-engine';
import {
  detectChatQuantIntent,
  deterministicRepairPythonDsl,
} from '../../services/quant-agent-engine';
import {
  isDirectStrategyBuildPrompt,
  isQwenCoderModeBuildPrompt,
  runLiveStrategyBuilderPipeline,
  type LiveStrategyBuildState,
} from '../../services/ai-strategy-builder';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import { LiveStrategyBuildCard } from './LiveStrategyBuildCard';
import { QuantAgentPanel, type QuantPendingHandoff } from './QuantAgentPanel';

const AI_CHAT_HISTORY_STORAGE_KEY = 'insiderview_ai_chat_history_v1';
const AI_CHAT_SESSIONS_STORAGE_KEY = 'insiderview_ai_chat_sessions_v2';
const AI_ACTIVE_SESSION_ID_STORAGE_KEY = 'insiderview_ai_active_session_id_v1';
const AI_FREE_MODEL_STORAGE_KEY = 'insiderview_ai_free_model_v1';

type FreeAiModelId = 'tape-ai' | 'tape-ai-deep' | 'qwen-coder-32b' | 'offline-guide';

function loadPersistedFreeModel(): FreeAiModelId {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      const saved = window.localStorage.getItem(AI_FREE_MODEL_STORAGE_KEY);
      if (
        saved === 'tape-ai' ||
        saved === 'tape-ai-deep' ||
        saved === 'qwen-coder-32b' ||
        saved === 'offline-guide'
      ) {
        return saved;
      }
    }
  } catch {
    // ignore
  }
  return 'tape-ai';
}

function isHexColorLight(hex: string): boolean {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.slice(0, 6);
  if (full.length !== 6) return false;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.55;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAtMs?: number;
  modeUsed?: 'api' | 'normal' | 'tape_ai';
  tapeSourceLabel?: string;
  blockedBySecurity?: boolean;
  quotaExceeded?: boolean;
  suggestedCode?: string | null;
  suggestedMode?: 'indicator' | 'backtest';
  suggestedName?: string;
  imageDataUrl?: string | null;
  followUps?: string[];
  requiresApiKey?: boolean;
  quantLoopCta?: {
    prompt: string;
    symbol: string;
    timeframe: string;
    targetSummary: string;
  };
  liveBacktestSummary?: {
    netProfitPct: number;
    profitFactor: number;
    winRatePct: number;
    maxDrawdownPct: number;
    totalTrades: number;
    symbol: string;
    timeframe: string;
  };
  liveStrategyBuild?: LiveStrategyBuildState;
  builtScriptId?: string;
  error?: string;
}

interface StoredChatSession {
  id: string;
  title: string;
  updatedAtMs: number;
  messages: ChatMessage[];
}

const DEFAULT_WELCOME_MESSAGE: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  modeUsed: 'normal',
  text:
    'Hello! I am **Insiderview Assistant**. How can I help you today?\n\n' +
    'Aap mujhse **Big Trade Bubbles**, **COT Report**, **Economic Calendar**, **HTF Candles & Period Separators**, **Periodic Volume Profile**, **Templates**, **Price-Axis `+` & Sub-Bar Replay**, live chart structure, Trading Journal review, ya Python strategy code ke baare mein Hinglish ya English mein pooch sakte hain — **100% Free (No API Key needed)**, ya **Gemini API** mode me chart vision analysis karein.',
  followUps: [...WELCOME_FOLLOW_UPS],
};

let sessionAiMessagesCache: ChatMessage[] | null = null;
let sessionAiSessionsCache: StoredChatSession[] | null = null;
let sessionActiveIdCache: string | null = null;

export function resetAiChatSessionCache(): void {
  sessionAiMessagesCache = null;
  sessionAiSessionsCache = null;
  sessionActiveIdCache = null;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.removeItem === 'function') {
      window.localStorage.removeItem(AI_CHAT_HISTORY_STORAGE_KEY);
      window.localStorage.removeItem(AI_CHAT_SESSIONS_STORAGE_KEY);
      window.localStorage.removeItem(AI_ACTIVE_SESSION_ID_STORAGE_KEY);
      window.localStorage.removeItem(AI_FREE_MODEL_STORAGE_KEY);
    }
  } catch {
    // Ignore unavailable storage
  }
}

function loadPersistedActiveSessionId(): string {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      const saved = window.localStorage.getItem(AI_ACTIVE_SESSION_ID_STORAGE_KEY);
      if (saved && saved.trim()) {
        sessionActiveIdCache = saved.trim();
        return sessionActiveIdCache;
      }
    }
  } catch {
    // ignore
  }
  if (sessionActiveIdCache) return sessionActiveIdCache;
  const fresh = `chat_${Date.now()}`;
  sessionActiveIdCache = fresh;
  return fresh;
}

function persistActiveSessionId(id: string): void {
  sessionActiveIdCache = id;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(AI_ACTIVE_SESSION_ID_STORAGE_KEY, id);
    }
  } catch {
    // ignore
  }
}

function loadPersistedAiMessages(): ChatMessage[] {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      const raw = window.localStorage.getItem(AI_CHAT_HISTORY_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const valid = parsed.filter(
            (m): m is ChatMessage =>
              Boolean(m) &&
              typeof m.id === 'string' &&
              (m.role === 'user' || m.role === 'assistant') &&
              typeof m.text === 'string',
          );
          if (valid.length > 0) return valid.slice(-40);
        }
      }
    }
  } catch {
    // Fall through to in-session cache
  }
  if (sessionAiMessagesCache && sessionAiMessagesCache.length > 0) {
    return sessionAiMessagesCache;
  }
  return [DEFAULT_WELCOME_MESSAGE];
}

function persistAiMessages(msgs: ChatMessage[]): void {
  const trimmed = msgs.slice(-40);
  let imgSeen = 0;
  const compacted = [...trimmed]
    .reverse()
    .map((m) => {
      if (!m.imageDataUrl) return m;
      imgSeen += 1;
      return imgSeen <= 3 ? m : { ...m, imageDataUrl: null };
    })
    .reverse();
  sessionAiMessagesCache = compacted;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(AI_CHAT_HISTORY_STORAGE_KEY, JSON.stringify(compacted));
    }
  } catch {
    // QuotaExceededError retry: strip base64 chart images so text history never locks permanently
    try {
      const textOnly = compacted.map((m) => (m.imageDataUrl ? { ...m, imageDataUrl: null } : m));
      if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
        window.localStorage.setItem(AI_CHAT_HISTORY_STORAGE_KEY, JSON.stringify(textOnly));
      }
    } catch {
      // Ignore storage unavailable
    }
  }
}

function isValidChatMessage(m: unknown): m is ChatMessage {
  return (
    Boolean(m) &&
    typeof m === 'object' &&
    typeof (m as ChatMessage).id === 'string' &&
    ((m as ChatMessage).role === 'user' || (m as ChatMessage).role === 'assistant') &&
    typeof (m as ChatMessage).text === 'string'
  );
}

function loadPersistedSessions(): StoredChatSession[] {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      const raw = window.localStorage.getItem(AI_CHAT_SESSIONS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const valid: StoredChatSession[] = [];
          for (const s of parsed) {
            if (
              s &&
              typeof s.id === 'string' &&
              typeof s.title === 'string' &&
              Array.isArray(s.messages)
            ) {
              const cleanMsgs = s.messages.filter(isValidChatMessage);
              if (cleanMsgs.length > 0) {
                valid.push({
                  id: s.id,
                  title: s.title,
                  updatedAtMs: typeof s.updatedAtMs === 'number' ? s.updatedAtMs : Date.now(),
                  messages: cleanMsgs,
                });
              }
            }
          }
          return valid.slice(0, 12);
        }
      }
    }
  } catch {
    // Fallback
  }
  return sessionAiSessionsCache ? [...sessionAiSessionsCache] : [];
}

function persistSessions(sessions: StoredChatSession[]): void {
  const capped = sessions.slice(0, 12).map((s) => ({
    ...s,
    messages: s.messages.slice(-30).map((m) => ({ ...m, imageDataUrl: null })),
  }));
  sessionAiSessionsCache = capped;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(AI_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify(capped));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function formatRelativeChatTime(tsMs?: number): string {
  if (!tsMs || !Number.isFinite(tsMs)) return 'just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

/** Antigravity-style inline formatter: crisp **bold** + warm amber/gold `code` chips */
function renderInlineMarkdown(text: string, isLight: boolean): React.ReactNode {
  const safeText = typeof text === 'string' ? text : '';
  const parts = safeText.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} style={{ fontWeight: 700, color: isLight ? '#0F172A' : '#F4F4F5' }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          style={{
            padding: '1px 6px',
            borderRadius: 5,
            background: isLight ? '#F1F5F9' : '#141925',
            border: isLight ? '1px solid #E2E8F0' : '1px solid #232A3B',
            color: isLight ? '#B45309' : '#E8C57B',
            fontSize: '0.88em',
            fontWeight: 500,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

/** Antigravity-style editorial Markdown block renderer (headings, numbered & bullet lists, dividers, prose) */
function renderAntigravityMarkdown(text = '', isLight = false): React.ReactNode {
  const safeText = typeof text === 'string' ? text : '';
  const lines = safeText.split('\n');
  const nodes: React.ReactNode[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      nodes.push(<div key={`sp-${i}`} style={{ height: 6 }} />);
      continue;
    }

    if (/^-{3,}$/.test(trimmed)) {
      nodes.push(
        <hr
          key={`hr-${i}`}
          style={{
            border: 'none',
            borderTop: `1px solid ${isLight ? '#E2E8F0' : 'rgba(255, 255, 255, 0.08)'}`,
            margin: '10px 0',
          }}
        />,
      );
      continue;
    }

    const headingMatch = /^#{1,3}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      nodes.push(
        <div
          key={`h-${i}`}
          style={{
            fontSize: 13.5,
            fontWeight: 700,
            color: isLight ? '#0F172A' : '#F4F4F5',
            marginTop: i === 0 ? 0 : 10,
            marginBottom: 4,
            lineHeight: 1.4,
            letterSpacing: '-0.01em',
          }}
        >
          {renderInlineMarkdown(headingMatch[1], isLight)}
        </div>,
      );
      continue;
    }

    const numMatch = /^(\d+)\.\s+(.+)$/.exec(trimmed);
    if (numMatch) {
      nodes.push(
        <div
          key={`ol-${i}`}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            marginTop: 5,
            lineHeight: 1.6,
          }}
        >
          <span
            style={{
              color: isLight ? '#64748B' : '#A1A1AA',
              fontWeight: 600,
              minWidth: 16,
              flexShrink: 0,
            }}
          >
            {numMatch[1]}.
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>{renderInlineMarkdown(numMatch[2], isLight)}</div>
        </div>,
      );
      continue;
    }

    const bulletMatch = /^(\s*)(?:•|-|\*)\s+(.+)$/.exec(raw);
    if (bulletMatch) {
      const nested = bulletMatch[1].length >= 2;
      nodes.push(
        <div
          key={`ul-${i}`}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            paddingLeft: nested ? 22 : 6,
            marginTop: 4,
            lineHeight: 1.6,
          }}
        >
          <span
            style={{
              color: isLight ? '#94A3B8' : '#71717A',
              fontSize: nested ? 10 : 13,
              lineHeight: 1.45,
              flexShrink: 0,
            }}
          >
            {nested ? '◦' : '•'}
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>{renderInlineMarkdown(bulletMatch[2], isLight)}</div>
        </div>,
      );
      continue;
    }

    nodes.push(
      <div key={`p-${i}`} style={{ lineHeight: 1.62, marginTop: i === 0 ? 0 : 3 }}>
        {renderInlineMarkdown(trimmed, isLight)}
      </div>,
    );
  }

  return nodes;
}

const DEFAULT_MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];

function inferDraftName(promptHint: string, suggestedMode: 'indicator' | 'backtest'): string {
  const lower = promptHint.toLowerCase();
  if (lower.includes('delta')) return 'AI Delta Bars Indicator';
  if (lower.includes('ema') && lower.includes('cross')) return 'AI EMA Crossover Strategy';
  if (lower.includes('rsi') && lower.includes('vwap')) return 'AI RSI + VWAP Strategy';
  if (lower.includes('bollinger')) return 'AI Bollinger Breakout';
  if (lower.includes('supertrend')) return 'AI Supertrend Strategy';
  return suggestedMode === 'backtest' ? 'AI Custom Strategy' : 'AI Custom Indicator';
}

export const AiAssistantModal: React.FC<{
  embedded?: boolean;
  dockSide?: 'right' | 'modal';
}> = ({ embedded = false, dockSide = 'modal' }) => {
  const isOpen = useAppStore((s) => s.isAiAssistantOpen);
  const setIsOpen = useAppStore((s) => s.setAiAssistantOpen);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);
  const setUserManualModalOpen = useAppStore((s) => s.setUserManualModalOpen);
  const openPythonStudioWithDraft = useAppStore((s) => s.openPythonStudioWithDraft);
  const aiAssistantPanelWidth = useAppStore((s) => s.aiAssistantPanelWidth);
  const setAiAssistantPanelWidth = useAppStore((s) => s.setAiAssistantPanelWidth);
  const addDrawing = useAppStore((s) => s.addDrawing);
  const removeDrawing = useAppStore((s) => s.removeDrawing);
  const upsertCustomScript = useAppStore((s) => s.upsertCustomScript);
  const setActivePythonOverlay = useAppStore((s) => s.setActivePythonOverlay);
  const openStrategyTesterWithResult = useAppStore((s) => s.openStrategyTesterWithResult);
  const setStrategyTesterSubTab = useAppStore((s) => s.setStrategyTesterSubTab);
  const openBottomTradingMode = useAppStore((s) => s.openBottomTradingMode);
  const currentUserId = useAppStore((s) => s.currentUser?.id ?? null);

  const isRightDocked = dockSide === 'right' && !embedded;
  const isVisible = embedded || isOpen;

  const handleClose = useCallback(() => {
    if (embedded) {
      setPaperBottomPanelOpen(false);
    } else {
      setIsOpen(false);
    }
  }, [embedded, setIsOpen, setPaperBottomPanelOpen]);

  const appTheme = useAppStore((s) => s.appTheme);
  const chartBgColor = useAppStore((s) => s.chartSettings?.backgroundColor);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const requestSeqRef = useRef(0);
  const tapeAbortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replyCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusKeyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const getFreshChartSnapshot = useCallback(() => {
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
    let freshCandles = base;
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
        freshCandles = [...base.slice(0, -1), live];
      } else if (live.openTimeMs > last.openTimeMs) {
        freshCandles = [...base, live];
      }
    }
    const activeIndicatorNames = (st.indicators || [])
      .filter((ind) => ind.enabled)
      .map((ind) => ind.name);
    if (st.volumeBubbleSettings?.enabled && !st.volumeBubbleSettings.hidden) {
      activeIndicatorNames.push(`Big Trade Bubbles (${st.volumeBubbleSettings.mode})`);
    }
    if (st.pvpSettings?.enabled && !st.pvpSettings.hidden) {
      activeIndicatorNames.push(
        `Periodic VP (${st.pvpSettings.periodMultiplier || 1}x ${st.pvpSettings.period || '1W'})`,
      );
    }
    if (st.chartSettings?.showHtfCandles && !st.chartSettings.htfCandlesHidden) {
      activeIndicatorNames.push(
        `HTF Candles (${st.chartSettings.htfCandlesMode || 'auto'}: ${st.chartSettings.htfCandlesCustomTimeframes || '4h'})`,
      );
    }
    if (st.chartSettings?.showPeriodSeparators) {
      activeIndicatorNames.push('Period Separators');
    }
    if (st.chartSettings?.eventsShowEconomic && !st.chartSettings.economicNewsHidden) {
      activeIndicatorNames.push('Economic News');
    }
    if (st.orderflowMarkersSettings?.hvnProfileEnabled && !st.orderflowMarkersSettings.hvnProfileHidden) {
      activeIndicatorNames.push('HVN Profile');
    }
    if (st.orderflowMarkersSettings?.imbalanceLevelsEnabled && !st.orderflowMarkersSettings.imbalanceLevelsHidden) {
      activeIndicatorNames.push('Imbalance Levels');
    }
    if (st.orderflowMarkersSettings?.heavyAbsorptionEnabled && !st.orderflowMarkersSettings.heavyAbsorptionHidden) {
      activeIndicatorNames.push('Heavy Absorption');
    }
    if (st.orderflowMarkersSettings?.divergenceMarkersEnabled && !st.orderflowMarkersSettings.divergenceMarkersHidden) {
      activeIndicatorNames.push('Delta Divergence');
    }
    if (st.isReplayActive) {
      activeIndicatorNames.push(`Bar Replay (${st.replayGranularity || 'bar'})`);
    }
    return {
      candles: freshCandles,
      activeChartType: st.activeChartType,
      activeIndicatorNames,
      paperPositions: st.paperPositions,
      liveOrders: st.liveOrders,
      journalEntries: st.journalEntries,
      selectedSymbol: st.selectedSymbol,
      selectedInstrumentId: st.selectedInstrumentId,
      activeTimeframe: st.activeTimeframe,
      tickerSnapshot:
        st.tickerSnapshots?.[st.selectedInstrumentId] ||
        st.tickerSnapshots?.[st.selectedSymbol] ||
        null,
    };
  }, []);

  const mountedRef = useRef<boolean>(true);
  const sendingRef = useRef<boolean>(false);

  // Cancel in-flight streams, Tape AI requests, and clear timers on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sendingRef.current = false;
      requestSeqRef.current += 1;
      tapeAbortRef.current?.abort();
      tapeAbortRef.current = null;
      v2Bridge.client?.copilotClient.cancelActiveRequest();
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      if (replyCopyTimerRef.current !== null) clearTimeout(replyCopyTimerRef.current);
      if (focusKeyTimerRef.current !== null) clearTimeout(focusKeyTimerRef.current);
    };
  }, []);

  const [mode, setMode] = useState<'normal' | 'api'>('normal');
  const [freeModel, setFreeModel] = useState<FreeAiModelId>(() => loadPersistedFreeModel());
  const [activeTab, setActiveTab] = useState<'chat' | 'quant'>('chat');
  const [quantHandoff, setQuantHandoff] = useState<QuantPendingHandoff | null>(null);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [maskedKey, setMaskedKey] = useState('');
  const [model, setModel] = useState('gemini-2.5-flash');
  const [supportedModels, setSupportedModels] = useState<string[]>(DEFAULT_MODELS);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [tapeQuota, setTapeQuota] = useState<CloudTapeAiQuota | null>(null);
  const [tapeAiAvailable, setTapeAiAvailable] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>(() => loadPersistedAiMessages());
  const [sessions, setSessions] = useState<StoredChatSession[]>(() => loadPersistedSessions());
  const [activeSessionId, setActiveSessionId] = useState<string>(() => loadPersistedActiveSessionId());
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [sessionSearch, setSessionSearch] = useState('');
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);

  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [capturingVision, setCapturingVision] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [copiedReplyId, setCopiedReplyId] = useState<string | null>(null);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);

  const [isResizing, setIsResizing] = useState(false);
  const resizeDragRef = useRef<{ startX: number; startW: number } | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const userSelectedModeRef = useRef<boolean>(false);
  const chatMenuRef = useRef<HTMLDivElement | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    persistActiveSessionId(activeSessionId);
  }, [activeSessionId]);

  const hasConversation = useMemo(
    () => messages.some((m) => m.id !== 'welcome'),
    [messages],
  );

  const activeChatTitle = useMemo(() => {
    const firstUser = messages.find((m) => m.role === 'user');
    if (!firstUser) return 'New chat';
    const raw = firstUser.text.trim();
    return raw.length > 26 ? `${raw.slice(0, 26)}…` : raw;
  }, [messages]);

  useEffect(() => {
    // Avoid synchronous localStorage JSON.stringify thrashing on every SSE streaming chunk
    if (sending) return;
    persistAiMessages(messages);
  }, [messages, sending]);

  // Close popovers on outside click
  useEffect(() => {
    if (!chatMenuOpen && !plusMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (chatMenuOpen && chatMenuRef.current && !chatMenuRef.current.contains(e.target as Node)) {
        setChatMenuOpen(false);
      }
      if (plusMenuOpen && plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setPlusMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [chatMenuOpen, plusMenuOpen]);

  // Right-side split resize drag handler (matches Custom Script & reference divider pill)
  useEffect(() => {
    if (!isResizing) return;
    const onMove = (e: MouseEvent) => {
      const drag = resizeDragRef.current;
      if (!drag) return;
      const delta = drag.startX - e.clientX;
      setAiAssistantPanelWidth(drag.startW + delta);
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
  }, [isResizing, setAiAssistantPanelWidth]);

  const showToast = useCallback((msg: string) => {
    if (!mountedRef.current) return;
    setToastMsg(msg);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      if (!mountedRef.current) return;
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const archiveCurrentSession = useCallback(
    (msgsToSave: ChatMessage[]) => {
      const userMsgs = msgsToSave.filter((m) => m.role === 'user');
      if (userMsgs.length === 0) return;
      const sanitizedMsgs = msgsToSave.map((m) => {
        if (
          m.liveStrategyBuild &&
          (m.liveStrategyBuild.phase === 'thinking' ||
            m.liveStrategyBuild.phase === 'coding' ||
            m.liveStrategyBuild.phase === 'compiling' ||
            m.liveStrategyBuild.phase === 'fixing')
        ) {
          return {
            ...m,
            liveStrategyBuild: {
              ...m.liveStrategyBuild,
              phase: 'failed' as const,
              statusText: 'Cancelled',
              compiledOk: false,
            },
          };
        }
        return m;
      });
      const title =
        userMsgs[0].text.trim().slice(0, 36) || `${selectedSymbol} (${activeTimeframe})`;
      setSessions((prev) => {
        const next: StoredChatSession[] = [
          { id: activeSessionId, title, updatedAtMs: Date.now(), messages: sanitizedMsgs },
          ...prev.filter((s) => s.id !== activeSessionId),
        ].slice(0, 12);
        persistSessions(next);
        return next;
      });
    },
    [activeSessionId, activeTimeframe, selectedSymbol],
  );

  const cancelActiveChatRequest = useCallback(() => {
    requestSeqRef.current += 1;
    sendingRef.current = false;
    tapeAbortRef.current?.abort();
    tapeAbortRef.current = null;
    v2Bridge.client?.copilotClient.cancelActiveRequest();
    setSending(false);
  }, []);

  const handleStartNewChat = useCallback(() => {
    const hadMessages = messages.some((m) => m.id !== 'welcome');
    cancelActiveChatRequest();
    if (hadMessages) {
      archiveCurrentSession(messages);
    }
    setActiveTab('chat');
    setActiveSessionId(`chat_${Date.now()}`);
    setMessages([DEFAULT_WELCOME_MESSAGE]);
    persistAiMessages([DEFAULT_WELCOME_MESSAGE]);
    setInputText('');
    setChatMenuOpen(false);
    setPlusMenuOpen(false);
    setShowSettings(false);
    if (focusKeyTimerRef.current !== null) clearTimeout(focusKeyTimerRef.current);
    focusKeyTimerRef.current = setTimeout(() => {
      focusKeyTimerRef.current = null;
      chatInputRef.current?.focus();
    }, 20);
    showToast(hadMessages ? 'Started a new chat' : 'New chat ready');
  }, [archiveCurrentSession, cancelActiveChatRequest, messages, showToast]);

  const handleSelectSession = useCallback(
    (session: StoredChatSession) => {
      setActiveTab('chat');
      if (session.id !== activeSessionId) {
        cancelActiveChatRequest();
        archiveCurrentSession(messages);
        setActiveSessionId(session.id);
        setMessages(session.messages.length > 0 ? session.messages : [DEFAULT_WELCOME_MESSAGE]);
      }
      setChatMenuOpen(false);
    },
    [activeSessionId, archiveCurrentSession, cancelActiveChatRequest, messages],
  );

  const handleDeleteSession = useCallback(
    (sessionId: string) => {
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== sessionId);
        persistSessions(next);
        return next;
      });
      if (sessionId === activeSessionId) {
        cancelActiveChatRequest();
        setActiveSessionId(`chat_${Date.now()}`);
        setMessages([DEFAULT_WELCOME_MESSAGE]);
        persistAiMessages([DEFAULT_WELCOME_MESSAGE]);
      }
      showToast('Chat deleted.');
    },
    [activeSessionId, cancelActiveChatRequest, showToast],
  );

  const handleClearAllSessions = useCallback(() => {
    cancelActiveChatRequest();
    setSessions([]);
    persistSessions([]);
    setActiveSessionId(`chat_${Date.now()}`);
    setMessages([DEFAULT_WELCOME_MESSAGE]);
    persistAiMessages([DEFAULT_WELCOME_MESSAGE]);
    setChatMenuOpen(false);
    showToast('All saved chats deleted.');
  }, [cancelActiveChatRequest, showToast]);

  const handleClearChat = useCallback(() => {
    cancelActiveChatRequest();
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== activeSessionId);
      persistSessions(next);
      return next;
    });
    setActiveSessionId(`chat_${Date.now()}`);
    setMessages([DEFAULT_WELCOME_MESSAGE]);
    persistAiMessages([DEFAULT_WELCOME_MESSAGE]);
    setChatMenuOpen(false);
    showToast('Chat deleted.');
  }, [activeSessionId, cancelActiveChatRequest, showToast]);

  const handleOpenConnectGeminiApi = useCallback(() => {
    userSelectedModeRef.current = true;
    setMode('api');
    setShowSettings(true);
    if (focusKeyTimerRef.current !== null) clearTimeout(focusKeyTimerRef.current);
    focusKeyTimerRef.current = setTimeout(() => {
      focusKeyTimerRef.current = null;
      apiKeyInputRef.current?.focus();
    }, 40);
  }, []);

  const handleCopyReplyText = useCallback(
    async (msgId: string, text: string) => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        }
        if (!mountedRef.current) return;
        setCopiedReplyId(msgId);
        if (replyCopyTimerRef.current !== null) clearTimeout(replyCopyTimerRef.current);
        replyCopyTimerRef.current = setTimeout(() => {
          replyCopyTimerRef.current = null;
          if (!mountedRef.current) return;
          setCopiedReplyId((cur) => (cur === msgId ? null : cur));
        }, 1600);
      } catch {
        // Ignore clipboard restrictions
      }
    },
    [],
  );

  const getFreshQuantCandles = useCallback(() => getFreshChartSnapshot().candles, [getFreshChartSnapshot]);
  const handleConsumeQuantHandoff = useCallback(() => setQuantHandoff(null), []);

  const isLight = appTheme === 'light';
  const palette = useMemo(() => {
    const isMidnight = appTheme === 'midnight';
    const fallbackChartBg = isLight ? '#FFFFFF' : isMidnight ? '#05070C' : '#090C12';
    const candidateChartBg =
      typeof chartBgColor === 'string' && /^#[0-9a-f]{3,8}$/i.test(chartBgColor.trim())
        ? chartBgColor.trim()
        : null;
    const resolvedChartBg =
      candidateChartBg && isHexColorLight(candidateChartBg) === isLight
        ? candidateChartBg
        : fallbackChartBg;
    return {
      overlay: 'rgba(2, 6, 15, 0.62)',
      bg: resolvedChartBg,
      panel: isLight ? '#F8F9FD' : isMidnight ? '#080B11' : '#0D1119',
      panelAlt: isLight ? '#F1F4F9' : isMidnight ? '#0B0F17' : '#101520',
      pillBg: isLight ? '#F1F5F9' : 'rgba(148, 163, 184, 0.08)',
      pillHover: isLight ? '#E2E8F0' : 'rgba(148, 163, 184, 0.14)',
      border: isLight ? '#E5E7EB' : isMidnight ? '#171D2B' : '#181D29',
      inputBorder: isLight ? '#D1D5DB' : isMidnight ? '#242D40' : '#232A3B',
      text: isLight ? '#0F172A' : '#CBD5E1',
      subText: isLight ? '#64748B' : '#7D8393',
      userBubble: isLight ? '#F1F5F9' : isMidnight ? '#101520' : '#131926',
      assistantBubble: 'transparent',
      codeBg: isLight ? '#0F172A' : '#06080D',
      accent: '#2962FF',
    };
  }, [appTheme, chartBgColor, isLight]);

  useEffect(() => {
    if (!isVisible) return;
    let active = true;
    const quotaAc = new AbortController();
    backendClient.fetchAiConfig().then((cfg) => {
      if (!active || !cfg) return;
      setHasApiKey(Boolean(cfg.hasApiKey));
      setMaskedKey(cfg.maskedKey || '');
      if (cfg.model) setModel(cfg.model);
      if (Array.isArray(cfg.supportedModels) && cfg.supportedModels.length > 0) {
        setSupportedModels(cfg.supportedModels);
      }
      if (!userSelectedModeRef.current) {
        if (cfg.defaultMode === 'api' && cfg.hasApiKey) {
          setMode('api');
        } else if (cfg.defaultMode === 'normal') {
          setMode('normal');
        }
      }
    });
    fetchCloudTapeAiQuota(quotaAc.signal)
      .then((q) => {
        if (!active) return;
        if (q.ok && q.quota) {
          setTapeQuota(q.quota);
          setTapeAiAvailable(q.aiAvailable);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
      quotaAc.abort();
    };
  }, [isVisible, currentUserId]);

  useEffect(() => {
    if (embedded || isRightDocked || !isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [embedded, isRightDocked, isOpen, setIsOpen]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, sending]);

  const handleSaveConfig = async (clearKey = false) => {
    setSavingConfig(true);
    try {
      const nextDefaultMode = clearKey ? 'normal' : apiKeyInput.trim() || hasApiKey ? mode : 'normal';
      const resp = await backendClient.saveAiConfig({
        apiKey: clearKey ? undefined : apiKeyInput.trim() || undefined,
        clearApiKey: clearKey,
        model,
        defaultMode: nextDefaultMode,
      });
      if (!mountedRef.current) return;
      if (resp && resp.ok === false) {
        showToast('Failed to save Gemini AI configuration. Please try again.');
        return;
      }
      setHasApiKey(Boolean(resp.hasApiKey));
      setMaskedKey(resp.maskedKey || '');
      if (resp.model) setModel(resp.model);
      if (clearKey) {
        setApiKeyInput('');
        setMode('normal');
        setShowSettings(false);
        showToast('Gemini API key cleared. Switched to Free Mode.');
      } else {
        if (apiKeyInput.trim()) {
          setApiKeyInput('');
          setMode('api');
        }
        showToast('Gemini AI configuration saved.');
      }
    } catch {
      if (mountedRef.current) {
        showToast('Failed to save Gemini AI configuration.');
      }
    } finally {
      if (mountedRef.current) {
        setSavingConfig(false);
      }
    }
  };

  const callQuantLlm = useCallback(
    async (promptText: string) => {
      const snap = getFreshChartSnapshot();
      const resp = await backendClient.sendAiChat({
        message: promptText,
        mode: 'api',
        apiKey: apiKeyInput.trim() || undefined,
        model,
        history: [],
        chartContext: {
          symbol: snap.selectedSymbol,
          timeframe: snap.activeTimeframe,
          chartType: snap.activeChartType,
          candleCount: snap.candles.length,
          activeIndicators: snap.activeIndicatorNames,
        },
      });
      return {
        reply: resp.reply || '',
        suggestedCode: resp.suggestedCode ?? null,
        error: resp.error,
      };
    },
    [apiKeyInput, getFreshChartSnapshot, model],
  );

  const handleHandoffCodeToQuant = useCallback((code: string, promptHint?: string) => {
    setQuantHandoff({
      nonce: Date.now(),
      customCode: code,
      prompt: promptHint || 'Self-heal and optimize risk parameters for this strategy',
      family: 'custom_script',
      autoRun: true,
    });
    setActiveTab('quant');
  }, []);

  const handleSwitchToBacktestLoop = useCallback((loopPrompt: string) => {
    setQuantHandoff({
      nonce: Date.now(),
      prompt: loopPrompt,
      openWizard: true,
    });
    setActiveTab('quant');
  }, []);

  const handleQuickPlotChatStrategy = useCallback(
    (code: string, nameHint?: string, existingScriptId?: string) => {
      const snap = getFreshChartSnapshot();
      if (!Array.isArray(snap.candles) || snap.candles.length === 0) {
        showToast('No candles loaded on chart yet.');
        return;
      }
      const cleaned = deterministicRepairPythonDsl(code).code || code;
      const run = runLocalPythonStrategy({
        code: cleaned,
        candles: snap.candles.map((c) => ({
          openTimeMs: c.openTimeMs,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
          ...(typeof c.buyVolume === 'number' ? { buyVolume: c.buyVolume } : {}),
          ...(typeof c.sellVolume === 'number' ? { sellVolume: c.sellVolume } : {}),
        })),
        symbol: snap.selectedSymbol,
        timeframe: snap.activeTimeframe,
        mode: /backtest\s*\(/i.test(cleaned) ? 'backtest' : 'indicator',
      });
      if (!run.ok) {
        handleHandoffCodeToQuant(cleaned, `Fix & optimize ${nameHint || 'strategy'}`);
        showToast('Detected script error — auto-healing in Backtest Loop...');
        return;
      }
      const scriptMode: 'indicator' | 'backtest' = run.backtest ? 'backtest' : 'indicator';
      const saved = upsertCustomScript({
        ...(existingScriptId ? { id: existingScriptId } : {}),
        name: nameHint || `AI · ${snap.selectedSymbol} Strategy`,
        mode: scriptMode,
        overlay: true,
        description: run.backtest
          ? `Chat Strategy · PF ${run.backtest.metrics.profitFactor.toFixed(2)} · Win ${run.backtest.metrics.winRatePct.toFixed(1)}%`
          : 'AI Generated Indicator',
        code: cleaned,
        builtin: false,
      });
      setActivePythonOverlay(saved.id, saved.name, run.plots, run.markers);
      if (run.backtest) {
        openStrategyTesterWithResult({
          scriptId: saved.id,
          scriptName: saved.name,
          symbol: snap.selectedSymbol,
          timeframe: snap.activeTimeframe,
          code: cleaned,
          runResult: run,
          updatedAtMs: Date.now(),
        });
      }
      showToast(`Plotted "${saved.name}" (${run.markers.length} signals) on ${snap.selectedSymbol}`);
    },
    [
      getFreshChartSnapshot,
      handleHandoffCodeToQuant,
      openStrategyTesterWithResult,
      setActivePythonOverlay,
      showToast,
      upsertCustomScript,
    ],
  );

  /** Real chart action: computes Swing High (Resistance), VWAP/Pivot, and Swing Low (Support) and draws them onto the chart */
  const handleMarkKeyLevelsOnChart = useCallback(
    (userPromptText = 'Mark key levels on this chart') => {
      const snap = getFreshChartSnapshot();
      const levels = computeAiChartLevels(snap.candles);
      const userMsg: ChatMessage = {
        id: `u_${Date.now()}`,
        role: 'user',
        text: userPromptText,
      };
      if (!levels) {
        setMessages((prev) => [
          ...prev,
          userMsg,
          {
            id: `a_${Date.now()}_nl`,
            role: 'assistant',
            modeUsed: 'normal',
            text: `No live candles loaded for **${snap.selectedSymbol}** yet — wait for chart data to load, then click **Mark key levels on this chart** again.`,
          },
        ]);
        return;
      }

      const instKey = (snap.selectedInstrumentId || snap.selectedSymbol || 'CHART').trim();
      const safeKey = instKey.replace(/[^a-zA-Z0-9:_-]/g, '_');
      const nowMs = Date.now();
      const baseStyle = getDefaultDrawingStyleForTool('hline');
      const vis = createDefaultDrawingVisibility();

      const specs: Array<{ id: string; price: number; label: string; color: string; lineStyle: 'dashed' | 'dotted' }> = [
        {
          id: `ai-key-res-${safeKey}`,
          price: levels.swingHigh,
          label: `AI Resistance · ${formatAiPrice(levels.swingHigh)}`,
          color: '#F23645',
          lineStyle: 'dashed',
        },
        {
          id: `ai-key-vwap-${safeKey}`,
          price: levels.vwap,
          label: `AI VWAP · ${formatAiPrice(levels.vwap)}`,
          color: '#38BDF8',
          lineStyle: 'dotted',
        },
        {
          id: `ai-key-sup-${safeKey}`,
          price: levels.swingLow,
          label: `AI Support · ${formatAiPrice(levels.swingLow)}`,
          color: '#089981',
          lineStyle: 'dashed',
        },
      ];

      // Replace prior AI-marked lines for this symbol cleanly so repeated clicks never spam duplicates
      for (const spec of specs) {
        removeDrawing(spec.id);
        const drawing: ChartDrawingObject = {
          ...baseStyle,
          id: spec.id,
          instrumentId: instKey,
          tool: 'hline',
          points: [{ timeSec: levels.anchorTimeSec, price: spec.price }],
          color: spec.color,
          lineWidth: 2,
          lineStyle: spec.lineStyle,
          text: spec.label,
          showText: true,
          textColor: spec.color,
          showPriceLabel: true,
          visibility: vis,
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
        };
        addDrawing(drawing);
      }

      const botMsg: ChatMessage = {
        id: `a_${Date.now()}_kl`,
        role: 'assistant',
        modeUsed: 'normal',
        text:
          `**Marked 3 Key Levels on ${snap.selectedSymbol} (${snap.activeTimeframe}):**\n` +
          `• **Resistance (20-bar Swing High):** \`${formatAiPrice(levels.swingHigh)}\` (Red dashed)\n` +
          `• **VWAP / Equilibrium:** \`${formatAiPrice(levels.vwap)}\` (Blue dotted — price is ${levels.vwapDistPct >= 0 ? '+' : ''}${levels.vwapDistPct.toFixed(2)}% from VWAP)\n` +
          `• **Support (20-bar Swing Low):** \`${formatAiPrice(levels.swingLow)}\` (Green dashed)\n\n` +
          `Current Bias: **${levels.trendBias}**${levels.rsi14 !== null ? ` · RSI(14) = \`${levels.rsi14.toFixed(1)}\`` : ''}. Aap in lines ko chart par drag, alert, ya delete kar sakte hain.`,
        followUps: ['Plan entry and exit', 'Rate my current setup', 'How to set Trendline & Telegram Alerts?'],
      };
      setMessages((prev) => [...prev, userMsg, botMsg]);
      showToast(`Plotted 3 key levels on ${snap.selectedSymbol}`);
    },
    [addDrawing, getFreshChartSnapshot, removeDrawing, showToast],
  );

  const sendPrompt = async (
    promptText: string,
    visionAttachment?: { dataUrl: string; base64: string; mimeType: 'image/jpeg' | 'image/png' } | null,
    fromVisionCapture = false,
  ) => {
    const trimmed = promptText.trim();
    if (!trimmed || sendingRef.current || sending || (!fromVisionCapture && capturingVision)) return;

    // Layer 2 Client Security Firewall (ALL modes — blocks DB/password/source/security/jailbreak with 0 network calls & 0 quota)
    const secGuard = checkClientSecurityGuardrail(trimmed);
    if (secGuard.blocked && secGuard.refusalReply) {
      const seqSec = ++requestSeqRef.current;
      setInputText('');
      setMessages((prev) => [
        ...prev,
        { id: `u_${Date.now()}_${seqSec}`, role: 'user', text: trimmed },
        {
          id: `a_${Date.now()}_${seqSec}_sec`,
          role: 'assistant',
          createdAtMs: Date.now(),
          modeUsed: 'normal',
          blockedBySecurity: true,
          tapeSourceLabel: 'Security Firewall',
          text: secGuard.refusalReply!,
          followUps: [
            `Analyze live OHLC, Order Bubbles, Bid/Ask, Heatmap, Orderflow & Time & Sales on ${selectedSymbol}`,
            'Big Trade Bubbles kaise kaam karte hain?',
          ],
        },
      ]);
      return;
    }

    // Intercept "Review the trade history" follow-up -> open Bottom Strategy Tester Trades tab directly
    if (!visionAttachment && /^review\s+the\s+trade\s+history$/i.test(trimmed)) {
      setInputText('');
      if (useAppStore.getState().activeStrategyTester) {
        setStrategyTesterSubTab('trades');
        if (!useAppStore.getState().isPaperBottomPanelOpen || useAppStore.getState().bottomTradingMode !== 'strategy_tester') {
          openBottomTradingMode('strategy_tester');
        }
        showToast('Opened Strategy Tester trade history');
      } else {
        showToast('No active strategy backtest — click Re-Plot to re-open Strategy Tester');
      }
      return;
    }

    // Intercept "Optimize in Backtest Loop" follow-up -> hand off latest built script into Quant 2.0
    if (!visionAttachment && /^optimize\s+in\s+backtest\s+loop$/i.test(trimmed)) {
      const latestScriptMsg = [...messages].reverse().find((m) => m.suggestedCode);
      if (latestScriptMsg?.suggestedCode) {
        setInputText('');
        handleHandoffCodeToQuant(
          latestScriptMsg.suggestedCode,
          `Optimize & verify ${latestScriptMsg.suggestedName || 'this strategy'} through 4-Pillar Gauntlet`,
        );
        return;
      }
    }

    // Intercept "mark key levels" action directly when no vision snapshot attached
    if (!visionAttachment && /mark\s+key\s+levels|plot\s+key\s+levels|draw\s+support/i.test(trimmed)) {
      setInputText('');
      handleMarkKeyLevelsOnChart(trimmed);
      return;
    }

    // Smart Quant 2.0 Routing: target-driven strategy prompts (e.g. "create a strategy above 70% winrate")
    // surface the inline Backtest Loop card right inside AI Chat (just like Vela Quant 2.0, with zero paywall!)
    if (!visionAttachment) {
      const quantIntent = detectChatQuantIntent(trimmed);
      if (quantIntent.kind === 'backtest_loop') {
        const snapLoop = getFreshChartSnapshot();
        const seqLoop = ++requestSeqRef.current;
        const userMsgLoop: ChatMessage = {
          id: `u_${Date.now()}_${seqLoop}`,
          role: 'user',
          text: trimmed,
        };
        const botMsgLoop: ChatMessage = {
          id: `a_${Date.now()}_${seqLoop}_qloop`,
          role: 'assistant',
          modeUsed: mode,
          text: `Finding a strategy that clears **${quantIntent.targetSummary}** calls for testing and iterating across multiple strategy concepts, not just writing one set of rules.`,
          quantLoopCta: {
            prompt: trimmed,
            symbol: snapLoop.selectedSymbol,
            timeframe: snapLoop.activeTimeframe,
            targetSummary: quantIntent.targetSummary,
          },
        };
        setInputText('');
        setMessages((prev) => [...prev, userMsgLoop, botMsgLoop]);
        return;
      }

      // Vela-Style 1-Prompt Live Strategy Builder:
      // Live Thinking -> Code Streaming -> Compile/Auto-Fix -> Zero-Click Chart Auto-Plot + Bottom Equity Curve Panel!
      const isQwenCoder32bSelected = mode === 'normal' && freeModel === 'qwen-coder-32b';
      if (
        isDirectStrategyBuildPrompt(trimmed) ||
        (isQwenCoder32bSelected && isQwenCoderModeBuildPrompt(trimmed))
      ) {
        const snapStrat = getFreshChartSnapshot();
        const seqBuild = ++requestSeqRef.current;
        sendingRef.current = true;
        tapeAbortRef.current?.abort();
        const buildAc = new AbortController();
        tapeAbortRef.current = buildAc;

        const userMsgId = `u_${Date.now()}_${seqBuild}`;
        const botMsgId = `a_${Date.now()}_${seqBuild}_build`;

        const initialBuildState: LiveStrategyBuildState = {
          phase: 'thinking',
          statusText: 'Thinking',
          scriptName: 'Custom Strategy',
          thoughts: ['Analyzing chart regime and strategy rules...'],
          codePreview: '',
          totalLines: 0,
          visibleLines: 0,
          problemCount: 0,
          repairCount: 0,
          elapsedSec: 1,
          compiledOk: false,
        };

        setInputText('');
        setSending(true);
        setMessages((prev) => [
          ...prev,
          { id: userMsgId, role: 'user', text: trimmed },
          {
            id: botMsgId,
            role: 'assistant',
            createdAtMs: Date.now(),
            modeUsed: mode,
            tapeSourceLabel:
              mode === 'api' && hasApiKey
                ? model
                : isQwenCoder32bSelected
                  ? 'Qwen 2.5 Coder 32B · Free'
                  : 'Strategy Builder',
            text: '',
            liveStrategyBuild: initialBuildState,
          },
        ]);

        try {
          const isTestEnv = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
          const canUseCloudCoder = mode === 'normal' && freeModel !== 'offline-guide';
          const buildRes = await runLiveStrategyBuilderPipeline({
            prompt: trimmed,
            candles: snapStrat.candles.map((c) => ({
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              ...(typeof c.buyVolume === 'number' ? { buyVolume: c.buyVolume } : {}),
              ...(typeof c.sellVolume === 'number' ? { sellVolume: c.sellVolume } : {}),
            })),
            symbol: snapStrat.selectedSymbol,
            timeframe: snapStrat.activeTimeframe,
            callLlm: mode === 'api' && hasApiKey ? callQuantLlm : undefined,
            callCloudStrategyCoder: canUseCloudCoder
              ? async (req) => {
                  const res = await requestCloudStrategyCoder({
                    ...req,
                    signal: buildAc.signal,
                  });
                  if (res.quota && mountedRef.current) {
                    setTapeQuota(res.quota);
                    setTapeAiAvailable(!res.aiUnavailable);
                  }
                  return res;
                }
              : undefined,
            forceCloudCoder: isQwenCoder32bSelected,
            stepDelayMs: isTestEnv ? 0 : 120,
            signal: buildAc.signal,
            onState: (nextBuildState) => {
              if (!mountedRef.current || seqBuild !== requestSeqRef.current || buildAc.signal.aborted) return;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === botMsgId
                    ? { ...m, liveStrategyBuild: nextBuildState, suggestedName: nextBuildState.scriptName }
                    : m,
                ),
              );
            },
          });

          if (tapeAbortRef.current === buildAc) tapeAbortRef.current = null;
          if (!mountedRef.current || seqBuild !== requestSeqRef.current || buildAc.signal.aborted) return;

          if (buildRes.blockedBySecurity) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === botMsgId
                  ? {
                      ...m,
                      blockedBySecurity: true,
                      tapeSourceLabel: 'Security Firewall',
                      liveStrategyBuild: undefined,
                      text:
                        buildRes.securityReply ||
                        '### Security Policy Notice\n\nSecurity policy ke tahat yeh request block ki gayi hai.',
                      followUps: [
                        'create volume profile strategy',
                        `Analyze live tape on ${snapStrat.selectedSymbol}`,
                      ],
                    }
                  : m,
              ),
            );
            return;
          }

          let savedId: string | undefined;
          let liveBacktestSummary: ChatMessage['liveBacktestSummary'] | undefined;

          if (buildRes.ok && buildRes.runResult.backtest) {
            const bt = buildRes.runResult.backtest;
            const symTag = `(${snapStrat.selectedSymbol})`;
            const savedScriptName = buildRes.scriptName.includes(symTag)
              ? buildRes.scriptName
              : `${buildRes.scriptName} ${symTag}`;
            const saved = upsertCustomScript({
              name: savedScriptName,
              mode: 'backtest',
              overlay: true,
              description: `Auto-built · PF ${bt.metrics.profitFactor.toFixed(2)} · Win ${bt.metrics.winRatePct.toFixed(1)}% · ${bt.metrics.totalTrades} trades`,
              code: buildRes.code,
              builtin: false,
            });
            savedId = saved.id;

            // ZERO-CLICK AUTO-PLOT ON CHART + AUTO-OPEN BOTTOM STRATEGY TESTER EQUITY CURVE!
            setActivePythonOverlay(
              saved.id,
              buildRes.scriptName,
              buildRes.runResult.plots,
              buildRes.runResult.markers,
            );
            openStrategyTesterWithResult({
              scriptId: saved.id,
              scriptName: buildRes.scriptName,
              symbol: snapStrat.selectedSymbol,
              timeframe: snapStrat.activeTimeframe,
              code: buildRes.code,
              runResult: buildRes.runResult,
              updatedAtMs: Date.now(),
            });

            liveBacktestSummary = {
              netProfitPct: bt.metrics.netProfitPct,
              profitFactor: bt.metrics.profitFactor,
              winRatePct: bt.metrics.winRatePct,
              maxDrawdownPct: bt.metrics.maxDrawdownPct,
              totalTrades: bt.metrics.totalTrades,
              symbol: snapStrat.selectedSymbol,
              timeframe: snapStrat.activeTimeframe,
            };

            showToast(
              `Plotted "${buildRes.scriptName}" (${bt.metrics.totalTrades} trades) · Strategy Tester opened`,
            );
          }

          const cleanProse = buildRes.ok
            ? [
                `### ${buildRes.summaryTitle}`,
                '',
                ...buildRes.summaryBullets.map((b) => `• ${b}`),
                '',
                '### Notes',
                ...buildRes.notesBullets.map((n) => `• ${n}`),
              ].join('\n')
            : `Could not compile strategy on **${snapStrat.selectedSymbol}** (${buildRes.runResult.error || 'load more candles and retry'}).`;

          const resolvedBadge = buildRes.synthesisSourceLabel
            ? buildRes.synthesisSourceLabel.includes('Qwen')
              ? buildRes.consumedFrom === 'paid_credit'
                ? 'Qwen 2.5 Coder · Credit'
                : 'Qwen 2.5 Coder · Free'
              : buildRes.synthesisSourceLabel
            : buildRes.quotaExceeded
              ? 'Local Blueprint · Quota Full'
              : buildRes.rateLimited
                ? 'Local Blueprint · Rate Limited'
                : buildRes.consumedFrom
                  ? 'Local Blueprint · Fallback'
                  : 'Local Blueprint · 0 Quota';

          setMessages((prev) =>
            prev.map((m) =>
              m.id === botMsgId
                ? {
                    ...m,
                    tapeSourceLabel: resolvedBadge,
                    quotaExceeded: buildRes.quotaExceeded,
                    requiresApiKey: buildRes.quotaExceeded ? true : undefined,
                    text: cleanProse,
                    suggestedCode: buildRes.code,
                    suggestedMode: 'backtest',
                    suggestedName: buildRes.scriptName,
                    builtScriptId: savedId,
                    liveStrategyBuild: buildRes.finalState,
                    liveBacktestSummary,
                    followUps: buildRes.followUps,
                  }
                : m,
            ),
          );
        } catch (err) {
          if (!mountedRef.current || seqBuild !== requestSeqRef.current) return;
          const msg = err instanceof Error ? err.message : 'Strategy build failed';
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botMsgId
                ? {
                    ...m,
                    error: msg,
                    text: `Error: ${msg}`,
                    liveStrategyBuild: m.liveStrategyBuild
                      ? {
                          ...m.liveStrategyBuild,
                          phase: 'failed',
                          statusText: msg,
                          problemCount: 1,
                          problemText: msg,
                          compiledOk: false,
                        }
                      : undefined,
                  }
                : m,
            ),
          );
        } finally {
          if (seqBuild === requestSeqRef.current) {
            sendingRef.current = false;
            if (mountedRef.current) setSending(false);
          }
        }
        return;
      }
    }

    if (mode === 'api' && !hasApiKey && !apiKeyInput.trim()) {
      setShowSettings(true);
      showToast('Enter & Save your Gemini API Key first, or switch to Free Guide Mode.');
      return;
    }

    const seq = ++requestSeqRef.current;
    sendingRef.current = true;
    const snap = getFreshChartSnapshot();
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}_${seq}`,
      role: 'user',
      createdAtMs: Date.now(),
      text: trimmed,
      imageDataUrl: visionAttachment?.dataUrl ?? null,
    };

    // Send only clean prior USER turns in history so assistant security refusals or offline docs never poison the thread
    const historyPayload = messages
      .filter((m) => m.id !== 'welcome' && m.role === 'user' && !m.blockedBySecurity)
      .slice(-6)
      .map((m) => ({ role: m.role, text: m.text }));

    const liveContext = buildAiLiveContext({
      symbol: snap.selectedSymbol,
      timeframe: snap.activeTimeframe,
      candles: snap.candles,
      paperPositions: snap.paperPositions,
      liveOrders: snap.liveOrders,
      journalEntries: snap.journalEntries,
    });

    setMessages((prev) => [...prev, userMsg]);
    setInputText('');
    setSending(true);

    try {
      // Isolated Market-Tape-Only Cloudflare Workers AI path (Free Mode + Cloud AI selected, live tape prompts only, zero DB/PII)
      if (
        mode === 'normal' &&
        freeModel !== 'offline-guide' &&
        !visionAttachment &&
        isMarketTapeAiPrompt(trimmed)
      ) {
        tapeAbortRef.current?.abort();
        const tapeAc = new AbortController();
        tapeAbortRef.current = tapeAc;
        const fpWin = historicalDataManager.getFootprintWindow(
          snap.selectedInstrumentId || snap.selectedSymbol,
          snap.activeTimeframe,
        );
        const liveFpMap =
          fpWin && fpWin.candles.length > 0
            ? new Map(fpWin.candles.map((fp) => [fp.candleOpenMs, fp]))
            : null;
        const tapeSnapshot = await collectLiveMarketTapeSnapshot({
          symbol: snap.selectedSymbol,
          instrumentId: snap.selectedInstrumentId,
          timeframe: snap.activeTimeframe,
          candles: snap.candles,
          tickerSnapshot: snap.tickerSnapshot,
          footprintMap: liveFpMap,
          orderflowMarkersSettings: useAppStore.getState().orderflowMarkersSettings,
        });
        if (seq !== requestSeqRef.current || tapeAc.signal.aborted) return;
        const tapeRes = await requestCloudTapeAiAnalysis({
          message: trimmed,
          history: historyPayload,
          tapeSnapshot,
          depth: freeModel === 'tape-ai-deep' ? 'deep' : 'fast',
          signal: tapeAc.signal,
        });
        if (tapeAbortRef.current === tapeAc) tapeAbortRef.current = null;
        if (seq !== requestSeqRef.current || tapeAc.signal.aborted) return;
        if (tapeRes.quota) {
          setTapeQuota(tapeRes.quota);
          setTapeAiAvailable(!tapeRes.aiUnavailable);
        }
        if (tapeRes.ok && tapeRes.reply) {
          const isDeepModel = tapeRes.modelUsed
            ? tapeRes.modelUsed.includes('70b')
            : freeModel === 'tape-ai-deep';
          setMessages((prev) => [
            ...prev,
            {
              id: `a_${Date.now()}_${seq}_tape`,
              role: 'assistant',
              createdAtMs: Date.now(),
              modeUsed: tapeRes.blockedBySecurity ? 'normal' : 'tape_ai',
              blockedBySecurity: Boolean(tapeRes.blockedBySecurity),
              tapeSourceLabel: tapeRes.blockedBySecurity
                ? 'Security Firewall'
                : tapeRes.consumedFrom === 'paid_credit'
                  ? isDeepModel
                    ? 'Qwen Coder 70B · Credit'
                    : 'Qwen Coder 8B · Credit'
                  : isDeepModel
                    ? 'Qwen Coder 70B · Free'
                    : 'Qwen Coder 8B · Free',
              text: tapeRes.reply!,
              followUps: tapeRes.blockedBySecurity
                ? [`Analyze live tape on ${snap.selectedSymbol}`, 'Big Trade Bubbles kaise kaam karte hain?']
                : [
                    'Mark key levels on this chart',
                    `Check trapped traders & Order Bubbles on ${snap.selectedSymbol}`,
                    `Check Bid/Ask imbalance & Heatmap walls on ${snap.selectedSymbol}`,
                  ],
            },
          ]);
          return;
        }
        if (tapeRes.quotaExceeded) {
          const lim = tapeRes.quota?.dailyLimit ?? 15;
          setMessages((prev) => [
            ...prev,
            {
              id: `a_${Date.now()}_quota`,
              role: 'assistant',
              createdAtMs: Date.now(),
              modeUsed: 'tape_ai',
              quotaExceeded: true,
              requiresApiKey: true,
              tapeSourceLabel: 'Daily Limit Reached',
              text:
                `### Daily Free Market Tape AI Limit Reached (${lim}/${lim})\n\n` +
                'Aaj ke aapke sabhi **Free Market Tape AI** messages use ho chuke hain (UTC `00:00` par automatically reset ho jayenge).\n\n' +
                '• **Option 1 — Buy AI Credits:** Extra Market Tape AI token packs add karein (coming soon — server wallet ready).\n' +
                '• **Option 2 — Connect Gemini API Key:** Apni personal Gemini key connect karein for unlimited advanced analysis & Chart Vision.',
              followUps: ['Mark key levels on this chart', 'Show all features'],
            },
          ]);
          return;
        }
        if (tapeRes.rateLimited) {
          setMessages((prev) => [
            ...prev,
            {
              id: `a_${Date.now()}_${seq}_rl`,
              role: 'assistant',
              createdAtMs: Date.now(),
              modeUsed: 'tape_ai',
              tapeSourceLabel: 'Rate Limited',
              text:
                '### Too Many Requests\n\n' +
                'Market Tape AI par short burst limit hit ho gaya hai. Kripya **10–15 seconds** wait karke dobara send karein (koi extra quota charge nahi hua hai).',
              followUps: ['Mark key levels on this chart', 'Show all features'],
            },
          ]);
          return;
        }
        // If offline / Worker AI unavailable / local test env, fall back cleanly to local live telemetry below
      }

      const isV2SupportedTf = ['1m', '5m', '15m', '30m', '1h'].includes(
        String(snap.activeTimeframe).toLowerCase(),
      );
      if (
        mode !== 'normal' &&
        !visionAttachment &&
        isV2SupportedTf &&
        v2Bridge.isActive() &&
        v2Bridge.client
      ) {
        const streamId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        setMessages((prev) => [
          ...prev,
          { id: streamId, role: 'assistant', modeUsed: 'api', text: '' },
        ]);
        let latestAccumulated = '';
        await v2Bridge.client.copilotClient.streamAnalysis(
          {
            instrumentId: toV2CanonicalInstrumentId(snap.selectedInstrumentId || snap.selectedSymbol),
            timeframe: toV2Timeframe(snap.activeTimeframe),
            prompt: trimmed,
            candles: snap.candles.slice(-120).map((c) => ({
              instrumentId: toV2CanonicalInstrumentId(c.instrumentId || snap.selectedSymbol),
              timeframe: snap.activeTimeframe,
              bucketStartMs: c.openTimeMs,
              updatedAtMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              tradeCount: 1,
              isFinal: Boolean(c.isComplete),
            })),
          },
          {
            onChunk: (_delta, accumulated) => {
              if (seq !== requestSeqRef.current) return;
              latestAccumulated = accumulated;
              setMessages((prev) =>
                prev.map((m) => (m.id === streamId ? { ...m, text: accumulated } : m)),
              );
            },
            onDone: () => {
              if (seq !== requestSeqRef.current) return;
              const codeMatch = /```(?:python|py)?\s*\n([\s\S]*?)```/i.exec(latestAccumulated);
              if (codeMatch) {
                const suggestedCode = codeMatch[1].trim();
                const suggestedMode: 'indicator' | 'backtest' = /backtest\s*\(/i.test(suggestedCode)
                  ? 'backtest'
                  : 'indicator';
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === streamId
                      ? {
                          ...m,
                          suggestedCode,
                          suggestedMode,
                          suggestedName: inferDraftName(trimmed, suggestedMode),
                        }
                      : m,
                  ),
                );
              }
            },
            onError: (_code, msg) => {
              if (seq !== requestSeqRef.current) return;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === streamId ? { ...m, error: msg, text: m.text || `Error: ${msg}` } : m,
                ),
              );
            },
          },
        );
        return;
      }

      const resp = await backendClient.sendAiChat({
        message: trimmed,
        mode,
        apiKey: apiKeyInput.trim() || undefined,
        model,
        history: historyPayload,
        ...(visionAttachment
          ? { imageBase64: visionAttachment.base64, imageMimeType: visionAttachment.mimeType }
          : {}),
        chartContext: {
          symbol: snap.selectedSymbol,
          timeframe: snap.activeTimeframe,
          chartType: snap.activeChartType,
          candleCount: snap.candles.length,
          activeIndicators: snap.activeIndicatorNames,
          liveSnapshotText: liveContext.liveSnapshotText,
          positionsSummary: liveContext.positionsSummary,
          journalSummary: liveContext.journalSummary,
        },
      });
      if (seq !== requestSeqRef.current) return;

      let liveBacktestSummary: ChatMessage['liveBacktestSummary'] | undefined;
      if (resp.suggestedCode && /backtest\s*\(/i.test(resp.suggestedCode) && snap.candles.length >= 20) {
        try {
          const cleaned = deterministicRepairPythonDsl(resp.suggestedCode).code || resp.suggestedCode;
          const quickRun = runLocalPythonStrategy({
            code: cleaned,
            candles: snap.candles.map((c) => ({
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              ...(typeof c.buyVolume === 'number' ? { buyVolume: c.buyVolume } : {}),
              ...(typeof c.sellVolume === 'number' ? { sellVolume: c.sellVolume } : {}),
            })),
            symbol: snap.selectedSymbol,
            timeframe: snap.activeTimeframe,
            mode: 'backtest',
          });
          if (quickRun.ok && quickRun.backtest) {
            liveBacktestSummary = {
              netProfitPct: quickRun.backtest.metrics.netProfitPct,
              profitFactor: quickRun.backtest.metrics.profitFactor,
              winRatePct: quickRun.backtest.metrics.winRatePct,
              maxDrawdownPct: quickRun.backtest.metrics.maxDrawdownPct,
              totalTrades: quickRun.backtest.metrics.totalTrades,
              symbol: snap.selectedSymbol,
              timeframe: snap.activeTimeframe,
            };
          }
        } catch {
          // Non-critical preview evaluation
        }
      }

      const botMsg: ChatMessage = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        createdAtMs: Date.now(),
        text: resp.reply || (resp.error ? `Error: ${resp.error}` : 'No response received.'),
        modeUsed: resp.modeUsed,
        suggestedCode: resp.suggestedCode ?? null,
        suggestedMode: resp.suggestedMode || 'indicator',
        suggestedName: resp.suggestedCode
          ? inferDraftName(trimmed, resp.suggestedMode || 'indicator')
          : undefined,
        liveBacktestSummary,
        requiresApiKey: Boolean(resp.requiresApiKey),
        followUps: Array.isArray(resp.followUps) ? resp.followUps : undefined,
        error: resp.error,
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (!isAbort) {
        const msg = err instanceof Error ? err.message : String(err || 'AI request failed');
        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}_err`,
            role: 'assistant',
            modeUsed: mode,
            text: `Error: ${msg}`,
            error: msg,
          },
        ]);
      }
    } finally {
      if (seq === requestSeqRef.current) {
        sendingRef.current = false;
        if (mountedRef.current) {
          setSending(false);
        }
      }
    }
  };

  const handleAnalyzeChartVision = async () => {
    if (sendingRef.current || sending || capturingVision) return;
    const seqBefore = requestSeqRef.current;
    setCapturingVision(true);
    try {
      const snapCtx = getFreshChartSnapshot();
      const draftSnapshot = inputText.trim();
      const snap = await captureActiveChartDataUrl({
        symbol: snapCtx.selectedSymbol,
        timeframe: snapCtx.activeTimeframe,
        maxWidth: 1024,
        quality: 0.78,
      });
      if (!mountedRef.current || seqBefore !== requestSeqRef.current) return;
      const prompt =
        draftSnapshot ||
        `Analyze current chart structure on ${snapCtx.selectedSymbol} (${snapCtx.activeTimeframe})`;
      await sendPrompt(prompt, snap, true);
    } catch (err) {
      if (!mountedRef.current || seqBefore !== requestSeqRef.current) return;
      const msg = err instanceof Error ? err.message : 'Chart snapshot failed';
      showToast(msg);
    } finally {
      if (mountedRef.current) {
        setCapturingVision(false);
      }
    }
  };

  const handleCopyCode = async (msgId: string, code: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      }
      if (!mountedRef.current) return;
      setCopiedMsgId(msgId);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        if (!mountedRef.current) return;
        setCopiedMsgId((prev) => (prev === msgId ? null : prev));
      }, 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  if (!isVisible) return null;

  const panelBody = (
    <div
      data-testid={isRightDocked || embedded ? 'ai-assistant-modal' : undefined}
      data-dock-side={isRightDocked ? 'right' : embedded ? 'embedded' : 'modal'}
      style={
        isRightDocked
          ? {
              position: 'relative',
              width: aiAssistantPanelWidth,
              minWidth: 340,
              maxWidth: '58vw',
              height: '100%',
              flexShrink: 0,
              backgroundColor: palette.bg,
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
                backgroundColor: palette.bg,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                color: palette.text,
              }
            : {
                width: 'min(480px, 95vw)',
                height: 'min(680px, 86vh)',
                backgroundColor: palette.bg,
                border: `1px solid ${palette.border}`,
                borderRadius: 14,
                boxShadow: '0 24px 64px rgba(0, 0, 0, 0.56)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                color: palette.text,
              }
      }
    >
      {/* Left Vertical Resize Handle Pill (matching reference split layout) */}
      {isRightDocked && (
        <div
          data-testid="ai-assistant-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Insiderview AI panel"
          onMouseDown={(e) => {
            e.preventDefault();
            resizeDragRef.current = { startX: e.clientX, startW: aiAssistantPanelWidth };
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

      {/* Unified Minimal Row 1: Insiderview AI Header (no separate Quant Agent tab) + Quick Actions */}
      <div
        style={{
          height: 36,
          padding: '0 10px 0 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          borderBottom: `1px solid ${palette.border}`,
          backgroundColor: palette.bg,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          {activeTab === 'quant' ? (
            <button
              type="button"
              data-testid="ai-tab-chat-btn"
              onClick={() => setActiveTab('chat')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '3px 8px',
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                background: palette.panel,
                color: isLight ? '#0F172A' : '#F4F4F5',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <span>← Chat</span>
            </button>
          ) : (
            <Sparkles size={13.5} color="#38BDF8" style={{ flexShrink: 0 }} />
          )}
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: isLight ? '#0F172A' : '#F4F4F5',
              letterSpacing: '-0.01em',
              whiteSpace: 'nowrap',
            }}
          >
            {activeTab === 'quant' ? 'Backtest Loop' : 'Insiderview AI'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
          <button
            type="button"
            data-testid="ai-header-new-chat-btn"
            onClick={() => {
              setActiveTab('chat');
              handleStartNewChat();
            }}
            title="New chat"
            aria-label="New chat"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 6,
              border: 'none',
              backgroundColor: 'transparent',
              color: palette.subText,
              cursor: 'pointer',
            }}
          >
            <Plus size={15} />
          </button>

          <button
            type="button"
            data-testid="ai-open-user-manual-btn"
            onClick={() => setUserManualModalOpen(true)}
            title="User Manual"
            aria-label="Open Insiderview User Manual"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 6,
              border: 'none',
              backgroundColor: 'transparent',
              color: palette.subText,
              cursor: 'pointer',
            }}
          >
            <BookOpen size={13} />
          </button>

          <button
            type="button"
            data-testid="ai-assistant-close-btn"
            onClick={handleClose}
            aria-label="Close Insiderview AI"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 6,
              border: 'none',
              backgroundColor: 'transparent',
              color: palette.subText,
              cursor: 'pointer',
            }}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Antigravity-Style Row 2: Slim Conversation Strip (Previous Chats + Title | Delete + API Settings + Free/API) */}
      <div
        style={{
          height: 36,
          padding: '0 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          borderBottom: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <div ref={chatMenuRef} style={{ position: 'relative', minWidth: 0 }}>
            <button
              type="button"
              data-testid="ai-new-chat-menu-btn"
              onClick={() => {
                setSessionSearch('');
                setChatMenuOpen((v) => !v);
              }}
              title="Previous chats & history"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '3px 6px 3px 2px',
                borderRadius: 6,
                border: 'none',
                background: chatMenuOpen ? palette.pillBg : 'transparent',
                color: isLight ? '#0F172A' : '#E4E4E7',
                fontSize: 12.5,
                fontWeight: 600,
                cursor: 'pointer',
                maxWidth: 185,
              }}
            >
              <PanelLeft size={14} color={palette.subText} style={{ flexShrink: 0 }} />
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {activeChatTitle}
              </span>
              <ChevronDown size={13} color={palette.subText} style={{ flexShrink: 0 }} />
            </button>

            {chatMenuOpen && (
              <div
                data-testid="ai-chat-sessions-menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  width: 270,
                  backgroundColor: palette.panel,
                  border: `1px solid ${palette.border}`,
                  borderRadius: 10,
                  boxShadow: '0 16px 40px rgba(0,0,0,0.45)',
                  padding: 7,
                  zIndex: 45,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                <button
                  type="button"
                  data-testid="ai-start-new-chat-btn"
                  onClick={handleStartNewChat}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '7px 9px',
                    borderRadius: 7,
                    border: `1px solid ${palette.border}`,
                    background: palette.pillBg,
                    color: isLight ? '#0F172A' : '#F4F4F5',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <MessageSquarePlus size={13.5} color="#38BDF8" />
                  <span>New chat</span>
                </button>

                {sessions.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '4px 8px',
                      borderRadius: 7,
                      border: `1px solid ${palette.border}`,
                      backgroundColor: palette.bg,
                    }}
                  >
                    <Search size={12} color={palette.subText} />
                    <input
                      type="text"
                      data-testid="ai-search-sessions-input"
                      value={sessionSearch}
                      onChange={(e) => setSessionSearch(e.target.value)}
                      placeholder="Search previous chats..."
                      style={{
                        flex: 1,
                        minWidth: 0,
                        border: 'none',
                        background: 'transparent',
                        color: palette.text,
                        fontSize: 11.5,
                        outline: 'none',
                      }}
                    />
                  </div>
                )}

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '3px 6px 1px',
                  }}
                >
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      color: palette.subText,
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    Previous Chats ({sessions.length})
                  </span>
                  {sessions.length > 0 && (
                    <button
                      type="button"
                      data-testid="ai-clear-all-sessions-btn"
                      onClick={handleClearAllSessions}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: '#F23645',
                        fontSize: 10.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      Delete all
                    </button>
                  )}
                </div>

                {sessions.length === 0 ? (
                  <div style={{ padding: '8px 6px', fontSize: 11.5, color: palette.subText }}>
                    No previous chats yet. Start a new chat to archive this conversation.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 220, overflowY: 'auto' }}>
                    {sessions
                      .filter((s) =>
                        !sessionSearch.trim()
                          ? true
                          : s.title.toLowerCase().includes(sessionSearch.trim().toLowerCase()),
                      )
                      .map((s) => (
                        <div
                          key={s.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            borderRadius: 7,
                            padding: '2px 4px 2px 2px',
                            background: s.id === activeSessionId ? palette.pillBg : 'transparent',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => handleSelectSession(s)}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              padding: '5px 7px',
                              border: 'none',
                              background: 'transparent',
                              color: isLight ? '#0F172A' : '#E4E4E7',
                              fontSize: 12,
                              textAlign: 'left',
                              cursor: 'pointer',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 1,
                            }}
                          >
                            <span
                              style={{
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {s.title}
                            </span>
                            <span style={{ fontSize: 10, color: palette.subText }}>
                              {formatRelativeChatTime(s.updatedAtMs)}
                            </span>
                          </button>
                          <button
                            type="button"
                            data-testid={`ai-delete-session-btn-${s.id}`}
                            title="Delete chat"
                            aria-label={`Delete chat ${s.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteSession(s.id);
                            }}
                            className="ind-action-btn danger"
                            style={{
                              width: 24,
                              height: 24,
                              borderRadius: 5,
                              border: 'none',
                              background: 'transparent',
                              color: palette.subText,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                          >
                            <SolidTrashIcon size={12} />
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {tapeQuota && mode === 'normal' && activeTab === 'chat' && (
            <span
              data-testid="ai-tape-quota-badge"
              title={
                `Cloudflare Market Tape AI (${tapeAiAvailable ? 'Active' : 'Fallback'}): ` +
                `${tapeQuota.dailyRemaining}/${tapeQuota.dailyLimit} free left today (resets 00:00 UTC)` +
                (tapeQuota.paidCredits > 0 ? ` · ${tapeQuota.paidCredits} paid credits` : '')
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 6px',
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panelAlt,
                color:
                  tapeQuota.dailyRemaining === 0 && tapeQuota.paidCredits === 0
                    ? '#F59E0B'
                    : '#38BDF8',
                fontSize: 10,
                fontWeight: 600,
                whiteSpace: 'nowrap',
              }}
            >
              <Activity size={10} />
              <span>
                {tapeQuota.dailyRemaining}/{tapeQuota.dailyLimit}
                {tapeQuota.paidCredits > 0 ? ` +${tapeQuota.paidCredits}` : ''}
              </span>
            </span>
          )}

          {hasConversation && activeTab === 'chat' && (
            <button
              type="button"
              data-testid="ai-clear-history-btn"
              onClick={handleClearChat}
              title="Delete current chat"
              aria-label="Delete current chat"
              className="ind-action-btn danger"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 24,
                height: 24,
                borderRadius: 5,
                border: 'none',
                backgroundColor: 'transparent',
                color: palette.subText,
                cursor: 'pointer',
              }}
            >
              <SolidTrashIcon size={12.5} />
            </button>
          )}

          {mode === 'api' && (
            <button
              type="button"
              data-testid="ai-settings-toggle-btn"
              onClick={() => setShowSettings((v) => !v)}
              title={hasApiKey ? 'Gemini API Key Ready — click to edit' : 'Gemini API Key Settings'}
              aria-label="Gemini API Key Settings"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                minWidth: 24,
                height: 24,
                borderRadius: 6,
                border: 'none',
                background: showSettings ? palette.pillBg : 'transparent',
                color: hasApiKey ? '#10B981' : palette.subText,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                padding: hasApiKey ? '0 5px' : 0,
                whiteSpace: 'nowrap',
              }}
            >
              <Settings size={13} />
              {hasApiKey && <span>API Key Ready</span>}
            </button>
          )}

          <div
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 7,
              backgroundColor: palette.panelAlt,
              border: `1px solid ${palette.border}`,
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              data-testid="ai-mode-normal-btn"
              onClick={() => {
                userSelectedModeRef.current = true;
                setMode('normal');
                setShowSettings(false);
              }}
              style={{
                padding: '2px 7px',
                fontSize: 10.5,
                fontWeight: 600,
                borderRadius: 5,
                border: 'none',
                cursor: 'pointer',
                backgroundColor: mode === 'normal' ? (isLight ? '#0F172A' : '#2E323D') : 'transparent',
                color: mode === 'normal' ? '#FFFFFF' : palette.subText,
              }}
            >
              Free
            </button>
            <button
              type="button"
              data-testid="ai-mode-api-btn"
              onClick={() => {
                userSelectedModeRef.current = true;
                setMode('api');
                if (!hasApiKey) setShowSettings(true);
              }}
              style={{
                padding: '2px 7px',
                fontSize: 10.5,
                fontWeight: 600,
                borderRadius: 5,
                border: 'none',
                cursor: 'pointer',
                backgroundColor: mode === 'api' ? '#059669' : 'transparent',
                color: mode === 'api' ? '#FFFFFF' : palette.subText,
              }}
            >
              API
            </button>
          </div>
        </div>
      </div>

      {/* Collapsible API Settings Drawer (strictly visible only in API Mode) */}
      {mode === 'api' && showSettings && (
        <div
          data-testid="ai-settings-drawer"
          style={{
            padding: '10px 14px',
            backgroundColor: palette.panelAlt,
            borderBottom: `1px solid ${palette.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: palette.subText }}>
            <KeyRound size={13} color={palette.accent} />
            <span>Gemini API Key (Optional — Free Mode works without any key):</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <input
              ref={apiKeyInputRef}
              type="password"
              data-testid="ai-api-key-input"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={hasApiKey ? `Saved (${maskedKey}) — enter new key` : 'Paste AIza... Gemini API key'}
              style={{
                flex: '1 1 170px',
                minWidth: 140,
                padding: '6px 9px',
                borderRadius: 7,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panel,
                color: palette.text,
                fontSize: 12,
                outline: 'none',
              }}
            />
            <select
              data-testid="ai-model-select"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              style={{
                padding: '6px 8px',
                borderRadius: 7,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panel,
                color: palette.text,
                fontSize: 11.5,
              }}
            >
              {supportedModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="ai-save-config-btn"
              disabled={savingConfig}
              onClick={() => handleSaveConfig(false)}
              style={{
                padding: '6px 12px',
                borderRadius: 7,
                border: 'none',
                backgroundColor: '#059669',
                color: '#FFFFFF',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: savingConfig ? 'wait' : 'pointer',
              }}
            >
              {savingConfig ? 'Saving...' : 'Save'}
            </button>
            {hasApiKey && (
              <button
                type="button"
                data-testid="ai-clear-config-btn"
                disabled={savingConfig}
                onClick={() => handleSaveConfig(true)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '6px 9px',
                  borderRadius: 7,
                  border: `1px solid ${palette.border}`,
                  backgroundColor: 'transparent',
                  color: '#F87171',
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                <Trash2 size={12} />
                <span>Clear</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Toast Banner */}
      {toastMsg && (
        <div
          data-testid="ai-toast-banner"
          style={{
            padding: '6px 14px',
            backgroundColor: isLight ? '#EFF6FF' : 'rgba(41, 98, 255, 0.14)',
            borderBottom: `1px solid ${palette.border}`,
            color: isLight ? '#1D4ED8' : '#7DD3FC',
            fontSize: 11.5,
            fontWeight: 500,
            flexShrink: 0,
          }}
        >
          {toastMsg}
        </div>
      )}

      {/* Main Content Area: Autonomous Quant Agent OR Chat Thread + Composer */}
      {activeTab === 'quant' ? (
        <QuantAgentPanel
          isLight={isLight}
          palette={palette}
          selectedSymbol={selectedSymbol}
          selectedInstrumentId={selectedInstrumentId}
          activeTimeframe={activeTimeframe}
          hasApiKey={hasApiKey}
          apiModeEnabled={mode === 'api'}
          getFreshCandles={getFreshQuantCandles}
          callLlm={mode === 'api' && hasApiKey ? callQuantLlm : undefined}
          pendingHandoff={quantHandoff}
          onConsumeHandoff={handleConsumeQuantHandoff}
          onShowToast={showToast}
        />
      ) : (
        <>
      <div
        ref={scrollRef}
        data-testid="ai-messages-list"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: hasConversation ? '14px' : '24px 20px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: hasConversation ? 'flex-start' : 'center',
          gap: hasConversation ? 12 : 10,
        }}
      >
        {!hasConversation ? (
          <div
            data-testid="ai-welcome-hero"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: 8,
              padding: '0 6px',
            }}
          >
            <div
              style={{
                fontSize: 15,
                fontWeight: 600,
                lineHeight: 1.4,
                color: isLight ? '#0F172A' : '#E4E4E7',
                letterSpacing: '-0.01em',
              }}
            >
              Ask anything about {selectedSymbol}
            </div>
            <div
              style={{
                fontSize: 12,
                lineHeight: 1.55,
                color: palette.subText,
                maxWidth: 270,
              }}
            >
              Analyze live chart &amp; orderflow, mark key levels, or describe any strategy to build and backtest.
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexWrap: 'wrap',
                gap: 6,
                marginTop: 6,
                fontSize: 11.5,
                color: palette.subText,
              }}
            >
              <button
                type="button"
                data-testid="ai-read-live-tape-btn"
                onClick={() =>
                  void sendPrompt(
                    `Analyze live OHLC, Order Bubbles, Bid/Ask, Heatmap, Orderflow and Time & Sales on ${selectedSymbol} (${activeTimeframe})`,
                  )
                }
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: '#38BDF8',
                  fontSize: 11.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                  padding: '2px 4px',
                }}
              >
                Read live tape
              </button>
              <span style={{ opacity: 0.4 }}>·</span>
              <button
                type="button"
                data-testid="ai-mark-key-levels-btn"
                onClick={() => handleMarkKeyLevelsOnChart('Mark key levels on this chart')}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: palette.subText,
                  fontSize: 11.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                  padding: '2px 4px',
                }}
              >
                Mark key levels
              </button>
              <span style={{ opacity: 0.4 }}>·</span>
              <button
                type="button"
                onClick={() => void sendPrompt('create volume profile strategy')}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: palette.subText,
                  fontSize: 11.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                  padding: '2px 4px',
                }}
              >
                Volume profile strategy
              </button>
            </div>
          </div>
        ) : (
          messages
            .filter((m) => m.id !== 'welcome')
            .map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  style={
                    isUser
                      ? {
                          alignSelf: 'flex-end',
                          maxWidth: '88%',
                          backgroundColor: palette.userBubble,
                          border: `1px solid ${palette.border}`,
                          borderRadius: 10,
                          padding: '8px 12px',
                        }
                      : {
                          alignSelf: 'stretch',
                          width: '100%',
                          backgroundColor: 'transparent',
                          padding: '4px 2px 6px',
                        }
                  }
                >
                  {msg.imageDataUrl && (
                    <img
                      data-testid="ai-vision-thumb"
                      src={msg.imageDataUrl}
                      alt="Attached chart snapshot"
                      style={{
                        width: '100%',
                        maxHeight: 150,
                        objectFit: 'cover',
                        borderRadius: 8,
                        marginBottom: 8,
                        border: `1px solid ${palette.border}`,
                        display: 'block',
                      }}
                    />
                  )}

                  {!isUser && msg.liveStrategyBuild && (
                    <LiveStrategyBuildCard
                      build={msg.liveStrategyBuild}
                      code={msg.suggestedCode || msg.liveStrategyBuild.codePreview}
                      isLight={isLight}
                      border={palette.border}
                      subText={palette.subText}
                      metrics={msg.liveBacktestSummary}
                      onAddToChart={() =>
                        handleQuickPlotChatStrategy(
                          msg.suggestedCode || msg.liveStrategyBuild!.codePreview,
                          msg.suggestedName || msg.liveStrategyBuild!.scriptName,
                          msg.builtScriptId,
                        )
                      }
                      onViewEquityCurve={() => {
                        const st = useAppStore.getState();
                        if (
                          !st.activeStrategyTester ||
                          (msg.builtScriptId && st.activeStrategyTester.scriptId !== msg.builtScriptId)
                        ) {
                          handleQuickPlotChatStrategy(
                            msg.suggestedCode || msg.liveStrategyBuild!.codePreview,
                            msg.suggestedName || msg.liveStrategyBuild!.scriptName,
                            msg.builtScriptId,
                          );
                          return;
                        }
                        setStrategyTesterSubTab('overview');
                        if (!st.isPaperBottomPanelOpen || st.bottomTradingMode !== 'strategy_tester') {
                          openBottomTradingMode('strategy_tester');
                        }
                      }}
                      onOptimizeInQuant={() =>
                        handleHandoffCodeToQuant(
                          msg.suggestedCode || msg.liveStrategyBuild!.codePreview,
                          `Self-heal & optimize ${msg.suggestedName || msg.liveStrategyBuild!.scriptName}`,
                        )
                      }
                      onOpenInCustomScript={() =>
                        openPythonStudioWithDraft({
                          id: msg.builtScriptId,
                          code: msg.suggestedCode || msg.liveStrategyBuild!.codePreview,
                          mode: 'backtest',
                          name: msg.suggestedName || msg.liveStrategyBuild!.scriptName,
                        })
                      }
                    />
                  )}

                  {msg.text && (
                    <div
                      style={{
                        fontSize: 13,
                        lineHeight: 1.62,
                        color:
                          msg.error && !msg.suggestedCode
                            ? '#F87171'
                            : isUser
                              ? isLight
                                ? '#0F172A'
                                : '#F4F4F5'
                              : palette.text,
                      }}
                    >
                      {isUser ? msg.text : renderAntigravityMarkdown(msg.text, isLight)}
                    </div>
                  )}

                  {/* Clean Inline "Connect Gemini API" / "Buy AI Credits" Action Card */}
                  {!isUser && (msg.quotaExceeded || (msg.requiresApiKey && !hasApiKey)) && (
                    <div
                      data-testid={msg.quotaExceeded ? 'ai-quota-exceeded-card' : 'ai-connect-gemini-api-card'}
                      style={{
                        marginTop: 10,
                        padding: '10px 12px',
                        borderRadius: 9,
                        backgroundColor: palette.panel,
                        border: `1px solid ${msg.quotaExceeded ? 'rgba(245, 158, 11, 0.42)' : palette.border}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <KeyRound size={14} color="#E8C57B" style={{ flexShrink: 0 }} />
                        <div style={{ fontSize: 11.5, color: palette.text }}>
                          <strong style={{ color: isLight ? '#0F172A' : '#F4F4F5' }}>
                            {msg.quotaExceeded ? 'Need more Tape AI chats?' : 'Gemini API Mode'}
                          </strong>
                          <span style={{ color: palette.subText }}>
                            {msg.quotaExceeded
                              ? ' — Top up AI Credits or connect your Gemini API Key'
                              : ' — Connect key for deep AI analysis & custom answers'}
                          </span>
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {msg.quotaExceeded && (
                          <button
                            type="button"
                            data-testid="ai-buy-credits-btn"
                            onClick={() =>
                              showToast(
                                'AI Credit packs checkout is coming soon. Daily free quota resets at 00:00 UTC, or connect your Gemini API Key now!',
                              )
                            }
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              padding: '5px 10px',
                              borderRadius: 7,
                              border: `1px solid ${palette.border}`,
                              backgroundColor: palette.panelAlt,
                              color: '#E8C57B',
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            <span>Buy Credits</span>
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="ai-connect-gemini-api-cta-btn"
                          onClick={handleOpenConnectGeminiApi}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '5px 11px',
                            borderRadius: 7,
                            border: 'none',
                            backgroundColor: isLight ? '#0F172A' : '#F4F4F5',
                            color: isLight ? '#FFFFFF' : '#0F172A',
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          <KeyRound size={11} />
                          <span>Connect Gemini API Key</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Inline Quant 2.0 Backtest Loop Handoff Card (matches live Vela UX, zero paywall!) */}
                  {!isUser && msg.quantLoopCta && (
                    <div
                      data-testid="ai-backtest-loop-cta-card"
                      style={{
                        marginTop: 10,
                        padding: '11px 12px',
                        borderRadius: 10,
                        backgroundColor: isLight ? '#F8FAFC' : '#0D1119',
                        border: `1px solid ${isLight ? '#CBD5E1' : '#1E2636'}`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 9,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                        <div
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 7,
                            backgroundColor: isLight ? '#E2E8F0' : '#1B2335',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                            marginTop: 1,
                          }}
                        >
                          <RefreshCw size={13} color="#38BDF8" />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700, color: palette.text }}>
                            This is a job for the backtest loop
                          </div>
                          <div style={{ fontSize: 11, color: palette.subText, marginTop: 2, lineHeight: 1.4 }}>
                            Iterate and backtest <strong style={{ color: palette.text }}>{msg.quantLoopCta.symbol} {msg.quantLoopCta.timeframe}</strong> strategy versions toward <strong style={{ color: '#38BDF8' }}>{msg.quantLoopCta.targetSummary}</strong>.
                          </div>
                          <div style={{ fontSize: 10.5, color: '#10B981', fontWeight: 600, marginTop: 3 }}>
                            Runs locally on Insiderview Quant 2.0 · Configure your plan &amp; Unseen OOS split.
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        data-testid="ai-switch-backtest-loop-btn"
                        onClick={() => handleSwitchToBacktestLoop(msg.quantLoopCta!.prompt)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          padding: '7px 12px',
                          borderRadius: 8,
                          border: 'none',
                          backgroundColor: isLight ? '#0F172A' : '#F8FAFC',
                          color: isLight ? '#FFFFFF' : '#0F172A',
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                          alignSelf: 'flex-start',
                        }}
                      >
                        <RefreshCw size={12} />
                        <span>Switch to backtest agent loop</span>
                      </button>
                    </div>
                  )}

                  {!isUser && (!msg.suggestedCode || Boolean(msg.liveStrategyBuild)) && !msg.quantLoopCta && msg.followUps && msg.followUps.length > 0 && (
                    <div
                      data-testid={`ai-followups-${msg.id}`}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 6,
                        marginTop: 10,
                      }}
                    >
                      {msg.followUps.slice(0, msg.liveStrategyBuild ? 3 : 2).map((q) => (
                        <button
                          key={q}
                          type="button"
                          onClick={() => void sendPrompt(q)}
                          style={{
                            padding: '4px 10px',
                            borderRadius: 999,
                            border: `1px solid ${palette.border}`,
                            backgroundColor: 'transparent',
                            color: palette.subText,
                            fontSize: 11,
                            fontWeight: 500,
                            cursor: 'pointer',
                          }}
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                  )}

                  {msg.suggestedCode && !msg.liveStrategyBuild && (
                    <div
                      data-testid={`ai-code-card-${msg.id}`}
                      style={{
                        marginTop: 10,
                        borderRadius: 8,
                        overflow: 'hidden',
                        border: `1px solid ${palette.border}`,
                        backgroundColor: palette.codeBg,
                      }}
                    >
                      <div
                        style={{
                          padding: '6px 10px',
                          borderBottom: `1px solid rgba(148,163,184,0.18)`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          backgroundColor: 'rgba(15, 23, 42, 0.9)',
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11,
                            color: '#38BDF8',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                          }}
                        >
                          <Code2 size={12} />
                          Custom Script ({msg.suggestedMode === 'backtest' ? 'Strategy' : 'Indicator'})
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            data-testid="ai-chat-plot-strategy-btn"
                            onClick={() =>
                              handleQuickPlotChatStrategy(
                                msg.suggestedCode || '',
                                msg.suggestedName,
                              )
                            }
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 8px',
                              borderRadius: 5,
                              border: 'none',
                              backgroundColor: '#10B981',
                              color: '#FFFFFF',
                              fontSize: 10.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <TrendingUp size={10} />
                            <span>Add to chart</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopyCode(msg.id, msg.suggestedCode || '')}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 7px',
                              borderRadius: 5,
                              border: '1px solid rgba(148,163,184,0.24)',
                              backgroundColor: '#1E293B',
                              color: '#E2E8F0',
                              fontSize: 10.5,
                              cursor: 'pointer',
                            }}
                          >
                            {copiedMsgId === msg.id ? <Check size={11} color="#34D399" /> : <Copy size={11} />}
                            <span>{copiedMsgId === msg.id ? 'Copied' : 'Copy'}</span>
                          </button>
                          <button
                            type="button"
                            data-testid="ai-handoff-quant-btn"
                            onClick={() =>
                              handleHandoffCodeToQuant(
                                msg.suggestedCode || '',
                                `Self-heal & optimize ${msg.suggestedName || 'this strategy'}`,
                              )
                            }
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 8px',
                              borderRadius: 5,
                              border: '1px solid rgba(139, 92, 246, 0.45)',
                              backgroundColor: 'rgba(124, 58, 237, 0.25)',
                              color: '#DDD6FE',
                              fontSize: 10.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            <Cpu size={10} />
                            <span>Optimize</span>
                          </button>
                          <button
                            type="button"
                            data-testid="ai-load-python-studio-btn"
                            onClick={() => {
                              openPythonStudioWithDraft({
                                code: msg.suggestedCode || '',
                                mode: msg.suggestedMode || 'indicator',
                                name: msg.suggestedName,
                              });
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 9px',
                              borderRadius: 5,
                              border: 'none',
                              backgroundColor: palette.accent,
                              color: '#FFFFFF',
                              fontSize: 10.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            <Play size={10} />
                            <span>Open in Custom Script</span>
                          </button>
                        </div>
                      </div>
                      {msg.liveBacktestSummary && (
                        <div
                          data-testid="ai-chat-live-backtest-strip"
                          style={{
                            padding: '6px 10px',
                            borderBottom: '1px solid rgba(148,163,184,0.16)',
                            backgroundColor: 'rgba(16, 185, 129, 0.08)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 8,
                            fontSize: 10.5,
                            color: '#CBD5E1',
                          }}
                        >
                          <span style={{ color: '#34D399', fontWeight: 700 }}>
                            Live Backtest ({msg.liveBacktestSummary.symbol} {msg.liveBacktestSummary.timeframe}):
                          </span>
                          <span>
                            Net{' '}
                            <strong style={{ color: msg.liveBacktestSummary.netProfitPct >= 0 ? '#34D399' : '#FB7185' }}>
                              {msg.liveBacktestSummary.netProfitPct >= 0 ? '+' : ''}
                              {msg.liveBacktestSummary.netProfitPct.toFixed(2)}%
                            </strong>
                            {' · '}PF <strong>{msg.liveBacktestSummary.profitFactor.toFixed(2)}</strong>
                            {' · '}Win <strong>{msg.liveBacktestSummary.winRatePct.toFixed(1)}%</strong>
                            {' · '}DD <strong>{msg.liveBacktestSummary.maxDrawdownPct.toFixed(1)}%</strong>
                            {' · '}
                            <strong>{msg.liveBacktestSummary.totalTrades}</strong> trades
                          </span>
                        </div>
                      )}
                      <pre
                        style={{
                          margin: 0,
                          padding: 10,
                          fontSize: 11.5,
                          lineHeight: 1.45,
                          color: '#E2E8F0',
                          overflowX: 'auto',
                          maxHeight: 220,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                        }}
                      >
                        {msg.suggestedCode}
                      </pre>
                    </div>
                  )}

                  {/* Antigravity-Style Subtle Footer Strip under Assistant Prose (Copy + Timestamp + Mode) */}
                  {!isUser && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        marginTop: 8,
                        fontSize: 11,
                        color: palette.subText,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => void handleCopyReplyText(msg.id, msg.text)}
                        title="Copy reply"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          border: 'none',
                          background: 'transparent',
                          color: copiedReplyId === msg.id ? '#10B981' : palette.subText,
                          fontSize: 11,
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        {copiedReplyId === msg.id ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                      <span>{formatRelativeChatTime(msg.createdAtMs)}</span>
                      {(msg.tapeSourceLabel || msg.modeUsed === 'api' || msg.modeUsed === 'tape_ai') && (
                        <>
                          <span style={{ opacity: 0.45 }}>·</span>
                          <span
                            style={{
                              opacity: 0.85,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              color: msg.blockedBySecurity
                                ? '#F59E0B'
                                : msg.modeUsed === 'tape_ai'
                                  ? '#38BDF8'
                                  : undefined,
                            }}
                          >
                            {msg.blockedBySecurity && <ShieldCheck size={11} />}
                            {msg.tapeSourceLabel || (msg.modeUsed === 'api' ? model : 'Tape AI')}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
        )}

        {sending && !messages[messages.length - 1]?.liveStrategyBuild && (
          <div
            style={{
              alignSelf: 'flex-start',
              padding: '4px 2px',
              fontSize: 12.5,
              color: palette.subText,
            }}
          >
            Thinking on {selectedSymbol}...
          </div>
        )}
      </div>

      {/* Vela-Style Quick Bar Right Above Input: New chat | Backtest loop */}
      <div
        style={{
          padding: '4px 14px 2px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          backgroundColor: palette.bg,
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          data-testid="ai-footer-new-chat-btn"
          onClick={handleStartNewChat}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            border: 'none',
            background: 'transparent',
            color: palette.subText,
            fontSize: 11,
            fontWeight: 500,
            cursor: 'pointer',
            padding: '2px 4px',
          }}
        >
          <MessageSquarePlus size={12} />
          <span>New chat</span>
        </button>
        <button
          type="button"
          data-testid="ai-footer-backtest-loop-btn"
          onClick={() => setActiveTab('quant')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            border: 'none',
            background: 'transparent',
            color: palette.subText,
            fontSize: 11,
            fontWeight: 500,
            cursor: 'pointer',
            padding: '2px 4px',
          }}
        >
          <RefreshCw size={11.5} />
          <span>Backtest loop</span>
        </button>
      </div>

      {/* Bottom Floating Rounded Input Composer (matching reference screenshot) */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendPrompt(inputText);
        }}
        style={{
          padding: '8px 14px 10px 14px',
          backgroundColor: palette.bg,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            borderRadius: 14,
            border: `1px solid ${palette.inputBorder}`,
            backgroundColor: palette.panel,
            padding: '10px 10px 8px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: isLight ? '0 1px 4px rgba(15, 23, 42, 0.05)' : '0 2px 10px rgba(0, 0, 0, 0.25)',
          }}
        >
          <textarea
            ref={chatInputRef}
            data-testid="ai-chat-input"
            rows={2}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendPrompt(inputText);
              }
            }}
            placeholder={`Ask anything about ${selectedSymbol}...`}
            style={{
              width: '100%',
              resize: 'none',
              border: 'none',
              background: 'transparent',
              color: palette.text,
              fontSize: 13,
              lineHeight: 1.4,
              outline: 'none',
              fontFamily: 'inherit',
            }}
          />

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            {/* Left Composer Controls: '+' Menu + 1-Click Chart Vision Snapshot */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, position: 'relative' }}>
              <div ref={plusMenuRef} style={{ position: 'relative' }}>
                <button
                  type="button"
                  data-testid="ai-composer-plus-btn"
                  title="Quick chart & assistant actions"
                  onClick={() => setPlusMenuOpen((v) => !v)}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    border: 'none',
                    backgroundColor: plusMenuOpen ? palette.pillBg : 'transparent',
                    color: palette.subText,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <Plus size={16} />
                </button>

                {plusMenuOpen && (
                  <div
                    data-testid="ai-composer-plus-menu"
                    style={{
                      position: 'absolute',
                      bottom: 'calc(100% + 8px)',
                      left: 0,
                      width: 220,
                      backgroundColor: palette.panel,
                      border: `1px solid ${palette.border}`,
                      borderRadius: 10,
                      boxShadow: '0 14px 36px rgba(0,0,0,0.35)',
                      padding: 5,
                      zIndex: 45,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                    }}
                  >
                    <button
                      type="button"
                      data-testid="ai-plus-new-chat-btn"
                      onClick={() => {
                        handleStartNewChat();
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 10px',
                        borderRadius: 7,
                        border: 'none',
                        background: 'transparent',
                        color: palette.text,
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <MessageSquarePlus size={13} color="#38BDF8" />
                      <span>New Chat</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        handleMarkKeyLevelsOnChart('Mark key levels on this chart');
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 10px',
                        borderRadius: 7,
                        border: 'none',
                        background: 'transparent',
                        color: palette.text,
                        fontSize: 12,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <Crosshair size={13} color="#38BDF8" />
                      <span>Mark Key Levels on Chart</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        void sendPrompt('Review my Trading Journal performance and highlight key mistakes');
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 10px',
                        borderRadius: 7,
                        border: 'none',
                        background: 'transparent',
                        color: palette.text,
                        fontSize: 12,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <NotebookPen size={13} color="#10B981" />
                      <span>Review Trading Journal</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        void sendPrompt('EMA crossover strategy ka backtest Python code do');
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 10px',
                        borderRadius: 7,
                        border: 'none',
                        background: 'transparent',
                        color: palette.text,
                        fontSize: 12,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <Code2 size={13} color="#A78BFA" />
                      <span>Generate Custom Script</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        setUserManualModalOpen(true);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 10px',
                        borderRadius: 7,
                        border: 'none',
                        background: 'transparent',
                        color: palette.text,
                        fontSize: 12,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <BookOpen size={13} color="#F59E0B" />
                      <span>Open User Manual</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                data-testid="ai-analyze-chart-btn"
                disabled={sending || capturingVision}
                onClick={handleAnalyzeChartVision}
                title="Capture live chart snapshot and analyze"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '4px 7px',
                  borderRadius: 7,
                  border: 'none',
                  backgroundColor: 'transparent',
                  color: palette.subText,
                  fontSize: 11.5,
                  fontWeight: 500,
                  cursor: sending || capturingVision ? 'wait' : 'pointer',
                }}
              >
                <Camera size={13} color={palette.subText} />
                <span>{capturingVision ? 'Capturing...' : 'Chart Vision'}</span>
              </button>
            </div>

            {/* Right Composer Controls: Mode-Specific Model Selector + Circular Send Button */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexShrink: 1 }}>
              {mode === 'normal' ? (
                <select
                  aria-label="Free AI Model"
                  data-testid="ai-composer-model-select"
                  value={freeModel}
                  onChange={(e) => {
                    const v = e.target.value;
                    const nextModel: FreeAiModelId =
                      v === 'offline-guide'
                        ? 'offline-guide'
                        : v === 'tape-ai-deep'
                          ? 'tape-ai-deep'
                          : v === 'qwen-coder-32b'
                            ? 'qwen-coder-32b'
                            : 'tape-ai';
                    setFreeModel(nextModel);
                    try {
                      window.localStorage?.setItem(AI_FREE_MODEL_STORAGE_KEY, nextModel);
                    } catch {
                      // ignore
                    }
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color:
                      freeModel === 'offline-guide'
                        ? palette.subText
                        : freeModel === 'qwen-coder-32b'
                          ? '#A78BFA'
                          : '#38BDF8',
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    outline: 'none',
                    minWidth: 0,
                    flexShrink: 1,
                    maxWidth: 155,
                    textOverflow: 'ellipsis',
                  }}
                >
                  <option
                    value="tape-ai"
                    style={{
                      backgroundColor: isLight ? '#FFFFFF' : '#0F172A',
                      color: isLight ? '#0F172A' : '#F8FAFC',
                    }}
                  >
                    Qwen Coder 8B
                  </option>
                  <option
                    value="tape-ai-deep"
                    style={{
                      backgroundColor: isLight ? '#FFFFFF' : '#0F172A',
                      color: isLight ? '#0F172A' : '#F8FAFC',
                    }}
                  >
                    Qwen Coder 70B
                  </option>
                  <option
                    value="qwen-coder-32b"
                    style={{
                      backgroundColor: isLight ? '#FFFFFF' : '#0F172A',
                      color: isLight ? '#0F172A' : '#F8FAFC',
                    }}
                  >
                    Qwen 2.5 Coder 32B
                  </option>
                  <option
                    value="offline-guide"
                    style={{
                      backgroundColor: isLight ? '#FFFFFF' : '#0F172A',
                      color: isLight ? '#0F172A' : '#F8FAFC',
                    }}
                  >
                    Offline Guide (0 Quota)
                  </option>
                </select>
              ) : (
                <select
                  aria-label="Gemini API Model"
                  data-testid="ai-composer-model-select"
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                    if (!hasApiKey) setShowSettings(true);
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: '#10B981',
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    outline: 'none',
                    minWidth: 0,
                    flexShrink: 1,
                    maxWidth: 150,
                    textOverflow: 'ellipsis',
                  }}
                >
                  {supportedModels.map((m) => (
                    <option
                      key={m}
                      value={m}
                      style={{
                        backgroundColor: isLight ? '#FFFFFF' : '#0F172A',
                        color: isLight ? '#0F172A' : '#F8FAFC',
                      }}
                    >
                      {m}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="submit"
                data-testid="ai-send-btn"
                aria-label="Send message"
                disabled={sending || !inputText.trim()}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 999,
                  border: 'none',
                  backgroundColor:
                    sending || !inputText.trim()
                      ? isLight
                        ? '#E5E7EB'
                        : '#272A33'
                      : isLight
                        ? '#0F172A'
                        : '#F4F4F5',
                  color:
                    sending || !inputText.trim()
                      ? palette.subText
                      : isLight
                        ? '#FFFFFF'
                        : '#0F172A',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: sending || !inputText.trim() ? 'not-allowed' : 'pointer',
                  flexShrink: 0,
                }}
              >
                <ArrowRight size={14} strokeWidth={2.25} />
              </button>
            </div>
          </div>
        </div>
      </form>
        </>
      )}
    </div>
  );

  if (embedded || isRightDocked) {
    return panelBody;
  }

  return (
    <div
      data-testid="ai-assistant-modal"
      role="dialog"
      aria-label="Insiderview AI"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        backgroundColor: palette.overlay,
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'flex-end',
        padding: '16px 20px 44px 16px',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setIsOpen(false);
      }}
    >
      {panelBody}
    </div>
  );
};
