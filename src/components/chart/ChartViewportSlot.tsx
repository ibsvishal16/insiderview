import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { CandlestickChartWorkspace } from './CandlestickChartWorkspace';
import { useAppStore } from '../../store/useAppStore';
import { getVisibleMultiChartTabs } from '../../utils/multiChartSyncBus';

const SecondaryChartSlot = lazy(() =>
  import('./SecondaryChartSlot').then((m) => ({ default: m.SecondaryChartSlot })),
);

type ResizableLayoutMode = '2h' | '2v' | '3l' | '3c' | '4x';
type SplitterDragKind = 'col' | 'row' | 'both' | 'col1' | 'col2';

interface MultiChartSplits {
  '2h': { col: number };
  '2v': { row: number };
  '3l': { col: number; row: number };
  '3c': { col1: number; col2: number };
  '4x': { col: number; row: number };
}

const SPLITS_STORAGE_KEY = 'insiderview_multichart_splits_v1';
const MIN_PANE_PCT = 15;
const MAX_PANE_PCT = 85;

const DEFAULT_MULTI_CHART_SPLITS: MultiChartSplits = {
  '2h': { col: 50 },
  '2v': { row: 50 },
  '3l': { col: 55.5, row: 50 },
  '3c': { col1: 33.33, col2: 66.67 },
  '4x': { col: 50, row: 50 },
};

function clampPct(val: unknown, fallback: number, min = MIN_PANE_PCT, max = MAX_PANE_PCT): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val * 100) / 100));
}

function loadStoredMultiChartSplits(): MultiChartSplits {
  try {
    if (typeof window === 'undefined') return DEFAULT_MULTI_CHART_SPLITS;
    const raw = window.localStorage.getItem(SPLITS_STORAGE_KEY);
    if (!raw) return DEFAULT_MULTI_CHART_SPLITS;
    const parsed = JSON.parse(raw) as Partial<MultiChartSplits>;
    const c1 = clampPct(parsed['3c']?.col1, DEFAULT_MULTI_CHART_SPLITS['3c'].col1, MIN_PANE_PCT, 70);
    const c2 = clampPct(
      parsed['3c']?.col2,
      DEFAULT_MULTI_CHART_SPLITS['3c'].col2,
      Math.min(85, c1 + MIN_PANE_PCT),
      MAX_PANE_PCT,
    );
    return {
      '2h': { col: clampPct(parsed['2h']?.col, DEFAULT_MULTI_CHART_SPLITS['2h'].col) },
      '2v': { row: clampPct(parsed['2v']?.row, DEFAULT_MULTI_CHART_SPLITS['2v'].row) },
      '3l': {
        col: clampPct(parsed['3l']?.col, DEFAULT_MULTI_CHART_SPLITS['3l'].col),
        row: clampPct(parsed['3l']?.row, DEFAULT_MULTI_CHART_SPLITS['3l'].row),
      },
      '3c': { col1: c1, col2: c2 },
      '4x': {
        col: clampPct(parsed['4x']?.col, DEFAULT_MULTI_CHART_SPLITS['4x'].col),
        row: clampPct(parsed['4x']?.row, DEFAULT_MULTI_CHART_SPLITS['4x'].row),
      },
    };
  } catch {
    return DEFAULT_MULTI_CHART_SPLITS;
  }
}

