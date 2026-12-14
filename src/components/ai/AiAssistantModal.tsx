import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Code2,
  Copy,
  ExternalLink,
  KeyRound,
  Play,
  Send,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { toV2CanonicalInstrumentId, toV2Timeframe, v2Bridge } from '../../services/v2-bridge';
import { useAppStore } from '../../store/useAppStore';
import { WELCOME_FOLLOW_UPS } from '../../utils/offlineAiKnowledge';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  modeUsed?: 'api' | 'normal';
  suggestedCode?: string | null;
  suggestedMode?: 'indicator' | 'backtest';
  suggestedName?: string;
  followUps?: string[];
  error?: string;
}

/** Lightweight inline formatter for **bold** and `code` inside assistant bubbles */
function renderFormattedChatText(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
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
            color: '#7DD3FC',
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

const QUICK_PROMPTS: Array<{ label: string; prompt: string }> = [
  { label: 'ETH/RTH & Compare RS', prompt: 'ETH RTH aur Compare Mansfield RS ka kya kaam hai?' },
  { label: 'SMC & Key Levels', prompt: 'Key Structural Levels (CPR/ORB) aur SMC (BOS/CHoCH/FVG) kaise use kare?' },
  { label: 'MTF + Position Sizer', prompt: 'MTF Indicators aur R:R Position Sizer 1-click trade kaise use kare?' },
  { label: 'Trendline & Telegram Alerts', prompt: 'Trendline, Indicator aur Telegram alerts kaise setup kare?' },
  { label: 'Color Linking & Hotkeys', prompt: 'Top right Unlinked Blue Green Red color linking kya hai?' },
  { label: 'EMA Crossover Python code', prompt: 'EMA crossover strategy ka backtest Python code do' },
];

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

export const AiAssistantModal: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const isOpen = useAppStore((s) => s.isAiAssistantOpen);
  const setIsOpen = useAppStore((s) => s.setAiAssistantOpen);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);
  const openPythonStudioWithDraft = useAppStore((s) => s.openPythonStudioWithDraft);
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
  const activeChartType = useAppStore((s) => s.activeChartType);
  const candles = useAppStore((s) => s.candles);
  const indicators = useAppStore((s) => s.indicators);

  const [mode, setMode] = useState<'normal' | 'api'>('normal');
  const [hasApiKey, setHasApiKey] = useState(false);
  const [maskedKey, setMaskedKey] = useState('');
  const [model, setModel] = useState('gemini-2.5-flash');
  const [supportedModels, setSupportedModels] = useState<string[]>(DEFAULT_MODELS);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      modeUsed: 'normal',
      text:
        'Hello! I am **Insiderview Assistant**. How can I help you today?\n\n' +
        'Aap mujhse **Insiderview Desktop** ke kisi bhi feature, button, indicator, chart type, alert ya trading tool ke baare mein Hinglish ya English mein pooch sakte hain — **100% Free (No API Key needed)**.',
      followUps: [...WELCOME_FOLLOW_UPS],
    },
  ]);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastUserPromptRef = useRef<string>('');

  const palette = useMemo(() => {
    const isLight = appTheme === 'light';
    const isMidnight = appTheme === 'midnight';
    return {
      overlay: 'rgba(2, 6, 15, 0.72)',
      bg: isLight ? '#F8FAFC' : isMidnight ? '#040812' : '#0B1220',
      panel: isLight ? '#FFFFFF' : isMidnight ? '#080F1D' : '#111A2E',
      panelAlt: isLight ? '#F1F5F9' : '#0D1526',
      border: isLight ? '#CBD5E1' : '#1E293B',
      text: isLight ? '#0F172A' : '#E2E8F0',
      subText: isLight ? '#475569' : '#94A3B8',
      userBubble: isLight ? '#E0F2FE' : 'rgba(56, 189, 248, 0.16)',
      assistantBubble: isLight ? '#F1F5F9' : '#141F35',
      codeBg: isLight ? '#0F172A' : '#050912',
      accent: '#38BDF8',
    };
  }, [appTheme]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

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
    if (embedded || !isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [embedded, isOpen, setIsOpen]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, sending]);

  const activeIndicatorNames = useMemo(
    () => (indicators || []).filter((ind) => ind.enabled).map((ind) => ind.name),
    [indicators],
  );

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
      setHasApiKey(Boolean(resp.hasApiKey));
      setMaskedKey(resp.maskedKey || '');
      if (resp.model) setModel(resp.model);
      if (clearKey) {
        setApiKeyInput('');
        setMode('normal');
        showToast('Gemini API key cleared. Switched to Normal Mode.');
      } else {
        if (apiKeyInput.trim()) {
          setApiKeyInput('');
          setMode('api');
        }
        showToast('Gemini AI configuration saved.');
      }
    } finally {
      setSavingConfig(false);
    }
  };

  const handleOpenGeminiWeb = async () => {
    const userDraft = inputText.trim() || lastUserPromptRef.current || 'Write a Python indicator or strategy for this chart.';
    const fullPrompt = [
      'You are helping me inside Insiderview Desktop (Trading & Orderflow Platform).',
      `Chart Context: Symbol=${selectedSymbol}, Timeframe=${activeTimeframe}, ChartType=${activeChartType}, Candles=${candles.length}, ActiveIndicators=${activeIndicatorNames.join(', ') || 'None'}.`,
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

  const sendPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || sending) return;

    if (mode === 'api' && !hasApiKey && !apiKeyInput.trim()) {
      setShowSettings(true);
      showToast('Enter & Save your Gemini API Key first, or switch to Normal Mode.');
      return;
    }

    lastUserPromptRef.current = trimmed;
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: trimmed,
    };

    const historyPayload = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-8)
      .map((m) => ({ role: m.role, text: m.text }));

    setMessages((prev) => [...prev, userMsg]);
    setInputText('');
    setSending(true);

    try {
      if (mode !== 'normal' && v2Bridge.isActive() && v2Bridge.client) {
        const streamId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        setMessages((prev) => [
          ...prev,
          { id: streamId, role: 'assistant', modeUsed: 'api', text: '' },
        ]);
        const st = useAppStore.getState();
        await v2Bridge.client.copilotClient.streamAnalysis(
          {
            instrumentId: toV2CanonicalInstrumentId(st.selectedInstrumentId || selectedSymbol),
            timeframe: toV2Timeframe(activeTimeframe),
            prompt: trimmed,
            candles: candles.slice(-120).map((c) => ({
              instrumentId: toV2CanonicalInstrumentId(c.instrumentId || selectedSymbol),
              timeframe: activeTimeframe,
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
              setMessages((prev) =>
                prev.map((m) => (m.id === streamId ? { ...m, text: accumulated } : m)),
              );
            },
            onError: (_code, msg) => {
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
        chartContext: {
          symbol: selectedSymbol,
          timeframe: activeTimeframe,
          chartType: activeChartType,
          candleCount: candles.length,
          activeIndicators: activeIndicatorNames,
        },
      });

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
    } finally {
      setSending(false);
    }
  };

  const handleCopyCode = async (msgId: string, code: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      }
      setCopiedMsgId(msgId);
      setTimeout(() => setCopiedMsgId((prev) => (prev === msgId ? null : prev)), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  if (!isVisible) return null;

  const panelBody = (
      <div
        data-testid={embedded ? 'ai-assistant-modal' : undefined}
        style={
          embedded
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
                width: 'min(520px, 95vw)',
                height: 'min(660px, 84vh)',
                backgroundColor: palette.bg,
                border: `1px solid ${palette.border}`,
                borderRadius: 14,
                boxShadow: '0 24px 64px rgba(0, 0, 0, 0.62)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                color: palette.text,
              }
        }
      >
        {/* Top Header */}
        <div
          style={{
            padding: '12px 16px',
            borderBottom: `1px solid ${palette.border}`,
            backgroundColor: palette.panel,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                background: 'linear-gradient(135deg, rgba(56,189,248,0.2), rgba(168,85,247,0.22))',
                border: `1px solid ${palette.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Sparkles size={17} color="#38BDF8" />
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    backgroundColor: '#10B981',
                    boxShadow: '0 0 8px rgba(16, 185, 129, 0.8)',
                    display: 'inline-block',
                  }}
                />
                <span>Insiderview Assistant</span>
                <span
                  style={{
                    fontSize: 10,
                    padding: '2px 7px',
                    borderRadius: 999,
                    backgroundColor: mode === 'api' ? 'rgba(16, 185, 129, 0.16)' : 'rgba(56, 189, 248, 0.14)',
                    color: mode === 'api' ? '#34D399' : '#38BDF8',
                    fontWeight: 600,
                  }}
                >
                  {mode === 'api' ? 'Gemini API' : 'Online · Free Guide'}
                </span>
              </div>
              <div style={{ fontSize: 11, color: palette.subText }}>
                Context: <strong>{selectedSymbol}</strong> ({activeTimeframe}) · {activeChartType} · {candles.length} candles
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {/* Dual Mode Switcher */}
            <div
              style={{
                display: 'inline-flex',
                padding: 2,
                borderRadius: 8,
                backgroundColor: palette.panelAlt,
                border: `1px solid ${palette.border}`,
              }}
            >
              <button
                type="button"
                data-testid="ai-mode-normal-btn"
                onClick={() => setMode('normal')}
                style={{
                  padding: '5px 10px',
                  fontSize: 11,
                  fontWeight: 500,
                  borderRadius: 6,
                  border: 'none',
                  cursor: 'pointer',
                  backgroundColor: mode === 'normal' ? '#0284C7' : 'transparent',
                  color: mode === 'normal' ? '#FFFFFF' : palette.subText,
                }}
              >
                Normal (No API Key)
              </button>
              <button
                type="button"
                data-testid="ai-mode-api-btn"
                onClick={() => {
                  setMode('api');
                  if (!hasApiKey) setShowSettings(true);
                }}
                style={{
                  padding: '5px 10px',
                  fontSize: 11,
                  fontWeight: 500,
                  borderRadius: 6,
                  border: 'none',
                  cursor: 'pointer',
                  backgroundColor: mode === 'api' ? '#059669' : 'transparent',
                  color: mode === 'api' ? '#FFFFFF' : palette.subText,
                }}
              >
                Gemini API
              </button>
            </div>

            <button
              type="button"
              data-testid="ai-settings-toggle-btn"
              onClick={() => setShowSettings((v) => !v)}
              title="Configure Gemini API Key & Model"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 10px',
                borderRadius: 7,
                fontSize: 11,
                border: `1px solid ${palette.border}`,
                backgroundColor: showSettings ? 'rgba(56,189,248,0.14)' : palette.panelAlt,
                color: palette.text,
                cursor: 'pointer',
              }}
            >
              <Settings size={13} color={hasApiKey ? '#34D399' : '#38BDF8'} />
              <span>{hasApiKey ? 'API Key Ready' : 'API Settings'}</span>
            </button>

            <button
              type="button"
              data-testid="ai-open-web-btn"
              onClick={handleOpenGeminiWeb}
              title="Copy chart prompt & open Gemini Web (no API key needed)"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 10px',
                borderRadius: 7,
                fontSize: 11,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panelAlt,
                color: '#A78BFA',
                cursor: 'pointer',
              }}
            >
              <ExternalLink size={13} />
              <span>Open Gemini Web</span>
            </button>

            <button
              type="button"
              data-testid="ai-assistant-close-btn"
              onClick={handleClose}
              aria-label="Close AI Assistant"
              style={{
                padding: 6,
                borderRadius: 7,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panelAlt,
                color: palette.subText,
                cursor: 'pointer',
                display: 'inline-flex',
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Collapsible API Settings Drawer */}
        {showSettings && (
          <div
            data-testid="ai-settings-drawer"
            style={{
              padding: '10px 16px',
              backgroundColor: palette.panelAlt,
              borderBottom: `1px solid ${palette.border}`,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: palette.subText }}>
              <KeyRound size={14} color="#38BDF8" />
              <span>Gemini API Key:</span>
            </div>
            <input
              type="password"
              data-testid="ai-api-key-input"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={hasApiKey ? `Saved (${maskedKey}) — enter new key to replace` : 'Paste AIza... Gemini API key'}
              style={{
                flex: '1 1 240px',
                minWidth: 200,
                padding: '6px 10px',
                borderRadius: 6,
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
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panel,
                color: palette.text,
                fontSize: 12,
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
                borderRadius: 6,
                border: 'none',
                backgroundColor: '#059669',
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 500,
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
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: `1px solid ${palette.border}`,
                  backgroundColor: 'transparent',
                  color: '#F87171',
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                <Trash2 size={12} />
                <span>Clear Key</span>
              </button>
            )}
          </div>
        )}

        {/* Quick Prompt Chips */}
        <div
          style={{
            padding: '8px 16px',
            borderBottom: `1px solid ${palette.border}`,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            overflowX: 'auto',
            backgroundColor: palette.bg,
          }}
        >
          <span style={{ fontSize: 11, color: palette.subText, whiteSpace: 'nowrap' }}>Quick Ask:</span>
          {QUICK_PROMPTS.map((qp) => (
            <button
              key={qp.label}
              type="button"
              onClick={() => sendPrompt(qp.prompt)}
              style={{
                whiteSpace: 'nowrap',
                padding: '4px 10px',
                borderRadius: 999,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.panel,
                color: palette.text,
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              {qp.label}
            </button>
          ))}
        </div>

        {/* Toast Banner */}
        {toastMsg && (
          <div
            data-testid="ai-toast-banner"
            style={{
              padding: '6px 16px',
              backgroundColor: 'rgba(56, 189, 248, 0.14)',
              borderBottom: `1px solid ${palette.border}`,
              color: '#38BDF8',
              fontSize: 12,
            }}
          >
            {toastMsg}
          </div>
        )}

        {/* Messages Stream */}
        <div
          ref={scrollRef}
          data-testid="ai-messages-list"
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                style={{
                  alignSelf: isUser ? 'flex-end' : 'flex-start',
                  maxWidth: '88%',
                  backgroundColor: isUser ? palette.userBubble : palette.assistantBubble,
                  border: `1px solid ${palette.border}`,
                  borderRadius: 10,
                  padding: '10px 14px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11,
                    color: palette.subText,
                    marginBottom: 4,
                  }}
                >
                  {isUser ? (
                    <span>You</span>
                  ) : (
                    <>
                      <Bot size={13} color="#38BDF8" />
                      <span>
                        Insiderview Assistant ({msg.modeUsed === 'api' ? `Gemini API · ${model}` : 'Free Guide'})
                      </span>
                    </>
                  )}
                </div>

                <div
                  style={{
                    fontSize: 13,
                    lineHeight: 1.55,
                    whiteSpace: 'pre-wrap',
                    color: msg.error && !msg.suggestedCode ? '#FCA5A5' : palette.text,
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
                      marginTop: 10,
                    }}
                  >
                    {msg.followUps.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => sendPrompt(q)}
                        style={{
                          padding: '4px 9px',
                          borderRadius: 999,
                          border: '1px solid rgba(56, 189, 248, 0.35)',
                          backgroundColor: 'rgba(56, 189, 248, 0.08)',
                          color: '#7DD3FC',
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
                        borderBottom: `1px solid ${palette.border}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        backgroundColor: 'rgba(15, 23, 42, 0.85)',
                      }}
                    >
                      <span style={{ fontSize: 11, color: '#38BDF8', display: 'flex', alignItems: 'center', gap: 5 }}>
                        <Code2 size={13} />
                        Python ({msg.suggestedMode === 'backtest' ? 'Backtest Strategy' : 'Custom Indicator'})
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => handleCopyCode(msg.id, msg.suggestedCode || '')}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '4px 8px',
                            borderRadius: 5,
                            border: `1px solid ${palette.border}`,
                            backgroundColor: '#1E293B',
                            color: '#E2E8F0',
                            fontSize: 11,
                            cursor: 'pointer',
                          }}
                        >
                          {copiedMsgId === msg.id ? <Check size={12} color="#34D399" /> : <Copy size={12} />}
                          <span>{copiedMsgId === msg.id ? 'Copied' : 'Copy Code'}</span>
                        </button>
                        <button
                          type="button"
                          data-testid="ai-load-python-studio-btn"
                          onClick={() => {
                            const draft = {
                              code: msg.suggestedCode || '',
                              mode: msg.suggestedMode || 'indicator',
                              name: msg.suggestedName,
                            } as const;
                            if (embedded) {
                              useAppStore.setState({
                                isAiAssistantOpen: false,
                                isPythonStudioOpen: false,
                                isPaperBottomPanelOpen: true,
                                bottomTradingMode: 'python',
                                pythonStudioInitialMode: draft.mode,
                                pythonStudioDraft: { ...draft, nonce: Date.now() },
                              });
                            } else {
                              openPythonStudioWithDraft(draft);
                            }
                          }}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '4px 10px',
                            borderRadius: 5,
                            border: 'none',
                            backgroundColor: '#0284C7',
                            color: '#FFFFFF',
                            fontSize: 11,
                            fontWeight: 500,
                            cursor: 'pointer',
                          }}
                        >
                          <Play size={11} />
                          <span>Load in Python Studio</span>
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
                        maxHeight: 240,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                      }}
                    >
                      {msg.suggestedCode}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}

          {sending && (
            <div
              style={{
                alignSelf: 'flex-start',
                padding: '8px 14px',
                borderRadius: 10,
                backgroundColor: palette.assistantBubble,
                border: `1px solid ${palette.border}`,
                fontSize: 12,
                color: palette.subText,
              }}
            >
              Thinking...
            </div>
          )}
        </div>

        {/* Input Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendPrompt(inputText);
          }}
          style={{
            padding: '10px 16px',
            borderTop: `1px solid ${palette.border}`,
            backgroundColor: palette.panel,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <input
            type="text"
            data-testid="ai-chat-input"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={
              mode === 'api'
                ? 'Ask Gemini API about indicators, strategies, or current chart...'
                : 'Ask Insiderview Assistant anything (e.g. ETH/RTH, Compare, Mansfield RS, Alerts, SMC)...'
            }
            style={{
              flex: 1,
              padding: '9px 12px',
              borderRadius: 8,
              border: `1px solid ${palette.border}`,
              backgroundColor: palette.panelAlt,
              color: palette.text,
              fontSize: 13,
              outline: 'none',
            }}
          />
          <button
            type="submit"
            data-testid="ai-send-btn"
            disabled={sending || !inputText.trim()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '9px 16px',
              borderRadius: 8,
              border: 'none',
              backgroundColor: sending || !inputText.trim() ? '#334155' : '#0284C7',
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 500,
              cursor: sending || !inputText.trim() ? 'not-allowed' : 'pointer',
            }}
          >
            <Send size={14} />
            <span>Send</span>
          </button>
        </form>
      </div>
  );

  if (embedded) {
    return panelBody;
  }

  return (
    <div
      data-testid="ai-assistant-modal"
      role="dialog"
      aria-label="Insiderview Assistant"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        backgroundColor: 'rgba(2, 6, 15, 0.35)',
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
