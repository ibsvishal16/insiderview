import React from 'react';
import { CandlestickChartWorkspace } from './CandlestickChartWorkspace';
import { SecondaryChartSlot } from './SecondaryChartSlot';
import { useAppStore } from '../../store/useAppStore';

export const ChartViewportSlot: React.FC = () => {
  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const chartTabs = useAppStore((s) => s.chartTabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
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
  const getGridStyle = (): React.CSSProperties => {
    if (multiChartLayout === '2h') {
      return {
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gridTemplateRows: '1fr',
        gap: '4px',
        width: '100%',
        height: '100%',
        padding: '2px',
        boxSizing: 'border-box',
        background: '#0B0E14',
      };
    }
    if (multiChartLayout === '2v') {
      return {
        display: 'grid',
        gridTemplateColumns: '1fr',
        gridTemplateRows: '1fr 1fr',
        gap: '4px',
        width: '100%',
        height: '100%',
        padding: '2px',
        boxSizing: 'border-box',
        background: '#0B0E14',
      };
    }
    // 4x Quad Grid
    return {
      display: 'grid',
      gridTemplateColumns: '1fr 1fr',
      gridTemplateRows: '1fr 1fr',
      gap: '4px',
      width: '100%',
      height: '100%',
      padding: '2px',
      boxSizing: 'border-box',
      background: '#0B0E14',
    };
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
        ...getGridStyle(),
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
              border: isActive ? '2px solid #2962FF' : '1px solid rgba(255, 255, 255, 0.08)',
              boxSizing: 'border-box',
              background: '#0C0E14',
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
