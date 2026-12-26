/**
 * Vela-Style Compact Live Thinking -> Code Streaming -> Self-Healing -> Compiled Script Card.
 *
 * Replaces giant raw code walls in chat with a clean, animated engineering card:
 *  - Thinking phase: transparent reasoning bullets + live timer
 *  - Coding phase: progressive Python-DSL lines + live status ("Adding the settings" -> "Writing code")
 *  - Fixing phase: amber warning ("1 problem · Working on a fix") when self-healing triggers
 *  - Completed phase: green "✓ The script compiles · 0 problems" + collapsible code inspector +
 *    quick Equity Curve / Open Script / Optimize actions!
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Cpu,
  Loader2,
  Play,
  TrendingUp,
} from 'lucide-react';
import type { LiveStrategyBuildState } from '../../services/ai-strategy-builder';

export interface LiveStrategyBuildCardProps {
  build: LiveStrategyBuildState;
  code: string;
  isLight: boolean;
  border: string;
  subText: string;
  metrics?: {
    netProfitPct: number;
    profitFactor: number;
    winRatePct: number;
    maxDrawdownPct: number;
    totalTrades: number;
    symbol: string;
    timeframe: string;
  };
  onAddToChart: () => void;
  onViewEquityCurve: () => void;
  onOptimizeInQuant: () => void;
  onOpenInCustomScript: () => void;
}

export const LiveStrategyBuildCard: React.FC<LiveStrategyBuildCardProps> = ({
  build,
  code,
  isLight,
  border,
  subText,
  metrics,
  onAddToChart,
  onViewEquityCurve,
  onOptimizeInQuant,
  onOpenInCustomScript,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const safeNum = (v: unknown, fallback = 0): number => {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const thoughts = Array.isArray(build.thoughts) ? build.thoughts : [];

  const isRunning =
    build.phase === 'thinking' ||
    build.phase === 'coding' ||
    build.phase === 'compiling' ||
    build.phase === 'fixing';

  const cardBg = isLight ? '#F8FAFC' : '#0B0F17';
  const codeBg = isLight ? '#0F172A' : '#06080D';
  const textColor = isLight ? '#0F172A' : '#F4F4F5';

  const handleCopy = () => {
    try {
      void navigator.clipboard?.writeText(code)?.catch(() => undefined);
    } catch {
      // ignore clipboard errors
    }
    setCopied(true);
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, 1500);
  };

  return (
    <div
      data-testid="ai-live-strategy-card"
      data-phase={build.phase}
      style={{
        marginBottom: 10,
        borderRadius: 10,
        border: `1px solid ${
          build.phase === 'fixing'
            ? 'rgba(245, 158, 11, 0.45)'
            : build.phase === 'completed'
              ? 'rgba(16, 185, 129, 0.35)'
              : border
        }`,
        backgroundColor: cardBg,
        overflow: 'hidden',
      }}
    >
      {/* Top Compact Header: Scripts · Name · Line Count + Expand Toggle */}
      <button
        type="button"
        data-testid="ai-live-strategy-toggle-code-btn"
        onClick={() => setExpanded((v) => !v)}
        style={{
          width: '100%',
          padding: '8px 10px',
          border: 'none',
          borderBottom: isRunning || expanded ? `1px solid ${border}` : 'none',
          background: 'transparent',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 6px',
              borderRadius: 5,
              backgroundColor: isLight ? '#E2E8F0' : '#141B29',
              color: '#38BDF8',
              fontSize: 10.5,
              fontWeight: 700,
              flexShrink: 0,
            }}
          >
            <Code2 size={11} />
            <span>Scripts</span>
          </span>
          <span
            style={{
              fontSize: 12,
              fontWeight: 700,
              color: textColor,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {build.scriptName}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, fontSize: 10.5, color: subText }}>
          {build.visibleLines > 0 && <span>{build.visibleLines} lines</span>}
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </div>
      </button>

      {/* Live Thinking / Streaming Code / Collapsible Code Inspector */}
      {(isRunning || expanded) && (
        <div style={{ backgroundColor: codeBg, padding: '8px 10px' }}>
          {build.phase === 'thinking' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {thoughts.map((th, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11.5,
                    color: idx === thoughts.length - 1 ? '#E2E8F0' : '#94A3B8',
                  }}
                >
                  <span style={{ color: '#38BDF8' }}>—</span>
                  <span>{th}</span>
                </div>
              ))}
            </div>
          )}

          {build.phase === 'fixing' && build.problemText && (
            <div
              style={{
                marginBottom: 6,
                padding: '5px 8px',
                borderRadius: 6,
                backgroundColor: 'rgba(245, 158, 11, 0.14)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                color: '#FBBF24',
                fontSize: 11,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <AlertTriangle size={12} style={{ flexShrink: 0 }} />
              <span>{build.problemText}</span>
            </div>
          )}

          {(build.codePreview || (expanded && code)) && build.phase !== 'thinking' && (
            <pre
              style={{
                margin: 0,
                fontSize: 11,
                lineHeight: 1.45,
                color: '#CBD5E1',
                overflowX: 'auto',
                maxHeight: expanded ? 240 : 120,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              }}
            >
              {expanded ? code : build.codePreview}
            </pre>
          )}
        </div>
      )}

      {/* Live Backtest Metrics Strip (compact single line once compiled) */}
      {build.phase === 'completed' && metrics && (
        <div
          data-testid="ai-chat-live-backtest-strip"
          style={{
            padding: '6px 10px',
            borderTop: `1px solid ${border}`,
            backgroundColor: isLight ? 'rgba(16, 185, 129, 0.08)' : 'rgba(16, 185, 129, 0.07)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 6,
            fontSize: 10.5,
            color: isLight ? '#334155' : '#CBD5E1',
          }}
        >
          <span style={{ color: '#10B981', fontWeight: 700 }}>
            Auto-Plotted ({metrics.symbol} {metrics.timeframe}):
          </span>
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            Net{' '}
            <strong style={{ color: safeNum(metrics.netProfitPct) >= 0 ? '#10B981' : '#F43F5E' }}>
              {safeNum(metrics.netProfitPct) >= 0 ? '+' : ''}
              {safeNum(metrics.netProfitPct).toFixed(2)}%
            </strong>
            {' · '}PF <strong>{safeNum(metrics.profitFactor).toFixed(2)}</strong>
            {' · '}Win <strong>{safeNum(metrics.winRatePct).toFixed(1)}%</strong>
            {' · '}DD <strong>{safeNum(metrics.maxDrawdownPct).toFixed(1)}%</strong>
            {' · '}
            <strong>{Math.round(safeNum(metrics.totalTrades))}</strong> trades
          </span>
        </div>
      )}

      {/* Bottom Live Status Bar + Actions (exact Vela style) */}
      <div
        style={{
          padding: '6px 10px',
          borderTop: `1px solid ${border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          fontSize: 11,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {isRunning ? (
            <>
              <Loader2
                size={12}
                color={build.phase === 'fixing' ? '#F59E0B' : '#38BDF8'}
                className="animate-spin"
              />
              <span
                style={{
                  color: build.phase === 'fixing' ? '#F59E0B' : '#38BDF8',
                  fontWeight: 600,
                }}
              >
                {build.statusText}
              </span>
              {build.problemCount > 0 && (
                <span style={{ color: '#F59E0B', fontWeight: 700 }}>
                  · {build.problemCount} problem
                </span>
              )}
            </>
          ) : build.compiledOk ? (
            <>
              <CheckCircle2 size={12.5} color="#10B981" />
              <span style={{ color: '#10B981', fontWeight: 600 }}>The script compiles</span>
              <span style={{ color: subText }}>· 0 problems · Python-DSL</span>
            </>
          ) : (
            <>
              <AlertTriangle size={12.5} color="#F43F5E" />
              <span style={{ color: '#F43F5E', fontWeight: 600 }}>{build.statusText}</span>
            </>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {isRunning ? (
            <span style={{ color: subText, fontSize: 10.5, fontVariantNumeric: 'tabular-nums' }}>
              {build.elapsedSec}s
            </span>
          ) : (
            build.compiledOk && (
              <>
                <button
                  type="button"
                  data-testid="ai-live-strategy-equity-btn"
                  onClick={onViewEquityCurve}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    padding: '3px 7px',
                    borderRadius: 5,
                    border: `1px solid ${border}`,
                    background: 'transparent',
                    color: '#10B981',
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Activity size={10.5} />
                  <span>Equity</span>
                </button>
                <button
                  type="button"
                  data-testid="ai-chat-plot-strategy-btn"
                  onClick={onAddToChart}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    padding: '3px 7px',
                    borderRadius: 5,
                    border: `1px solid ${border}`,
                    background: 'transparent',
                    color: textColor,
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <TrendingUp size={10.5} />
                  <span>Re-Plot</span>
                </button>
                <button
                  type="button"
                  data-testid="ai-handoff-quant-btn"
                  onClick={onOptimizeInQuant}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    padding: '3px 7px',
                    borderRadius: 5,
                    border: `1px solid rgba(139, 92, 246, 0.4)`,
                    background: 'rgba(139, 92, 246, 0.14)',
                    color: isLight ? '#6D28D9' : '#DDD6FE',
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Cpu size={10.5} />
                  <span>Optimize</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  title="Copy Python-DSL code"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    padding: '3px 5px',
                    borderRadius: 5,
                    border: `1px solid ${border}`,
                    background: 'transparent',
                    color: subText,
                    cursor: 'pointer',
                  }}
                >
                  {copied ? <Check size={10.5} color="#10B981" /> : <Copy size={10.5} />}
                </button>
                <button
                  type="button"
                  data-testid="ai-load-python-studio-btn"
                  onClick={onOpenInCustomScript}
                  title="Open in Custom Script editor"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    padding: '3px 5px',
                    borderRadius: 5,
                    border: `1px solid ${border}`,
                    background: 'transparent',
                    color: '#38BDF8',
                    cursor: 'pointer',
                  }}
                >
                  <Play size={10.5} />
                </button>
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
};
