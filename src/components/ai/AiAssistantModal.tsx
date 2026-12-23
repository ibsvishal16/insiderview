import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  BookOpen,
  Bot,
  Camera,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Crosshair,
  ExternalLink,
  KeyRound,
  MessageSquarePlus,
  NotebookPen,
  PanelRightClose,
  Play,
  Plus,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { historicalDataManager } from '../../services/historical-data-manager';
import { toV2CanonicalInstrumentId, toV2Timeframe, v2Bridge } from '../../services/v2-bridge';
import { useAppStore } from '../../store/useAppStore';
import {
  buildAiLiveContext,
  computeAiChartLevels,
  formatAiPrice,
} from '../../utils/aiLiveContext';
import { captureActiveChartDataUrl } from '../../utils/chart-screenshot';
import { WELCOME_FOLLOW_UPS } from '../../utils/offlineAiKnowledge';
import {
  createDefaultDrawingVisibility,
  getDefaultDrawingStyleForTool,
  type ChartDrawingObject,
} from '../../chart-engine/drawing-tools';

const AI_CHAT_HISTORY_STORAGE_KEY = 'insiderview_ai_chat_history_v1';
const AI_CHAT_SESSIONS_STORAGE_KEY = 'insiderview_ai_chat_sessions_v2';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  modeUsed?: 'api' | 'normal';
  suggestedCode?: string | null;
  suggestedMode?: 'indicator' | 'backtest';
  suggestedName?: string;
  imageDataUrl?: string | null;
  followUps?: string[];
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