function persistMultiChartSplits(splits: MultiChartSplits): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SPLITS_STORAGE_KEY, JSON.stringify(splits));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function isLayoutCustomSized(mode: ResizableLayoutMode, splits: MultiChartSplits): boolean {
  const eps = 0.25;
  if (mode === '2h') return Math.abs(splits['2h'].col - DEFAULT_MULTI_CHART_SPLITS['2h'].col) > eps;
  if (mode === '2v') return Math.abs(splits['2v'].row - DEFAULT_MULTI_CHART_SPLITS['2v'].row) > eps;
  if (mode === '3l') {
    return (
      Math.abs(splits['3l'].col - DEFAULT_MULTI_CHART_SPLITS['3l'].col) > eps ||
      Math.abs(splits['3l'].row - DEFAULT_MULTI_CHART_SPLITS['3l'].row) > eps
    );
  }
  if (mode === '3c') {
    return (
      Math.abs(splits['3c'].col1 - DEFAULT_MULTI_CHART_SPLITS['3c'].col1) > eps ||
      Math.abs(splits['3c'].col2 - DEFAULT_MULTI_CHART_SPLITS['3c'].col2) > eps
    );
  }
  return (
    Math.abs(splits['4x'].col - DEFAULT_MULTI_CHART_SPLITS['4x'].col) > eps ||
    Math.abs(splits['4x'].row - DEFAULT_MULTI_CHART_SPLITS['4x'].row) > eps
  );
}

