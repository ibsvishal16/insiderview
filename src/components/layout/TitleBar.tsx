import React from 'react';
import { Minus, Plus, Square, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';

export interface TitleBarProps {
  showTabs?: boolean;
}

export const TitleBar: React.FC<TitleBarProps> = ({ showTabs }) => {
  const connectionState = useAppStore((s) => s.connectionState);
  const chartTabs = useAppStore((s) => s.chartTabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const addChartTab = useAppStore((s) => s.addChartTab);
  const closeChartTab = useAppStore((s) => s.closeChartTab);
  const setActiveChartTab = useAppStore((s) => s.setActiveChartTab);
  const authState = useAppStore((s) => s.authState);

  const shouldShowTabs =
    showTabs !== undefined ? showTabs : authState !== 'UNAUTHENTICATED';

  const handleMinimize = () => {
    void window.insiderview?.windowControls.minimize();
  };

  const handleToggleMaximize = () => {
    void window.insiderview?.windowControls.toggleMaximize();
  };

  const handleClose = () => {
    void window.insiderview?.windowControls.close();
  };

  const handleAddTab = (e: React.MouseEvent) => {
    e.stopPropagation();
    addChartTab();
  };

  return (
    <header className="titlebar" data-testid="app-titlebar">
      <div className="titlebar-brand">
        <span className="titlebar-caption">INSIDERVIEW DESKTOP</span>
        <span className="titlebar-conn-dot" data-state={connectionState} title={`Backend: ${connectionState}`} />
      </div>

      {shouldShowTabs ? (
        <div className="titlebar-tabs-container" data-testid="titlebar-tabs-container">
          <div className="titlebar-tabs-list">
            {chartTabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  data-testid={`chart-tab-${tab.id}`}
                  className={`titlebar-tab-item ${isActive ? 'active' : ''}`}
                  onClick={() => setActiveChartTab(tab.id)}
                  title={`${tab.symbol} · ${tab.timeframe}`}
                >
                  <span className="titlebar-tab-title">{tab.title || `${tab.symbol} · ${tab.timeframe}`}</span>
                  {chartTabs.length > 1 && (
                    <button
                      type="button"
                      className="titlebar-tab-close-btn"
                      data-testid={`chart-tab-close-${tab.id}`}
                      aria-label={`Close ${tab.title}`}
                      title="Close tab"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeChartTab(tab.id);
                      }}
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <button
            type="button"
            className="titlebar-add-tab-btn"
            data-testid="titlebar-add-tab-btn"
            aria-label="Add new chart tab"
            title="New Tab"
            onClick={handleAddTab}
          >
            <Plus size={14} />
          </button>
        </div>
      ) : (
        <div style={{ flex: 1 }} />
      )}

      <div className="titlebar-controls">
        <button
          type="button"
          className="win-btn"
          onClick={handleMinimize}
          aria-label="Minimize window"
          title="Minimize"
        >
          <Minus size={13} />
        </button>
        <button
          type="button"
          className="win-btn"
          onClick={handleToggleMaximize}
          aria-label="Maximize window"
          title="Maximize"
        >
          <Square size={11} />
        </button>
        <button
          type="button"
          className="win-btn win-btn-close"
          onClick={handleClose}
          aria-label="Close window"
          title="Close"
        >
          <X size={13} />
        </button>
      </div>
    </header>
  );
};