export function resetAiChatSessionCache(): void {
  sessionAiMessagesCache = null;
  sessionAiSessionsCache = null;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.removeItem === 'function') {
      window.localStorage.removeItem(AI_CHAT_HISTORY_STORAGE_KEY);
      window.localStorage.removeItem(AI_CHAT_SESSIONS_STORAGE_KEY);
    }
  } catch {
    // Ignore unavailable storage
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

/** Lightweight inline formatter for **bold** and `code` inside assistant bubbles */
function renderFormattedChatText(text = ''): React.ReactNode {
  const safeText = typeof text === 'string' ? text : '';
  const parts = safeText.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} style={{ fontWeight: 700 }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          style={{
            padding: '1px 5px',
            borderRadius: 4,
            background: 'rgba(56, 189, 248, 0.14)',
            color: '#38BDF8',
            fontSize: '0.92em',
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

const SOFTWARE_GUIDE_CHIPS: Array<{ label: string; prompt: string }> = [
  { label: 'Big Trade Bubbles', prompt: 'Big Trade Bubbles kaise kaam karte hain?' },
  { label: 'COT & Economic Calendar', prompt: 'COT Report aur Economic Calendar kaise use karein?' },
  { label: 'HTF, PVP & Templates', prompt: 'HTF Candles, Periodic Volume Profile aur Templates guide' },
  { label: 'Axis + & SUB Replay', prompt: 'Price-Axis + aur Sub-Bar Replay kaise use karein?' },
  { label: 'EMA Strategy Code', prompt: 'EMA crossover strategy ka backtest Python code do' },
];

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
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const requestSeqRef = useRef(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    };
  }, []);

  // Cancel in-flight streams and clear timers on unmount
  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      v2Bridge.client?.copilotClient.cancelActiveRequest();
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const [mode, setMode] = useState<'normal' | 'api'>('normal');
  const [hasApiKey, setHasApiKey] = useState(false);
  const [maskedKey, setMaskedKey] = useState('');
  const [model, setModel] = useState('gemini-2.5-flash');
  const [supportedModels, setSupportedModels] = useState<string[]>(DEFAULT_MODELS);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>(() => loadPersistedAiMessages());
  const [sessions, setSessions] = useState<StoredChatSession[]>(() => loadPersistedSessions());
  const [activeSessionId, setActiveSessionId] = useState<string>(() => `chat_${Date.now()}`);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);

  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [capturingVision, setCapturingVision] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const [isResizing, setIsResizing] = useState(false);
  const resizeDragRef = useRef<{ startX: number; startW: number } | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastUserPromptRef = useRef<string>('');
  const chatMenuRef = useRef<HTMLDivElement | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);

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
    setToastMsg(msg);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const archiveCurrentSession = useCallback(
    (msgsToSave: ChatMessage[]) => {
      const userMsgs = msgsToSave.filter((m) => m.role === 'user');
      if (userMsgs.length === 0) return;
      const title =
        userMsgs[0].text.trim().slice(0, 36) || `${selectedSymbol} (${activeTimeframe})`;
      setSessions((prev) => {
        const next: StoredChatSession[] = [
          { id: activeSessionId, title, updatedAtMs: Date.now(), messages: msgsToSave },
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
    v2Bridge.client?.copilotClient.cancelActiveRequest();
    setSending(false);
  }, []);

  const handleStartNewChat = useCallback(() => {
    cancelActiveChatRequest();
    archiveCurrentSession(messages);
    setActiveSessionId(`chat_${Date.now()}`);
    setMessages([DEFAULT_WELCOME_MESSAGE]);
    persistAiMessages([DEFAULT_WELCOME_MESSAGE]);
    setChatMenuOpen(false);
  }, [archiveCurrentSession, cancelActiveChatRequest, messages]);

  const handleSelectSession = useCallback(
    (session: StoredChatSession) => {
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

  const handleClearChat = useCallback(() => {
    cancelActiveChatRequest();
    setActiveSessionId(`chat_${Date.now()}`);
    setMessages([DEFAULT_WELCOME_MESSAGE]);
    persistAiMessages([DEFAULT_WELCOME_MESSAGE]);
    setChatMenuOpen(false);
    showToast('Chat history cleared.');
  }, [cancelActiveChatRequest, showToast]);

  const isLight = appTheme === 'light';
  const palette = useMemo(() => {
    const isMidnight = appTheme === 'midnight';
    return {
      overlay: 'rgba(2, 6, 15, 0.55)',
      bg: isLight ? '#FFFFFF' : isMidnight ? '#090D16' : '#111520',
      panel: isLight ? '#FFFFFF' : isMidnight ? '#0B101B' : '#0E121C',
      panelAlt: isLight ? '#F3F4F6' : '#161B28',
      pillBg: isLight ? '#F1F3F6' : 'rgba(148, 163, 184, 0.1)',
      pillHover: isLight ? '#E5E7EB' : 'rgba(148, 163, 184, 0.16)',
      border: isLight ? '#E5E7EB' : 'rgba(148, 163, 184, 0.16)',
      inputBorder: isLight ? '#D1D5DB' : 'rgba(148, 163, 184, 0.24)',
      text: isLight ? '#0F172A' : '#E2E8F0',
      subText: isLight ? '#64748B' : '#94A3B8',
      userBubble: isLight ? '#EFF6FF' : 'rgba(41, 98, 255, 0.16)',
      assistantBubble: isLight ? '#F8FAFC' : '#151B2B',
      codeBg: '#0B0F1A',
      accent: '#2962FF',
    };
  }, [appTheme, isLight]);

  useEffect(() => {
    if (!isVisible) return;
    let active = true;
    backendClient.fetchAiConfig().then((cfg) => {
      if (!active || !cfg) return;
      setHasApiKey(Boolean(cfg.hasApiKey));
      setMaskedKey(cfg.maskedKey || '');
      if (cfg.model) setModel(cfg.model);
      if (Array.isArray(cfg.supportedModels) && cfg.supportedModels.length > 0) {
        setSupportedModels(cfg.supportedModels);
      }
      if (cfg.defaultMode === 'api' && cfg.hasApiKey) {
        setMode('api');
      } else if (cfg.defaultMode === 'normal') {
        setMode('normal');
      }
    });
    return () => {
      active = false;
    };
  }, [isVisible]);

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
        showToast('Gemini API key cleared. Switched to Free Guide Mode.');
      } else {
        if (apiKeyInput.trim()) {
          setApiKeyInput('');
          setMode('api');
        }
        showToast('Gemini AI configuration saved.');
      }
    } catch {
      showToast('Failed to save Gemini AI configuration.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleOpenGeminiWeb = async () => {
    const snap = getFreshChartSnapshot();
    const userDraft =
      inputText.trim() ||
      lastUserPromptRef.current ||
      `Analyze ${snap.selectedSymbol} (${snap.activeTimeframe}) or write a Custom Script strategy.`;
    const fullPrompt = [
      'You are helping me inside Insiderview Desktop (Trading & Orderflow Platform).',
      `Chart Context: Symbol=${snap.selectedSymbol}, Timeframe=${snap.activeTimeframe}, ChartType=${snap.activeChartType}, Candles=${snap.candles.length}, ActiveIndicators=${snap.activeIndicatorNames.join(', ') || 'None'}.`,
      'Python Sandbox API Available: open, high, low, close, volume, delta, time, ta.sma, ta.ema, ta.rsi, ta.vwap, ta.atr, ta.macd, ta.bollinger, ta.supertrend, ta.crossover, ta.crossunder, plot(name, series, color=..., plot_type="line"|"bar"), signal(kind, index_or_mask, label=...), backtest(entries, exits, stop_loss_pct=..., take_profit_pct=...).',
      `User Question: ${userDraft}`,
    ].join('\n');

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullPrompt);
      }
    } catch {
      // Clipboard might not be available in headless test envs
    }
    window.open('https://gemini.google.com/app', '_blank', 'noopener,noreferrer');
    showToast('Prompt copied! Paste into Gemini Web.');
  };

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
    if (!trimmed || sending || (!fromVisionCapture && capturingVision)) return;

    // Intercept "mark key levels" action directly when no vision snapshot attached
    if (!visionAttachment && /mark\s+key\s+levels|plot\s+key\s+levels|draw\s+support/i.test(trimmed)) {
      setInputText('');
      handleMarkKeyLevelsOnChart(trimmed);
      return;
    }

    if (mode === 'api' && !hasApiKey && !apiKeyInput.trim()) {
      setShowSettings(true);
      showToast('Enter & Save your Gemini API Key first, or switch to Free Guide Mode.');
      return;
    }

    const seq = ++requestSeqRef.current;
    const snap = getFreshChartSnapshot();
    lastUserPromptRef.current = trimmed;
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: trimmed,
      imageDataUrl: visionAttachment?.dataUrl ?? null,
    };

    const historyPayload = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-8)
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

      const botMsg: ChatMessage = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        text: resp.reply || (resp.error ? `Error: ${resp.error}` : 'No response received.'),
        modeUsed: resp.modeUsed,
        suggestedCode: resp.suggestedCode ?? null,
        suggestedMode: resp.suggestedMode || 'indicator',
        suggestedName: resp.suggestedCode
          ? inferDraftName(trimmed, resp.suggestedMode || 'indicator')
          : undefined,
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
        setSending(false);
      }
    }
  };

  const handleAnalyzeChartVision = async () => {
    if (sending || capturingVision) return;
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
      const prompt =
        draftSnapshot ||
        `Analyze current chart structure on ${snapCtx.selectedSymbol} (${snapCtx.activeTimeframe}): trend bias, key swing S/R, VWAP/RSI context, and potential traps.`;
      await sendPrompt(prompt, snap, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chart snapshot failed';
      showToast(msg);
    } finally {
      setCapturingVision(false);
    }
  };

  const handleCopyCode = async (msgId: string, code: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      }
      setCopiedMsgId(msgId);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedMsgId((prev) => (prev === msgId ? null : prev));
      }, 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const heroQuickPrompts = useMemo(
    () => [
      { label: 'What can you do?', prompt: 'What can you do?', action: 'prompt' as const },
      {
        label: 'Is this chart bullish or bearish?',
        prompt: `Is this chart (${selectedSymbol} ${activeTimeframe}) bullish or bearish?`,
        action: 'prompt' as const,
      },
      {
        label: 'Plan entry and exit',
        prompt: `Plan entry and exit for ${selectedSymbol} (${activeTimeframe})`,
        action: 'prompt' as const,
      },
      {
        label: 'Mark key levels on this chart',
        prompt: 'Mark key levels on this chart',
        action: 'mark_levels' as const,
      },
      {
        label: 'Rate my current setup',
        prompt: `Rate my current setup on ${selectedSymbol} (${activeTimeframe})`,
        action: 'prompt' as const,
      },
      {
        label: 'Review my Trading Journal',
        prompt: 'Review my Trading Journal performance and highlight key mistakes',
        action: 'prompt' as const,
      },
      {
        label: `What's the latest on ${selectedSymbol}?`,
        prompt: `What's the latest on ${selectedSymbol}?`,
        action: 'prompt' as const,
      },
    ],
    [activeTimeframe, selectedSymbol],
  );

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
          aria-label="Resize Gemini AI panel"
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

      {/* Row 1: Minimal Header ("Gemini AI" + quick actions + Close) */}
      <div
        style={{
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <PanelRightClose size={15} color={palette.subText} />
          <span style={{ fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap' }}>Gemini AI</span>
          <span
            title="Online · Built-in Free Guide + Gemini API"
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              backgroundColor: '#10B981',
              display: 'inline-block',
              flexShrink: 0,
            }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <button
            type="button"
            data-testid="ai-open-user-manual-btn"
            onClick={() => setUserManualModalOpen(true)}
            title="Open Insiderview User Manual"
            aria-label="Open Insiderview User Manual"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              borderRadius: 6,
              border: 'none',
              backgroundColor: 'transparent',
              color: palette.subText,
              cursor: 'pointer',
            }}
          >
            <BookOpen size={14} />
          </button>

          <button
            type="button"
            data-testid="ai-open-web-btn"
            onClick={handleOpenGeminiWeb}
            title="Copy chart prompt & open Gemini Web (no API key needed)"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              borderRadius: 6,
              border: 'none',
              backgroundColor: 'transparent',
              color: palette.subText,
              cursor: 'pointer',
            }}
          >
            <ExternalLink size={14} />
          </button>

          <button
            type="button"
            data-testid="ai-clear-history-btn"
            onClick={handleClearChat}
            title="Clear saved chat history"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              borderRadius: 6,
              border: 'none',
              backgroundColor: 'transparent',
              color: palette.subText,
              cursor: 'pointer',
            }}
          >
            <Trash2 size={14} />
          </button>

          <button
            type="button"
            data-testid="ai-assistant-close-btn"
            onClick={handleClose}
            aria-label="Close Gemini AI"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              borderRadius: 6,
              border: 'none',
              backgroundColor: 'transparent',
              color: palette.subText,
              cursor: 'pointer',
            }}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Row 2: Sub-header ("New chat v" + blue API Settings link + compact Free / API toggle) */}
      <div
        style={{
          padding: '2px 14px 10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          borderBottom: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div ref={chatMenuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              data-testid="ai-new-chat-menu-btn"
              onClick={() => setChatMenuOpen((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '2px 4px',
                border: 'none',
                background: 'transparent',
                color: palette.text,
                fontSize: 16,
                fontWeight: 700,
                cursor: 'pointer',
                maxWidth: 190,
              }}
            >
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {activeChatTitle}
              </span>
              <ChevronDown size={15} color={palette.subText} />
            </button>

            {chatMenuOpen && (
              <div
                data-testid="ai-chat-sessions-menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  width: 230,
                  backgroundColor: palette.panel,
                  border: `1px solid ${palette.border}`,
                  borderRadius: 10,
                  boxShadow: '0 14px 36px rgba(0,0,0,0.35)',
                  padding: 6,
                  zIndex: 40,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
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
                    padding: '7px 10px',
                    borderRadius: 7,
                    border: 'none',
                    background: 'transparent',
                    color: palette.accent,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <MessageSquarePlus size={14} />
                  <span>New chat</span>
                </button>
                {sessions.length > 0 && (
                  <div
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      color: palette.subText,
                      padding: '6px 10px 3px',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    Recent Chats
                  </div>
                )}
                {sessions.slice(0, 6).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleSelectSession(s)}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 7,
                      border: 'none',
                      background: s.id === activeSessionId ? palette.pillBg : 'transparent',
                      color: palette.text,
                      fontSize: 12,
                      textAlign: 'left',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {s.title}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            data-testid="ai-settings-toggle-btn"
            onClick={() => setShowSettings((v) => !v)}
            title="Configure Gemini API Key & Model"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              border: 'none',
              background: 'transparent',
              color: hasApiKey ? '#10B981' : palette.accent,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              padding: '2px 4px',
              whiteSpace: 'nowrap',
            }}
          >
            <Settings size={12} />
            <span>{hasApiKey ? 'API Key Ready' : 'API Settings'}</span>
          </button>
        </div>

        {/* Compact Mode Toggle (Free Assistant vs Gemini API) */}
        <div
          style={{
            display: 'inline-flex',
            padding: 2,
            borderRadius: 8,
            backgroundColor: palette.panelAlt,
            border: `1px solid ${palette.border}`,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            data-testid="ai-mode-normal-btn"
            onClick={() => setMode('normal')}
            style={{
              padding: '3px 8px',
              fontSize: 11,
              fontWeight: 600,
              borderRadius: 6,
              border: 'none',
              cursor: 'pointer',
              backgroundColor: mode === 'normal' ? palette.accent : 'transparent',
              color: mode === 'normal' ? '#FFFFFF' : palette.subText,
            }}
          >
            Free
          </button>
          <button
            type="button"
            data-testid="ai-mode-api-btn"
            onClick={() => {
              setMode('api');
              if (!hasApiKey) setShowSettings(true);
            }}
            style={{
              padding: '3px 8px',
              fontSize: 11,
              fontWeight: 600,
              borderRadius: 6,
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

      {/* Collapsible API Settings Drawer */}
      {showSettings && (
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

      {/* Main Content Area: Clean Reference Hero when Empty, Chat Thread once Active */}
      <div
        ref={scrollRef}
        data-testid="ai-messages-list"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: hasConversation ? '14px' : '16px 16px 12px 16px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: hasConversation ? 'flex-start' : 'flex-end',
          gap: hasConversation ? 12 : 14,
        }}
      >
        {!hasConversation ? (
          <div
            data-testid="ai-welcome-hero"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 10,
              paddingBottom: 6,
            }}
          >
            <div
              style={{
                fontSize: 15,
                fontWeight: 700,
                lineHeight: 1.4,
                color: palette.text,
                marginBottom: 4,
              }}
            >
              Hi trader, the charts are always waiting. How can I help?
            </div>

            {heroQuickPrompts.map((item) => (
              <button
                key={item.label}
                type="button"
                data-testid={
                  item.action === 'mark_levels' ? 'ai-mark-key-levels-btn' : undefined
                }
                onClick={() => {
                  if (item.action === 'mark_levels') {
                    handleMarkKeyLevelsOnChart(item.prompt);
                  } else {
                    void sendPrompt(item.prompt);
                  }
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '7px 13px',
                  borderRadius: 10,
                  border: `1px solid ${isLight ? 'rgba(15, 23, 42, 0.06)' : palette.border}`,
                  backgroundColor: palette.pillBg,
                  color: palette.text,
                  fontSize: 12.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                  textAlign: 'left',
                  maxWidth: '100%',
                }}
              >
                <Sparkles size={13} color={isLight ? '#0F172A' : '#38BDF8'} style={{ flexShrink: 0 }} />
                <span>{item.label}</span>
              </button>
            ))}

            {/* Unified Insiderview Assistant Software Guide quick links */}
            <div
              style={{
                marginTop: 6,
                display: 'flex',
                flexWrap: 'wrap',
                gap: 6,
              }}
            >
              {SOFTWARE_GUIDE_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => void sendPrompt(chip.prompt)}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 999,
                    border: `1px solid ${palette.border}`,
                    backgroundColor: 'transparent',
                    color: palette.subText,
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  {chip.label}
                </button>
              ))}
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
                  style={{
                    alignSelf: isUser ? 'flex-end' : 'flex-start',
                    maxWidth: isUser ? '86%' : '96%',
                    backgroundColor: isUser ? palette.userBubble : palette.assistantBubble,
                    border: `1px solid ${palette.border}`,
                    borderRadius: 12,
                    padding: '10px 13px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 10.5,
                      color: palette.subText,
                      marginBottom: 4,
                    }}
                  >
                    {isUser ? (
                      <span>You</span>
                    ) : (
                      <>
                        <Bot size={12} color={palette.accent} />
                        <span>
                          Gemini AI · {msg.modeUsed === 'api' ? model : 'Insiderview Guide'}
                        </span>
                      </>
                    )}
                  </div>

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

                  <div
                    style={{
                      fontSize: 12.5,
                      lineHeight: 1.55,
                      whiteSpace: 'pre-wrap',
                      color: msg.error && !msg.suggestedCode ? '#F87171' : palette.text,
                    }}
                  >
                    {isUser ? msg.text : renderFormattedChatText(msg.text)}
                  </div>

                  {!isUser && msg.followUps && msg.followUps.length > 0 && (
                    <div
                      data-testid={`ai-followups-${msg.id}`}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 6,
                        marginTop: 9,
                      }}
                    >
                      {msg.followUps.map((q) => (
                        <button
                          key={q}
                          type="button"
                          onClick={() => void sendPrompt(q)}
                          style={{
                            padding: '4px 9px',
                            borderRadius: 999,
                            border: `1px solid ${palette.border}`,
                            backgroundColor: palette.pillBg,
                            color: palette.text,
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

                  {msg.suggestedCode && (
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
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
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
                </div>
              );
            })
        )}

        {sending && (
          <div
            style={{
              alignSelf: 'flex-start',
              padding: '8px 13px',
              borderRadius: 10,
              backgroundColor: palette.assistantBubble,
              border: `1px solid ${palette.border}`,
              fontSize: 12,
              color: palette.subText,
            }}
          >
            Analyzing {selectedSymbol}...
          </div>
        )}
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
                        void sendPrompt('Show all features');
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
                      <Sparkles size={13} color="#F59E0B" />
                      <span>Software Features Guide</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                data-testid="ai-analyze-chart-btn"
                disabled={sending || capturingVision}
                onClick={handleAnalyzeChartVision}
                title="Capture live chart screenshot + VWAP/RSI/EMA telemetry and analyze"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '4px 8px',
                  borderRadius: 999,
                  border: `1px solid ${palette.border}`,
                  backgroundColor: palette.pillBg,
                  color: palette.subText,
                  fontSize: 11,
                  fontWeight: 500,
                  cursor: sending || capturingVision ? 'wait' : 'pointer',
                }}
              >
                <Camera size={12} color={palette.accent} />
                <span>{capturingVision ? 'Capturing...' : 'Chart Vision'}</span>
              </button>
            </div>

            {/* Right Composer Controls: Model/Auto Selector + Circular Up-Arrow Send Button */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <select
                aria-label="AI Mode and Model"
                data-testid="ai-composer-model-select"
                value={mode === 'normal' ? 'free-auto' : model}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'free-auto') {
                    setMode('normal');
                  } else {
                    setModel(val);
                    setMode('api');
                    if (!hasApiKey) setShowSettings(true);
                  }
                }}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: palette.text,
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  outline: 'none',
                  maxWidth: 150,
                }}
              >
                <option value="free-auto" style={{ color: '#0F172A' }}>
                  Free Guide · Auto
                </option>
                {supportedModels.map((m) => (
                  <option key={m} value={m} style={{ color: '#0F172A' }}>
                    {m}
                  </option>
                ))}
              </select>

              <button
                type="submit"
                data-testid="ai-send-btn"
                aria-label="Send message"
                disabled={sending || !inputText.trim()}
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 999,
                  border: 'none',
                  backgroundColor:
                    sending || !inputText.trim()
                      ? isLight
                        ? '#E5E7EB'
                        : '#1E293B'
                      : palette.accent,
                  color: sending || !inputText.trim() ? palette.subText : '#FFFFFF',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: sending || !inputText.trim() ? 'not-allowed' : 'pointer',
                  flexShrink: 0,
                }}
              >
                <ArrowUp size={15} strokeWidth={2.25} />
              </button>
            </div>
          </div>
        </div>

        <div
          style={{
            marginTop: 6,
            fontSize: 10.5,
            color: palette.subText,
            paddingLeft: 2,
          }}
        >
          AI can make mistakes. Not financial advice.
        </div>
      </form>
    </div>
  );

  if (embedded || isRightDocked) {
    return panelBody;
  }

  return (
    <div
      data-testid="ai-assistant-modal"
      role="dialog"
      aria-label="Gemini AI"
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
