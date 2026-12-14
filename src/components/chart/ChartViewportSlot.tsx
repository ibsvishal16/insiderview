import React, { Suspense, lazy } from 'react';
import { Crosshair, Clock, Link2 } from 'lucide-react';
import { CandlestickChartWorkspace } from './CandlestickChartWorkspace';
import { useAppStore } from '../../store/useAppStore';

const SecondaryChartSlot = lazy(() =>
  import('./SecondaryChartSlot').then((m) => ({ default: m.SecondaryChartSlot })),
);

export const ChartViewportSlot: React.FC = () => {
  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const chartTabs = useAppStore((s) => s.chartTabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const setActiveChartTab = useAppStore((s) => s.setActiveChartTab);
  const setMultiChartLayout = useAppStore((s) => s.setMultiChartLayout);
  const multiChartSync = useAppStore((s) => s.multiChartSync);
  const setMultiChartSync = useAppStore((s) => s.setMultiChartSync);

  // 1x Single Chart Layout
  if (!multiChartLayout || multiChartLayout === '1x') {
    return <CandlestickChartWorkspace />;
  }

  // Multi-Chart Layouts: 2h, 2v, 4x
  const slotCount = multiChartLayout === '4x' ? 4 : 2;
  const activeTabs = chartTabs.slice(0, slotCount);

  // Grid styling based on layout mode
  const gridTrackMap: Record<'2h' | '2v' | '4x', { cols: string; rows: string }> = {
    '2h': { cols: '1fr 1fr', rows: '1fr' },
    '2v': { cols: '1fr', rows: '1fr 1fr' },
    '4x': { cols: '1fr 1fr', rows: '1fr 1fr' },
  };
  const tracks = gridTrackMap[multiChartLayout];
  const gridStyle: React.CSSProperties = {
    display: 'grid',
    gridTemplateColumns: tracks.cols,
    gridTemplateRows: tracks.rows,
    gap: '4px',
    width: '100%',
    height: '100%',
    padding: '2px',
    boxSizing: 'border-box',
    background: isDark ? '#0B0E14' : 'var(--bg-canvas, #eef2f6)',
  };

  const pillStyle = (active: boolean): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '2px 7px',
    borderRadius: '4px',
    fontSize: '10px',
    fontWeight: 600,
    cursor: 'pointer',
    border: active
      ? '1px solid rgba(56, 189, 248, 0.5)'
      : isDark
        ? '1px solid rgba(255,255,255,0.08)'
        : '1px solid rgba(15,23,42,0.12)',
    background: active
      ? 'rgba(56, 189, 248, 0.16)'
      : isDark
        ? 'rgba(255,255,255,0.03)'
        : 'rgba(15,23,42,0.03)',
    color: active ? '#38BDF8' : isDark ? '#94A3B8' : '#475569',
  });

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
      }}
    >
      {/* Multi-Chart Institutional Sync Bar */}
      <div
        data-testid="multichart-sync-bar"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: '26px',
          padding: '0 8px',
          background: isDark ? '#0E121B' : '#F8FAFC',
          borderBottom: isDark ? '1px solid rgba(255,255,255,0.07)' : '1px solid #E2E8F0',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span
            style={{
              fontSize: '10px',
              fontWeight: 700,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              color: isDark ? '#64748B' : '#64748B',
            }}
          >
            Multi-Chart Sync ({multiChartLayout.toUpperCase()})
          </span>
          <button
            type="button"
            data-testid="multichart-sync-crosshair"
            onClick={() => setMultiChartSync({ crosshair: !multiChartSync.crosshair })}
            style={pillStyle(multiChartSync.crosshair)}
            title="Mirror crosshair timestamp & price across all split charts at 60Hz"
          >
            <Crosshair size={11} />
            <span>Crosshair</span>
          </button>
          <button
            type="button"
            data-testid="multichart-sync-symbol"
            onClick={() => setMultiChartSync({ symbol: !multiChartSync.symbol })}
            style={pillStyle(multiChartSync.symbol)}
            title="Sync symbol across all split charts (keeps individual timeframes for MTF)"
          >
            <Link2 size={11} />
            <span>Symbol</span>
          </button>
          <button
            type="button"
            data-testid="multichart-sync-timeframe"
            onClick={() => setMultiChartSync({ timeframe: !multiChartSync.timeframe })}
            style={pillStyle(multiChartSync.timeframe)}
            title="Sync timeframe across all split charts"
          >
            <Clock size={11} />
            <span>Timeframe</span>
          </button>
        </div>
        <button
          type="button"
          onClick={() => setMultiChartLayout('1x')}
          style={pillStyle(false)}
          title="Return to single full-screen chart"
        >
          1× Single
        </button>
      </div>

      <div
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
                borderRadius: '4px',
                border: isActive
                  ? '2px solid var(--accent-primary, #2962FF)'
                  : isDark
                    ? '1px solid rgba(255, 255, 255, 0.08)'
                    : '1px solid var(--border-strong, #cbd5e1)',
                boxSizing: 'border-box',
                background: isDark ? '#0C0E14' : 'var(--bg-panel, #ffffff)',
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
                    onSelect={() => setActiveChartTab(tab.id)}
                    onMaximize={() => {
                      setActiveChartTab(tab.id);
                      setMultiChartLayout('1x');
                    }}
                  />
                </Suspense>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
