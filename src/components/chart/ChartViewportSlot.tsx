import React from 'react';
import { CandlestickChartWorkspace } from './CandlestickChartWorkspace';
import { SecondaryChartSlot } from './SecondaryChartSlot';
import { useAppStore } from '../../store/useAppStore';

export const ChartViewportSlot: React.FC = () => {
  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const chartTabs = useAppStore((s) => s.chartTabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const setActiveChartTab = useAppStore((s) => s.setActiveChartTab);
  const setMultiChartLayout = useAppStore((s) => s.setMultiChartLayout);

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

  return (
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
            )}
          </div>
        );
      })}
    </div>
  );
};
