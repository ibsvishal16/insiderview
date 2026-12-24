import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Scissors,
  Play,
  Pause,
  SkipForward,
  SkipBack,
  X,
  ChevronDown,
  GripVertical,
  TrendingUp,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { convertAmountToAccountCurrency } from '../../services/trading/ExchangeSpecEngine';
import { resolveSubBarTimeframe } from '../../utils/tickReplayEngine';

interface SpeedOption {
  label: string;
  ms: number;
}

const SPEED_OPTIONS: SpeedOption[] = [
  { label: '0.1s (10x)', ms: 100 },
  { label: '0.2s (5x)', ms: 200 },
  { label: '0.5s (2x)', ms: 500 },
  { label: '1s (1x)', ms: 1000 },
  { label: '2s (0.5x)', ms: 2000 },
  { label: '3s (0.33x)', ms: 3000 },
];

export const ReplayControlBar: React.FC = () => {
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  if (!isReplayActive) return null;
  return <ReplayControlBarInner />;
};

const ReplayControlBarInner: React.FC = () => {
  const isReplayActive = true;
  const isReplaySelecting = useAppStore((s) => s.isReplaySelecting);
  const replayCutIndex = useAppStore((s) => s.replayCutIndex);
  const replaySpeedMs = useAppStore((s) => s.replaySpeedMs);
  const isReplayPlaying = useAppStore((s) => s.isReplayPlaying);
  const replayFullCandles = useAppStore((s) => s.replayFullCandles);
  const replayGranularity = useAppStore((s) => s.replayGranularity);
  const replayTickIndex = useAppStore((s) => s.replayTickIndex);
  const replayTicksPerBar = useAppStore((s) => s.replayTicksPerBar);
  const replayCurrentTicks = useAppStore((s) => s.replayCurrentTicks);
  const replaySubBarTimeframe = useAppStore((s) => s.replaySubBarTimeframe);
  const replaySubBarLoading = useAppStore((s) => s.replaySubBarLoading);
  const replaySubBarSource = useAppStore((s) => s.replaySubBarSource);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const candlesLength = useAppStore((s) => s.candles.length);

  const startReplaySelect = useAppStore((s) => s.startReplaySelect);
  const cancelReplaySelect = useAppStore((s) => s.cancelReplaySelect);
  const setReplayCutIndex = useAppStore((s) => s.setReplayCutIndex);
  const stepReplayForward = useAppStore((s) => s.stepReplayForward);
  const stepReplayBackward = useAppStore((s) => s.stepReplayBackward);
  const toggleReplayPlay = useAppStore((s) => s.toggleReplayPlay);
  const setReplaySpeed = useAppStore((s) => s.setReplaySpeed);
  const setReplayGranularity = useAppStore((s) => s.setReplayGranularity);
  const exitReplay = useAppStore((s) => s.exitReplay);

  const paperPositions = useAppStore((s) => s.paperPositions);
  const paperAccount = useAppStore((s) => s.paperAccount);
  const isPaperBottomPanelOpen = useAppStore((s) => s.isPaperBottomPanelOpen);
  const togglePaperBottomPanel = useAppStore((s) => s.togglePaperBottomPanel);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);

  const replayOpenPositions = useMemo(
    () => paperPositions.filter((p) => p.isReplay),
    [paperPositions],
  );
  const accountCurrency = paperAccount?.currency === 'INR' ? 'INR' : 'USD';
  const accountCurrencySymbol = accountCurrency === 'INR' ? '₹' : '$';
  const replayTotalPnl = useMemo(
    () =>
      replayOpenPositions.reduce((acc, p) => {
        const raw = Number.isFinite(p.unrealizedPnl) ? p.unrealizedPnl : 0;
        const posCurr = p.currency === 'INR' ? 'INR' : 'USD';
        return acc + convertAmountToAccountCurrency(raw, posCurr, accountCurrency);
      }, 0),
    [replayOpenPositions, accountCurrency],
  );

  const [isSpeedMenuOpen, setIsSpeedMenuOpen] = useState(false);
  const speedMenuRef = useRef<HTMLDivElement | null>(null);

  // Position & Dragging
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ clientX: number; clientY: number; posX: number; posY: number }>({
    clientX: 0,
    clientY: 0,
    posX: 0,
    posY: 0,
  });
  const barRef = useRef<HTMLDivElement | null>(null);

  // Close speed menu on outside click
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (speedMenuRef.current && !speedMenuRef.current.contains(e.target as Node)) {
        setIsSpeedMenuOpen(false);
      }
    };
    if (isSpeedMenuOpen) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, [isSpeedMenuOpen]);

  // Handle Dragging
  const handleDragStart = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input')) return;
    setIsDragging(true);
    const rect = barRef.current?.getBoundingClientRect();
    const currentX = rect ? rect.left : 0;
    const currentY = rect ? rect.top : 0;
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      posX: currentX,
      posY: currentY,
    };
  };

  const handleMouseMove = useCallback(
    (e: MouseEvent) => {
      if (!isDragging) return;
      const dx = e.clientX - dragStartRef.current.clientX;
      const dy = e.clientY - dragStartRef.current.clientY;
      const nextX = Math.max(10, Math.min(window.innerWidth - 300, dragStartRef.current.posX + dx));
      const nextY = Math.max(10, Math.min(window.innerHeight - 80, dragStartRef.current.posY + dy));
      setPosition({ x: nextX, y: nextY });
    },
    [isDragging],
  );

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  useEffect(() => {
    if (isDragging) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, handleMouseMove, handleMouseUp]);

  // Global Keyboard Shortcuts when Replay is active
  useEffect(() => {
    if (!isReplayActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target as HTMLElement)?.isContentEditable
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        toggleReplayPlay();
      } else if (e.code === 'ArrowRight' || e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        stepReplayForward();
      } else if (e.code === 'ArrowLeft' || e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        stepReplayBackward();
      } else if (e.code === 'Escape') {
        const st = useAppStore.getState();
        // Never exit Bar Replay when the user presses Escape to dismiss an open modal/palette
        if (
          st.isSettingsModalOpen ||
          st.isCommandPaletteOpen ||
          st.isSymbolSearchModalOpen ||
          st.isIndicatorsModalOpen ||
          st.isHotkeyModalOpen ||
          st.isCreateAlertModalOpen ||
          st.isIndicatorSettingsModalOpen ||
          st.isFRVPSettingsModalOpen ||
          st.isDeltaProfileSettingsModalOpen ||
          st.isVolumeBubbleSettingsModalOpen ||
          Boolean(st.editingDrawingId)
        ) {
          return;
        }
        if (isReplaySelecting) {
          cancelReplaySelect();
        } else {
          exitReplay();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isReplayActive,
    isReplaySelecting,
    toggleReplayPlay,
    stepReplayForward,
    stepReplayBackward,
    cancelReplaySelect,
    exitReplay,
  ]);

  const totalBars = replayFullCandles.length > 0 ? replayFullCandles.length : candlesLength;
  const currentBarIndex = Math.min(totalBars, replayCutIndex + 1);
  const currentCandle = replayFullCandles[replayCutIndex] ?? null;
  const isIntraBarMode = replayGranularity === 'tick' || replayGranularity === 'subbar';
  const activeIntraTick =
    isIntraBarMode && replayCurrentTicks.length > 0
      ? replayCurrentTicks[Math.min(replayTickIndex, replayCurrentTicks.length - 1)] ?? null
      : null;
  const displayedTimestampMs = activeIntraTick?.timestampMs ?? currentCandle?.openTimeMs ?? null;
  const resolvedSubTf = replaySubBarTimeframe ?? resolveSubBarTimeframe(activeTimeframe);

  const formatCandleTime = (ms: number) => {
    const d = new Date(ms);
    return `${d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })} ${d.toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })}`;
  };

  const currentSpeedObj = SPEED_OPTIONS.find((s) => s.ms === replaySpeedMs) || {
    label: `${replaySpeedMs / 1000}s`,
    ms: replaySpeedMs,
  };

  const canStepBack =
    replayCutIndex > 0 || (isIntraBarMode && replayTickIndex > 0);
  const canStepForward =
    replayCutIndex < totalBars - 1 ||
    (isIntraBarMode &&
      replayCurrentTicks.length > 0 &&
      replayTickIndex < replayCurrentTicks.length - 1);

  const stylePosition: React.CSSProperties = position
    ? {
        position: 'fixed',
        left: `${position.x}px`,
        top: `${position.y}px`,
        transform: 'none',
        zIndex: 50,
      }
    : {
        position: 'absolute',
        bottom: '36px',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 45,
      };

  return (
    <div
      ref={barRef}
      className="replay-control-bar"
      data-testid="replay-control-bar"
      style={{
        ...stylePosition,
        display: 'flex',
        alignItems: 'center',
        background: '#1e222d',
        border: '1px solid #363a45',
        borderRadius: '8px',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.25)',
        padding: '4px 6px',
        color: '#d1d4dc',
        fontSize: '12px',
        userSelect: 'none',
      }}
      onMouseDown={(e) => {
        e.stopPropagation();
        handleDragStart(e);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {/* Drag Grip */}
      <div
        className="replay-bar-handle"
        title="Drag to reposition player"
        style={{ cursor: 'grab', padding: '0 4px', display: 'flex', alignItems: 'center', color: '#787b86' }}
      >
        <GripVertical size={14} />
      </div>

      {/* Jump to Bar (Cut) */}
      <button
        type="button"
        className={`replay-btn ${isReplaySelecting ? 'active-selecting' : ''}`}
        data-testid="replay-jump-button"
        title={isReplaySelecting ? 'Click any candle to cut chart (Esc to cancel)' : 'Jump to Bar: Click to select cut point'}
        onClick={() => {
          if (isReplaySelecting) {
            cancelReplaySelect();
          } else {
            startReplaySelect();
          }
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '4px',
          padding: '4px 8px',
          background: isReplaySelecting ? 'rgba(41, 98, 255, 0.25)' : 'transparent',
          border: isReplaySelecting ? '1px solid #2962ff' : '1px solid transparent',
          borderRadius: '4px',
          color: isReplaySelecting ? '#2962ff' : '#d1d4dc',
          cursor: 'pointer',
          fontWeight: 600,
        }}
      >
        <Scissors size={15} />
        <span>Jump</span>
      </button>

      <div style={{ width: '1px', height: '18px', background: '#363a45', margin: '0 4px' }} />

      {/* Step Backward */}
      <button
        type="button"
        className="replay-btn"
        data-testid="replay-step-backward-button"
        title="Step Backward 1 Bar (Left Arrow / P)"
        disabled={!canStepBack}
        onClick={() => stepReplayBackward()}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '5px',
          background: 'transparent',
          border: 'none',
          borderRadius: '4px',
          color: canStepBack ? '#d1d4dc' : '#50535e',
          cursor: canStepBack ? 'pointer' : 'default',
        }}
      >
        <SkipBack size={15} />
      </button>

      {/* Play / Pause */}
      <button
        type="button"
        className="replay-btn replay-play-btn"
        data-testid="replay-play-pause-button"
        title={
          isReplayPlaying
            ? 'Pause (Space)'
            : !canStepForward
              ? 'Reached live market — click to close Bar Replay and return to live price'
              : 'Play (Space)'
        }
        onClick={() => toggleReplayPlay()}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '5px 8px',
          background: isReplayPlaying ? '#f23645' : '#2962ff',
          border: 'none',
          borderRadius: '4px',
          color: '#ffffff',
          cursor: 'pointer',
          margin: '0 2px',
          transition: 'background 0.15s ease',
        }}
      >
        {isReplayPlaying ? <Pause size={15} /> : <Play size={15} style={{ fill: '#ffffff' }} />}
      </button>

      {/* Step Forward */}
      <button
        type="button"
        className="replay-btn"
        data-testid="replay-step-forward-button"
        title="Step Forward 1 Bar (Right Arrow / N)"
        disabled={!canStepForward}
        onClick={() => stepReplayForward()}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '5px',
          background: 'transparent',
          border: 'none',
          borderRadius: '4px',
          color: canStepForward ? '#d1d4dc' : '#50535e',
          cursor: canStepForward ? 'pointer' : 'default',
        }}
      >
        <SkipForward size={15} />
      </button>

      <div style={{ width: '1px', height: '18px', background: '#363a45', margin: '0 4px' }} />

      {/* Multi-Timeframe Sub-Bar Smooth Replay Toggle (TradingView Pro Replay) */}
      <button
        type="button"
        className="replay-btn"
        data-testid="replay-subbar-toggle"
        title={
          replayGranularity === 'subbar'
            ? `Sub-Bar Smooth Replay active (${resolvedSubTf ? `${resolvedSubTf} candles` : 'smooth intra-bar ticks'}${replaySubBarSource === 'real' ? ' · real LTF data' : ''})`
            : `Enable Sub-Bar Smooth Replay (${resolvedSubTf ? `builds ${activeTimeframe} candles smoothly using real ${resolvedSubTf} bars` : 'smooth intra-bar candle build'})`
        }
        onClick={() => setReplayGranularity(replayGranularity === 'subbar' ? 'bar' : 'subbar')}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '4px',
          padding: '3px 7px',
          marginRight: '3px',
          background:
            replayGranularity === 'subbar'
              ? 'rgba(8, 153, 129, 0.2)'
              : 'rgba(255, 255, 255, 0.04)',
          border:
            replayGranularity === 'subbar'
              ? '1px solid rgba(8, 153, 129, 0.55)'
              : '1px solid #363a45',
          borderRadius: '4px',
          color: replayGranularity === 'subbar' ? '#26A69A' : '#b2b5be',
          cursor: 'pointer',
          fontSize: '10px',
          fontWeight: 700,
          letterSpacing: '0.02em',
        }}
      >
        {replayGranularity === 'subbar' && (
          <span
            style={{
              width: '5px',
              height: '5px',
              borderRadius: '50%',
              background: replaySubBarLoading
                ? '#F59E0B'
                : replaySubBarSource === 'real'
                  ? '#089981'
                  : '#38BDF8',
              flexShrink: 0,
            }}
          />
        )}
        <span>{resolvedSubTf ? `SUB ${resolvedSubTf}` : 'SUB'}</span>
        {replayGranularity === 'subbar' && activeIntraTick && (
          <span style={{ fontSize: '9px', opacity: 0.9, fontVariantNumeric: 'tabular-nums' }}>
            {activeIntraTick.source === 'real' && activeIntraTick.totalSubBars
              ? `${(activeIntraTick.subBarIndex ?? 0) + 1}/${activeIntraTick.totalSubBars}`
              : `${replayTickIndex + 1}/${replayCurrentTicks.length}`}
          </span>
        )}
      </button>

      {/* Bar vs Tick Granularity Toggle (ATAS Tick-by-Tick Replay) */}
      <button
        type="button"
        className="replay-btn"
        data-testid="replay-granularity-toggle"
        title={
          replayGranularity === 'tick'
            ? 'Tick-by-Tick Intra-Bar Replay (click to switch to Bar-by-Bar)'
            : 'Bar-by-Bar Replay (click to switch to Tick-by-Tick intra-bar mode)'
        }
        onClick={() => setReplayGranularity(replayGranularity === 'tick' ? 'bar' : 'tick')}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '4px',
          padding: '3px 7px',
          background: replayGranularity === 'tick' ? 'rgba(56, 189, 248, 0.18)' : 'rgba(255, 255, 255, 0.04)',
          border: replayGranularity === 'tick' ? '1px solid rgba(56, 189, 248, 0.45)' : '1px solid #363a45',
          borderRadius: '4px',
          color: replayGranularity === 'tick' ? '#38bdf8' : '#b2b5be',
          cursor: 'pointer',
          fontSize: '10px',
          fontWeight: 700,
          letterSpacing: '0.02em',
        }}
      >
        <span>{replayGranularity === 'tick' ? 'TICK' : 'BAR'}</span>
        {replayGranularity === 'tick' && (
          <span style={{ fontSize: '9px', opacity: 0.85 }}>
            {replayCurrentTicks.length > 0 ? `${replayTickIndex + 1}/${replayCurrentTicks.length}` : `×${replayTicksPerBar}`}
          </span>
        )}
      </button>

      <div style={{ width: '1px', height: '18px', background: '#363a45', margin: '0 4px' }} />

      {/* Speed Selector */}
      <div ref={speedMenuRef} style={{ position: 'relative' }}>
        <button
          type="button"
          className="replay-btn replay-speed-trigger"
          data-testid="replay-speed-button"
          title="Playback Speed"
          onClick={() => setIsSpeedMenuOpen(!isSpeedMenuOpen)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '3px',
            padding: '4px 6px',
            background: 'transparent',
            border: 'none',
            borderRadius: '4px',
            color: '#d1d4dc',
            cursor: 'pointer',
            fontSize: '11px',
            fontWeight: 600,
          }}
        >
          <span>{currentSpeedObj.label}</span>
          <ChevronDown size={12} />
        </button>

        {isSpeedMenuOpen && (
          <div
            className="replay-speed-popover"
            data-testid="replay-speed-popover"
            style={{
              position: 'absolute',
              bottom: '100%',
              left: 0,
              marginBottom: '6px',
              background: '#1e222d',
              border: '1px solid #363a45',
              borderRadius: '6px',
              boxShadow: '0 6px 16px rgba(0, 0, 0, 0.4)',
              minWidth: '110px',
              zIndex: 60,
              overflow: 'hidden',
            }}
          >
            {SPEED_OPTIONS.map((opt) => (
              <button
                key={opt.ms}
                type="button"
                className={`replay-speed-item ${opt.ms === replaySpeedMs ? 'selected' : ''}`}
                data-testid={`replay-speed-option-${opt.ms}`}
                onClick={() => {
                  setReplaySpeed(opt.ms);
                  setIsSpeedMenuOpen(false);
                }}
                style={{
                  display: 'block',
                  width: '100%',
                  padding: '6px 10px',
                  background: opt.ms === replaySpeedMs ? '#2962ff' : 'transparent',
                  color: opt.ms === replaySpeedMs ? '#ffffff' : '#d1d4dc',
                  border: 'none',
                  textAlign: 'left',
                  fontSize: '11px',
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div style={{ width: '1px', height: '18px', background: '#363a45', margin: '0 4px' }} />

      {/* Bar Counter, Scrubber & Timestamp */}
      <div
        className="replay-status-info"
        data-testid="replay-status-bar"
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '0 8px',
          lineHeight: '1.25',
          minWidth: '126px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <span style={{ fontSize: '11px', fontWeight: 600, color: '#f0f3fa' }}>
            Bar {currentBarIndex} / {totalBars}
          </span>
          {displayedTimestampMs !== null && (
            <span style={{ fontSize: '9.5px', color: '#787b86', fontVariantNumeric: 'tabular-nums' }}>
              {formatCandleTime(displayedTimestampMs)}
            </span>
          )}
        </div>
        {totalBars > 1 && (
          <input
            type="range"
            data-testid="replay-scrubber"
            min={0}
            max={Math.max(0, totalBars - 1)}
            value={Math.min(Math.max(0, totalBars - 1), replayCutIndex)}
            onChange={(e) => setReplayCutIndex(Number(e.target.value))}
            title="Scrub replay position"
            style={{
              width: '100%',
              height: '4px',
              marginTop: '3px',
              accentColor: '#2962ff',
              cursor: 'pointer',
            }}
          />
        )}
      </div>

      {/* Replay Trading Position / P&L Indicator */}
      {replayOpenPositions.length > 0 && (
        <>
          <div style={{ width: '1px', height: '18px', background: '#363a45', margin: '0 4px' }} />
          <div
            className="replay-pnl-indicator"
            data-testid="replay-pnl-indicator"
            title="Replay Open Position P&L (Click to view)"
            onClick={() => setPaperBottomPanelOpen(true)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 7px',
              borderRadius: '4px',
              background: replayTotalPnl >= 0 ? 'rgba(34, 197, 94, 0.18)' : 'rgba(242, 54, 69, 0.18)',
              border: `1px solid ${replayTotalPnl >= 0 ? '#22c55e' : '#f23645'}`,
              color: replayTotalPnl >= 0 ? '#22c55e' : '#f23645',
              fontWeight: 600,
              fontSize: '11px',
              cursor: 'pointer',
            }}
          >
            <span>
              {replayTotalPnl >= 0 ? '+' : '-'}
              {accountCurrencySymbol}
              {Math.abs(replayTotalPnl).toFixed(2)}
            </span>
          </div>
        </>
      )}

      {/* Quick Trade Panel Toggle */}
      <div style={{ width: '1px', height: '18px', background: '#363a45', margin: '0 4px' }} />
      <button
        type="button"
        className="replay-btn replay-trade-toggle-btn"
        data-testid="replay-trade-toggle-button"
        title="Toggle Paper Trading Panel for Replay"
        onClick={() => togglePaperBottomPanel()}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '4px',
          padding: '4px 8px',
          background: isPaperBottomPanelOpen ? 'rgba(41, 98, 255, 0.25)' : 'transparent',
          border: isPaperBottomPanelOpen ? '1px solid #2962ff' : '1px solid transparent',
          borderRadius: '4px',
          color: isPaperBottomPanelOpen ? '#2962ff' : '#d1d4dc',
          cursor: 'pointer',
          fontSize: '11px',
          fontWeight: 600,
        }}
      >
        <TrendingUp size={13} />
        <span>Trade</span>
      </button>

      <div style={{ width: '1px', height: '18px', background: '#363a45', margin: '0 4px' }} />

      {/* Exit Button */}
      <button
        type="button"
        className="replay-btn replay-exit-btn"
        data-testid="replay-exit-button"
        title="Exit Replay (Esc)"
        onClick={() => exitReplay()}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '5px',
          background: 'transparent',
          border: 'none',
          borderRadius: '4px',
          color: '#787b86',
          cursor: 'pointer',
          transition: 'color 0.15s ease',
        }}
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLElement).style.color = '#f23645';
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLElement).style.color = '#787b86';
        }}
      >
        <X size={15} />
      </button>
    </div>
  );
};