export const ChartViewportSlot: React.FC = () => {
  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const chartTabs = useAppStore((s) => s.chartTabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const setActiveChartTab = useAppStore((s) => s.setActiveChartTab);
  const setMultiChartLayout = useAppStore((s) => s.setMultiChartLayout);

  const gridRef = useRef<HTMLDivElement | null>(null);
  const [splits, setSplits] = useState<MultiChartSplits>(() => loadStoredMultiChartSplits());
  const splitsRef = useRef<MultiChartSplits>(splits);
  splitsRef.current = splits;
  const [activeDrag, setActiveDrag] = useState<SplitterDragKind | null>(null);
  const [hoveredSplitter, setHoveredSplitter] = useState<SplitterDragKind | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleResetLayoutSplit = useCallback((mode: ResizableLayoutMode) => {
    setSplits((prev) => {
      const next: MultiChartSplits = {
        ...prev,
        [mode]: { ...DEFAULT_MULTI_CHART_SPLITS[mode] },
      } as MultiChartSplits;
      persistMultiChartSplits(next);
      return next;
    });
  }, []);

  const startSplitterDrag = useCallback(
    (mode: ResizableLayoutMode, kind: SplitterDragKind, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const gridEl = gridRef.current;
      if (!gridEl) return;

      dragCleanupRef.current?.();
      setActiveDrag(kind);

      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor =
        kind === 'row' ? 'row-resize' : kind === 'both' ? 'move' : 'col-resize';
      document.body.style.userSelect = 'none';

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const rect = gridEl.getBoundingClientRect();
        const w = rect.width > 0 ? rect.width : 1000;
        const h = rect.height > 0 ? rect.height : 600;
        const relX = ((moveEvent.clientX - rect.left) / w) * 100;
        const relY = ((moveEvent.clientY - rect.top) / h) * 100;

        setSplits((prev) => {
          let next: MultiChartSplits = prev;
          if (mode === '2h' && kind === 'col') {
            next = { ...prev, '2h': { col: clampPct(relX, prev['2h'].col) } };
          } else if (mode === '2v' && kind === 'row') {
            next = { ...prev, '2v': { row: clampPct(relY, prev['2v'].row) } };
          } else if (mode === '3l') {
            next = {
              ...prev,
              '3l': {
                col: kind === 'col' || kind === 'both' ? clampPct(relX, prev['3l'].col) : prev['3l'].col,
                row: kind === 'row' || kind === 'both' ? clampPct(relY, prev['3l'].row) : prev['3l'].row,
              },
            };
          } else if (mode === '3c') {
            if (kind === 'col1') {
              const maxCol1 = Math.max(MIN_PANE_PCT, prev['3c'].col2 - MIN_PANE_PCT);
              next = {
                ...prev,
                '3c': { ...prev['3c'], col1: clampPct(relX, prev['3c'].col1, MIN_PANE_PCT, maxCol1) },
              };
            } else if (kind === 'col2') {
              const minCol2 = Math.min(MAX_PANE_PCT, prev['3c'].col1 + MIN_PANE_PCT);
              next = {
                ...prev,
                '3c': { ...prev['3c'], col2: clampPct(relX, prev['3c'].col2, minCol2, MAX_PANE_PCT) },
              };
            }
          } else if (mode === '4x') {
            next = {
              ...prev,
              '4x': {
                col: kind === 'col' || kind === 'both' ? clampPct(relX, prev['4x'].col) : prev['4x'].col,
                row: kind === 'row' || kind === 'both' ? clampPct(relY, prev['4x'].row) : prev['4x'].row,
              },
            };
          }
          splitsRef.current = next;
          return next;
        });
      };

      const finishDrag = () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', finishDrag);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        setActiveDrag(null);
        persistMultiChartSplits(splitsRef.current);
        dragCleanupRef.current = null;
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', finishDrag);
      dragCleanupRef.current = finishDrag;
    },
    [],
  );

  const handleSelectSlotTab = useCallback(
    (tabId: string) => {
      setActiveChartTab(tabId);
    },
    [setActiveChartTab],
  );
  const handleMaximizeSlotTab = useCallback(
    (tabId: string) => {
      setActiveChartTab(tabId);
      setMultiChartLayout('1x');
    },
    [setActiveChartTab, setMultiChartLayout],
  );

  // 1x Single Chart Layout
  if (!multiChartLayout || multiChartLayout === '1x') {
    return <CandlestickChartWorkspace />;
  }

  // Multi-Chart Layouts: 2h, 2v, 3l (1 Big Left + 2 Right Stacked), 3c (3 Columns), 4x
  // Strictly exclude non-chart workspace tabs (COT, Calendar, Journal, Scanner, Option Chain)
  // via shared visible-slots helper so ChartViewportSlot & store sync always agree 1:1.
  const activeTabs = getVisibleMultiChartTabs(chartTabs, activeTabId, multiChartLayout);

  // Dynamic CSS Grid tracks driven by persisted mouse-resizable split ratios (fr units prevent gap overflow)
  const layoutMode: ResizableLayoutMode = multiChartLayout;
  const hasCustomSize = isLayoutCustomSized(layoutMode, splits);
  const defaultTrackMap: Record<ResizableLayoutMode, { cols: string; rows: string }> = {
    '2h': { cols: '1fr 1fr', rows: '1fr' },
    '2v': { cols: '1fr', rows: '1fr 1fr' },
    '3l': { cols: '1.25fr 1fr', rows: '1fr 1fr' },
    '3c': { cols: '1fr 1fr 1fr', rows: '1fr' },
    '4x': { cols: '1fr 1fr', rows: '1fr 1fr' },
  };
  const customTrackMap: Record<ResizableLayoutMode, { cols: string; rows: string }> = {
    '2h': {
      cols: `${splits['2h'].col.toFixed(2)}fr ${(100 - splits['2h'].col).toFixed(2)}fr`,
      rows: '1fr',
    },
    '2v': {
      cols: '1fr',
      rows: `${splits['2v'].row.toFixed(2)}fr ${(100 - splits['2v'].row).toFixed(2)}fr`,
    },
    '3l': {
      cols: `${splits['3l'].col.toFixed(2)}fr ${(100 - splits['3l'].col).toFixed(2)}fr`,
      rows: `${splits['3l'].row.toFixed(2)}fr ${(100 - splits['3l'].row).toFixed(2)}fr`,
    },
    '3c': {
      cols: `${splits['3c'].col1.toFixed(2)}fr ${(splits['3c'].col2 - splits['3c'].col1).toFixed(2)}fr ${(100 - splits['3c'].col2).toFixed(2)}fr`,
      rows: '1fr',
    },
    '4x': {
      cols: `${splits['4x'].col.toFixed(2)}fr ${(100 - splits['4x'].col).toFixed(2)}fr`,
      rows: `${splits['4x'].row.toFixed(2)}fr ${(100 - splits['4x'].row).toFixed(2)}fr`,
    },
  };
  const tracks = hasCustomSize ? customTrackMap[layoutMode] : defaultTrackMap[layoutMode];
  const gridStyle: React.CSSProperties = {
    position: 'relative',
    display: 'grid',
    gridTemplateColumns: tracks.cols,
    gridTemplateRows: tracks.rows,
    gap: '4px',
    width: '100%',
    height: '100%',
    padding: '0',
    boxSizing: 'border-box',
    background: isDark ? '#07090E' : '#EBEBEB',
  };

  const renderVerticalSplitter = (kind: 'col' | 'col1' | 'col2', pct: number, testId: string) => {
    const isLit = activeDrag === kind || activeDrag === 'both' || hoveredSplitter === kind;
    return (
      <div
        key={testId}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize chart width"
        data-testid={testId}
        title="Drag to resize width • Double-click to reset"
        onMouseDown={(e) => startSplitterDrag(layoutMode, kind, e)}
        onDoubleClick={(e) => {
          e.stopPropagation();
          handleResetLayoutSplit(layoutMode);
        }}
        onMouseEnter={() => setHoveredSplitter(kind)}
        onMouseLeave={() => setHoveredSplitter((cur) => (cur === kind ? null : cur))}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: `calc(${pct}% - 4px)`,
          width: '8px',
          cursor: 'col-resize',
          zIndex: 25,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            width: isLit ? '3px' : '2px',
            height: '100%',
            background: isLit
              ? '#2962FF'
              : isDark
                ? 'rgba(148, 163, 184, 0.18)'
                : 'rgba(15, 23, 42, 0.14)',
            transition: 'background 0.12s ease, width 0.12s ease',
            borderRadius: '1px',
          }}
        />
      </div>
    );
  };

  const renderHorizontalSplitter = (
    pct: number,
    testId: string,
    leftOffsetPct = 0,
  ) => {
    const isLit = activeDrag === 'row' || activeDrag === 'both' || hoveredSplitter === 'row';
    return (
      <div
        key={testId}
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize chart height"
        data-testid={testId}
        title="Drag to resize height • Double-click to reset"
        onMouseDown={(e) => startSplitterDrag(layoutMode, 'row', e)}
        onDoubleClick={(e) => {
          e.stopPropagation();
          handleResetLayoutSplit(layoutMode);
        }}
        onMouseEnter={() => setHoveredSplitter('row')}
        onMouseLeave={() => setHoveredSplitter((cur) => (cur === 'row' ? null : cur))}
        style={{
          position: 'absolute',
          left: leftOffsetPct > 0 ? `calc(${leftOffsetPct}% + 2px)` : 0,
          right: 0,
          top: `calc(${pct}% - 4px)`,
          height: '8px',
          cursor: 'row-resize',
          zIndex: 25,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            height: isLit ? '3px' : '2px',
            width: '100%',
            background: isLit
              ? '#2962FF'
              : isDark
                ? 'rgba(148, 163, 184, 0.18)'
                : 'rgba(15, 23, 42, 0.14)',
            transition: 'background 0.12s ease, height 0.12s ease',
            borderRadius: '1px',
          }}
        />
      </div>
    );
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        position: 'relative',
      }}
    >
      <div
        ref={gridRef}
        data-testid="multi-chart-grid"
        data-layout-mode={multiChartLayout}
        style={{
          flex: 1,
          width: '100%',
          height: '100%',
          minWidth: 0,
          minHeight: 0,
          boxSizing: 'border-box',
          ...gridStyle,
        }}
      >
        {hasCustomSize && (
          <button
            type="button"
            data-testid="multichart-reset-sizes"
            onClick={(e) => {
              e.stopPropagation();
              handleResetLayoutSplit(layoutMode);
            }}
            title="Reset split pane sizes to default"
            style={{
              position: 'absolute',
              top: 4,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 35,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              borderRadius: 999,
              fontSize: 10,
              fontWeight: 600,
              cursor: 'pointer',
              background: isDark ? 'rgba(19, 23, 34, 0.88)' : 'rgba(255, 255, 255, 0.92)',
              border: isDark ? '1px solid rgba(56, 189, 248, 0.4)' : '1px solid rgba(41, 98, 255, 0.35)',
              color: isDark ? '#7DD3FC' : '#2962FF',
              boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
            }}
          >
            <RotateCcw size={10} />
            <span>Reset Size</span>
          </button>
        )}
        {activeTabs.map((tab, idx) => {
          const isActive = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              data-testid={`multi-chart-cell-${idx}`}
              data-slot-active={isActive ? 'true' : 'false'}
              onClick={() => {
                if (!isActive) {
                  setActiveChartTab(tab.id);
                }
              }}
              style={{
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                width: '100%',
                height: '100%',
                minWidth: 0,
                minHeight: 0,
                overflow: 'hidden',
                borderRadius: '0',
                ...(multiChartLayout === '3l' && idx === 0 ? { gridRow: '1 / span 2' } : {}),
                border: isActive
                  ? '2px solid var(--accent-primary, #2962FF)'
                  : isDark
                    ? '1px solid var(--border-subtle)'
                    : 'none',
                boxSizing: 'border-box',
                background: 'var(--bg-canvas)',
              }}
            >
              {isActive ? (
                <CandlestickChartWorkspace />
              ) : (
                <Suspense fallback={null}>
                  <SecondaryChartSlot
                    tab={tab}
                    isActive={false}
                    slotIndex={idx}
                    onSelectTab={handleSelectSlotTab}
                    onMaximizeTab={handleMaximizeSlotTab}
                  />
                </Suspense>
              )}
            </div>
          );
        })}

        {/* Mouse-Draggable Multi-Chart Resize Splitters */}
        {layoutMode === '2h' && renderVerticalSplitter('col', splits['2h'].col, 'multichart-splitter-col')}
        {layoutMode === '2v' && renderHorizontalSplitter(splits['2v'].row, 'multichart-splitter-row')}
        {layoutMode === '3l' && (
          <>
            {renderVerticalSplitter('col', splits['3l'].col, 'multichart-splitter-col')}
            {renderHorizontalSplitter(splits['3l'].row, 'multichart-splitter-row', splits['3l'].col)}
          </>
        )}
        {layoutMode === '3c' && (
          <>
            {renderVerticalSplitter('col1', splits['3c'].col1, 'multichart-splitter-col-1')}
            {renderVerticalSplitter('col2', splits['3c'].col2, 'multichart-splitter-col-2')}
          </>
        )}
        {layoutMode === '4x' && (
          <>
            {renderVerticalSplitter('col', splits['4x'].col, 'multichart-splitter-col')}
            {renderHorizontalSplitter(splits['4x'].row, 'multichart-splitter-row')}
            <div
              role="separator"
              aria-label="Resize all 4 charts"
              data-testid="multichart-splitter-both"
              title="Drag to resize width & height • Double-click to reset"
              onMouseDown={(e) => startSplitterDrag('4x', 'both', e)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                handleResetLayoutSplit('4x');
              }}
              onMouseEnter={() => setHoveredSplitter('both')}
              onMouseLeave={() => setHoveredSplitter((cur) => (cur === 'both' ? null : cur))}
              style={{
                position: 'absolute',
                left: `calc(${splits['4x'].col}% - 7px)`,
                top: `calc(${splits['4x'].row}% - 7px)`,
                width: '14px',
                height: '14px',
                cursor: 'move',
                zIndex: 30,
                borderRadius: '50%',
                background:
                  activeDrag === 'both' || hoveredSplitter === 'both'
                    ? '#2962FF'
                    : isDark
                      ? 'rgba(148, 163, 184, 0.35)'
                      : 'rgba(15, 23, 42, 0.25)',
                border: `2px solid ${isDark ? '#0B0E14' : '#FFFFFF'}`,
                boxSizing: 'border-box',
                transition: 'background 0.12s ease',
              }}
            />
          </>
        )}
      </div>
    </div>
  );
};
