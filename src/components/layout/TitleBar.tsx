import React, { useEffect, useRef, useState } from 'react';
import { Activity, Keyboard, Minus, Plus, Square, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { ChartTabItem } from '../../types/market';
import { WINDOW_LINK_GROUPS, type WindowLinkGroup } from '../../utils/multiWindowLinkBus';

export interface TitleBarProps {
  showTabs?: boolean;
}

/**
 * Accepts negative screen coordinates for left-of-primary or above-primary multi-monitor setups,
 * while ignoring browser synthetic (0, 0) sentinel events emitted on dragend.
 */
export function hasValidScreenDropCoords(x: unknown, y: unknown): boolean {
  return (
    typeof x === 'number' &&
    typeof y === 'number' &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    (x !== 0 || y !== 0)
  );
}

export const TitleBar: React.FC<TitleBarProps> = ({ showTabs }) => {
  const connectionState = useAppStore((s) => s.connectionState);
  const chartTabs = useAppStore((s) => s.chartTabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const addChartTab = useAppStore((s) => s.addChartTab);
  const closeChartTab = useAppStore((s) => s.closeChartTab);
  const setActiveChartTab = useAppStore((s) => s.setActiveChartTab);
  const reorderChartTabs = useAppStore((s) => s.reorderChartTabs);
  const authState = useAppStore((s) => s.authState);
  const windowLinkGroup = useAppStore((s) => s.windowLinkGroup);
  const setWindowLinkGroup = useAppStore((s) => s.setWindowLinkGroup);
  const setHotkeyModalOpen = useAppStore((s) => s.setHotkeyModalOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';
  const activeLinkGroupObj =
    WINDOW_LINK_GROUPS.find((g) => g.id === windowLinkGroup) ?? WINDOW_LINK_GROUPS[0];

  const windowInstanceIdRef = useRef<string>(
    `win-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );

  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [dragOverPos, setDragOverPos] = useState<'left' | 'right' | null>(null);
  const dragStartPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const hasDroppedOnTabBarRef = useRef<boolean>(false);
  const activeDraggedTabRef = useRef<ChartTabItem | null>(null);
  const isTearingOffRef = useRef<boolean>(false);
  const lastDragScreenPosRef = useRef<{
    screenX: number;
    screenY: number;
    clientX: number;
    clientY: number;
  }>({
    screenX: 0,
    screenY: 0,
    clientX: 0,
    clientY: 0,
  });

  const triggerTearOff = (tab: ChartTabItem, explicitCoords?: { x: number; y: number }) => {
    if (isTearingOffRef.current) return;
    isTearingOffRef.current = true;
    hasDroppedOnTabBarRef.current = false;

    let isDockedGlobally = false;
    try {
      isDockedGlobally = localStorage.getItem('insiderview_drag_status') === 'docked';
      localStorage.removeItem('insiderview_active_drag_tab');
      localStorage.removeItem('insiderview_drag_status');
    } catch {}

    if (isDockedGlobally) {
      // Tab was successfully docked into another window!
      const isPopout =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('popout') === '1';
      const remainingTabs = useAppStore.getState().chartTabs;

      if (isPopout || remainingTabs.length <= 1) {
        if (window.insiderview?.windowControls?.close) {
          void window.insiderview.windowControls.close();
        } else if (typeof window !== 'undefined') {
          window.close();
        }
      } else {
        closeChartTab(tab.id);
      }
      return;
    }

    const lastPos = lastDragScreenPosRef.current;
    const hasExplicitCoords = explicitCoords
      ? hasValidScreenDropCoords(explicitCoords.x, explicitCoords.y)
      : false;
    const hasLastPos = hasValidScreenDropCoords(lastPos.screenX, lastPos.screenY);
    const dropX = hasExplicitCoords
      ? explicitCoords!.x
      : hasLastPos
        ? lastPos.screenX
        : typeof window !== 'undefined'
          ? (window.screenX || 0) + 120
          : 200;
    const dropY = hasExplicitCoords
      ? explicitCoords!.y
      : hasLastPos
        ? lastPos.screenY
        : typeof window !== 'undefined'
          ? (window.screenY || 0) + 120
          : 150;

    const popoutPayload = {
      symbol: tab.symbol,
      instrumentId: tab.instrumentId,
      exchange: tab.exchange,
      timeframe: tab.timeframe,
      chartType: tab.chartType,
      tabType: tab.tabType,
      optionChainUnderlying: tab.optionChainUnderlying,
      optionChainProvider: tab.optionChainProvider,
      linkGroup: windowLinkGroup,
      x: dropX,
      y: dropY,
    };

    if (window.insiderview?.windowControls?.popoutTab) {
      void window.insiderview.windowControls.popoutTab(popoutPayload);
    } else {
      const q = new URLSearchParams();
      if (tab.instrumentId) q.set('instrumentId', tab.instrumentId);
      if (tab.symbol) q.set('symbol', tab.symbol);
      if (tab.exchange) q.set('exchange', tab.exchange);
      if (tab.timeframe) q.set('timeframe', tab.timeframe);
      if (tab.chartType) q.set('chartType', tab.chartType);
      if (tab.tabType === 'option-chain') {
        q.set('view', 'option-chain');
        if (tab.optionChainUnderlying) q.set('underlying', tab.optionChainUnderlying);
        if (tab.optionChainProvider) q.set('provider', tab.optionChainProvider);
      } else if (tab.tabType === 'scanner') {
        q.set('view', 'scanner');
      } else if (tab.tabType === 'journal') {
        q.set('view', 'journal');
      } else if (tab.tabType === 'calendar') {
        q.set('view', 'calendar');
      } else if (tab.tabType === 'cot') {
        q.set('view', 'cot');
      }
      if (windowLinkGroup) q.set('linkGroup', windowLinkGroup);
      q.set('popout', '1');
      window.open(
        `/?${q.toString()}`,
        '_blank',
        `width=1280,height=800,left=${Math.max(0, dropX - 200)},top=${Math.max(0, dropY - 40)}`
      );
    }

    const currentTabs = useAppStore.getState().chartTabs;
    if (currentTabs.length > 1) {
      closeChartTab(tab.id);
    }
  };

  // Window-level dragover and drop listeners to eliminate 🚫 cursor and handle tear-off
  useEffect(() => {
    const onGlobalDragOver = (e: DragEvent) => {
      const types = e.dataTransfer?.types;
      const hasTabType =
        types && typeof (types as any).includes === 'function'
          ? (types as any).includes('application/insiderview-tab')
          : false;

      if (
        activeDraggedTabRef.current ||
        hasTabType ||
        (typeof localStorage !== 'undefined' &&
          localStorage.getItem('insiderview_drag_status') === 'dragging')
      ) {
        e.preventDefault();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = 'move';
        }
        if (hasValidScreenDropCoords(e.screenX, e.screenY)) {
          lastDragScreenPosRef.current = {
            screenX: e.screenX,
            screenY: e.screenY,
            clientX: e.clientX,
            clientY: e.clientY,
          };
        }
      }
    };

    const onGlobalDrop = (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      const isInsideTabBar = target?.closest('.titlebar-tabs-container') !== null;
      if (!isInsideTabBar && activeDraggedTabRef.current) {
        e.preventDefault();
        const hasEventScreen = hasValidScreenDropCoords(e.screenX, e.screenY);
        const hasLastScreen = hasValidScreenDropCoords(
          lastDragScreenPosRef.current.screenX,
          lastDragScreenPosRef.current.screenY,
        );
        const dropX = hasEventScreen
          ? e.screenX
          : hasLastScreen
            ? lastDragScreenPosRef.current.screenX
            : Number.isFinite(e.clientX)
              ? e.clientX
              : 0;
        const dropY = hasEventScreen
          ? e.screenY
          : hasLastScreen
            ? lastDragScreenPosRef.current.screenY
            : Number.isFinite(e.clientY)
              ? e.clientY
              : 0;
        triggerTearOff(activeDraggedTabRef.current, { x: dropX, y: dropY });
      }
    };

    window.addEventListener('dragover', onGlobalDragOver);
    window.addEventListener('drop', onGlobalDrop);

    return () => {
      window.removeEventListener('dragover', onGlobalDragOver);
      window.removeEventListener('drop', onGlobalDrop);
    };
  }, [closeChartTab]);

  // Listen for cross-window tab docking events
  useEffect(() => {
    const handleDockSignal = (data: { sourceWindowId?: string; tabId?: string }) => {
      if (!data) return;
      const currentTabs = useAppStore.getState().chartTabs;
      const matchesTab = Boolean(data.tabId && currentTabs.some((t) => t.id === data.tabId));
      const matchesWindow = Boolean(data.sourceWindowId && data.sourceWindowId === windowInstanceIdRef.current);
      if (!matchesTab && !matchesWindow) return;

      hasDroppedOnTabBarRef.current = true;
      isTearingOffRef.current = true; // prevent tear-off popout
      const isPopout =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('popout') === '1';

      if (isPopout || currentTabs.length <= 1) {
        if (window.insiderview?.windowControls?.close) {
          void window.insiderview.windowControls.close();
        } else if (typeof window !== 'undefined') {
          window.close();
        }
      } else if (data.tabId) {
        closeChartTab(data.tabId);
      }
    };

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel('insiderview_tab_sync');
        channel.onmessage = (event) => {
          if (event.data?.type === 'TAB_DOCKED') {
            handleDockSignal(event.data);
          }
        };
      } catch {}
    }

    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'insiderview_tab_dock_complete' && e.newValue) {
        try {
          const data = JSON.parse(e.newValue);
          handleDockSignal(data);
        } catch {}
      }
    };
    window.addEventListener('storage', handleStorage);

    return () => {
      channel?.close();
      window.removeEventListener('storage', handleStorage);
    };
  }, [closeChartTab]);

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

  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, tab: ChartTabItem) => {
    setDraggedTabId(tab.id);
    activeDraggedTabRef.current = tab;
    isTearingOffRef.current = false;
    dragStartPosRef.current = { x: e.screenX, y: e.screenY };
    lastDragScreenPosRef.current = {
      screenX: e.screenX,
      screenY: e.screenY,
      clientX: e.clientX,
      clientY: e.clientY,
    };
    hasDroppedOnTabBarRef.current = false;

    const payload = {
      sourceWindowId: windowInstanceIdRef.current,
      tab: {
        id: tab.id,
        symbol: tab.symbol,
        instrumentId: tab.instrumentId,
        timeframe: tab.timeframe,
        chartType: tab.chartType,
        tabType: tab.tabType,
        title: tab.title,
        exchange: tab.exchange,
        optionChainUnderlying: tab.optionChainUnderlying,
        optionChainProvider: tab.optionChainProvider,
      },
    };
    const json = JSON.stringify(payload);

    e.dataTransfer.setData('application/insiderview-tab', json);
    e.dataTransfer.setData('text/plain', json);
    e.dataTransfer.effectAllowed = 'move';

    try {
      localStorage.setItem('insiderview_active_drag_tab', json);
      localStorage.setItem('insiderview_drag_status', 'dragging');
    } catch {}
  };

  const handleDrag = (e: React.DragEvent<HTMLDivElement>) => {
    if (hasValidScreenDropCoords(e.screenX, e.screenY)) {
      lastDragScreenPosRef.current = {
        screenX: e.screenX,
        screenY: e.screenY,
        clientX: e.clientX,
        clientY: e.clientY,
      };
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>, index?: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';

    if (typeof index === 'number') {
      const rect = e.currentTarget.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      const pos = e.clientX < midX ? 'left' : 'right';
      if (dragOverIndex !== index || dragOverPos !== pos) {
        setDragOverIndex(index);
        setDragOverPos(pos);
      }
    } else {
      if (dragOverIndex !== null) {
        setDragOverIndex(null);
        setDragOverPos(null);
      }
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>, targetIndex?: number) => {
    e.preventDefault();
    e.stopPropagation();
    hasDroppedOnTabBarRef.current = true;
    isTearingOffRef.current = false;

    let rawData = '';
    try {
      rawData =
        e.dataTransfer.getData('application/insiderview-tab') ||
        e.dataTransfer.getData('text/plain');
    } catch {}

    if (!rawData) {
      try {
        rawData = localStorage.getItem('insiderview_active_drag_tab') || '';
      } catch {}
    }

    let parsedPayload: { sourceWindowId?: string; tab?: Partial<ChartTabItem> } | null = null;
    if (rawData) {
      try {
        parsedPayload = JSON.parse(rawData);
      } catch {
        // Fallback for simple tab ID string
        parsedPayload = { tab: { id: rawData } };
      }
    }

    const incomingTab = parsedPayload?.tab;
    const sourceWindowId = parsedPayload?.sourceWindowId;
    const isSameWindow = sourceWindowId
      ? sourceWindowId === windowInstanceIdRef.current
      : draggedTabId !== null;

    if (isSameWindow) {
      const effectiveDraggedId = incomingTab?.id || draggedTabId;
      if (effectiveDraggedId) {
        const fromIndex = chartTabs.findIndex((t) => t.id === effectiveDraggedId);
        const toIndex = typeof targetIndex === 'number' ? targetIndex : chartTabs.length - 1;
        if (fromIndex >= 0 && fromIndex !== toIndex) {
          reorderChartTabs(fromIndex, toIndex);
        }
      }
    } else if (incomingTab) {
      // Cross-window docking:
      try {
        localStorage.setItem('insiderview_drag_status', 'docked');
        localStorage.setItem(
          'insiderview_tab_dock_complete',
          JSON.stringify({
            sourceWindowId,
            tabId: incomingTab.id,
            timestamp: Date.now(),
          })
        );
      } catch {}

      if (typeof BroadcastChannel !== 'undefined') {
        try {
          const channel = new BroadcastChannel('insiderview_tab_sync');
          channel.postMessage({
            type: 'TAB_DOCKED',
            sourceWindowId,
            tabId: incomingTab.id,
          });
          channel.close();
        } catch {}
      }

      addChartTab({
        symbol: incomingTab.symbol,
        instrumentId: incomingTab.instrumentId || incomingTab.symbol,
        timeframe: incomingTab.timeframe,
        chartType: incomingTab.chartType,
        tabType: incomingTab.tabType,
        title: incomingTab.title,
        exchange: incomingTab.exchange,
        optionChainUnderlying: incomingTab.optionChainUnderlying,
        optionChainProvider: incomingTab.optionChainProvider,
      });

      if (typeof targetIndex === 'number' && targetIndex >= 0) {
        const currentTabs = useAppStore.getState().chartTabs;
        const newIdx = currentTabs.length - 1;
        if (newIdx >= 0 && targetIndex < currentTabs.length) {
          reorderChartTabs(newIdx, targetIndex);
        }
      }

      if (incomingTab.tabType === 'option-chain') {
        if (incomingTab.optionChainUnderlying) {
          useAppStore.getState().setOptionChainUnderlying(incomingTab.optionChainUnderlying);
        }
        if (incomingTab.optionChainProvider) {
          useAppStore.getState().setOptionChainProvider(incomingTab.optionChainProvider as any);
        }
      } else if (incomingTab.tabType === 'scanner') {
        useAppStore.setState({ activeWorkspace: 'scanner' });
      } else if (incomingTab.tabType === 'journal') {
        useAppStore.setState({ activeWorkspace: 'journal' });
      } else if (incomingTab.tabType === 'calendar') {
        useAppStore.setState({ activeWorkspace: 'calendar' });
      } else if (incomingTab.tabType === 'cot') {
        useAppStore.setState({ activeWorkspace: 'cot' });
      } else {
        useAppStore.setState({ activeWorkspace: 'chart' });
      }
    }

    activeDraggedTabRef.current = null;
    setDraggedTabId(null);
    setDragOverIndex(null);
    setDragOverPos(null);
  };

  const handleDragEnd = (e: React.DragEvent<HTMLDivElement>, tab: ChartTabItem) => {
    const droppedOnBar = hasDroppedOnTabBarRef.current;
    const isAlreadyTornOff = isTearingOffRef.current;
    activeDraggedTabRef.current = null;

    setDraggedTabId(null);
    setDragOverIndex(null);
    setDragOverPos(null);

    if (droppedOnBar || isAlreadyTornOff) return;

    let isDockedGlobally = false;
    try {
      isDockedGlobally = localStorage.getItem('insiderview_drag_status') === 'docked';
      localStorage.removeItem('insiderview_active_drag_tab');
      localStorage.removeItem('insiderview_drag_status');
    } catch {}

    if (isDockedGlobally) {
      // Tab was successfully docked into another window!
      const isPopout =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('popout') === '1';
      const remainingTabs = useAppStore.getState().chartTabs;

      if (isPopout || remainingTabs.length <= 1) {
        if (window.insiderview?.windowControls?.close) {
          void window.insiderview.windowControls.close();
        } else if (typeof window !== 'undefined') {
          window.close();
        }
      } else {
        closeChartTab(tab.id);
      }
      return;
    }

    // Track latest drop coordinates if available (supports negative coords on left/top monitors)
    const directValid = hasValidScreenDropCoords((e as any).screenX, (e as any).screenY);
    const nativeValid = hasValidScreenDropCoords(
      (e.nativeEvent as any)?.screenX,
      (e.nativeEvent as any)?.screenY,
    );
    const dropX = directValid
      ? (e as any).screenX
      : nativeValid
        ? (e.nativeEvent as any).screenX
        : lastDragScreenPosRef.current.screenX;
    const dropY = directValid
      ? (e as any).screenY
      : nativeValid
        ? (e.nativeEvent as any).screenY
        : lastDragScreenPosRef.current.screenY;

    if (hasValidScreenDropCoords(dropX, dropY)) {
      lastDragScreenPosRef.current = {
        ...lastDragScreenPosRef.current,
        screenX: dropX,
        screenY: dropY,
      };
    }

    // Dropped outside tab bar (e.g. desktop or workspace) -> tear off!
    triggerTearOff(tab);
  };

  return (
    <header className="titlebar" data-testid="app-titlebar">
      <div
        className="titlebar-brand"
        data-testid="titlebar-brand"
        title="Insiderview Desktop Trading Terminal"
      >
        <div className="header-brand-block" data-testid="header-branding" style={{ padding: 0, gap: '6px' }}>
          <Activity size={16} color="#2962FF" strokeWidth={2.4} className="titlebar-logo-icon" />
          <span className="header-brand-name" style={{ fontSize: '13px', fontWeight: 600 }}>Insiderview</span>
        </div>
        <span className="titlebar-conn-dot" data-state={connectionState} title={`Backend: ${connectionState}`} />
      </div>

      {shouldShowTabs ? (
        <div
          className="titlebar-tabs-container"
          data-testid="titlebar-tabs-container"
          onDragOver={(e) => handleDragOver(e)}
          onDrop={(e) => handleDrop(e)}
        >
          <div
            className="titlebar-tabs-list"
            onDragOver={(e) => handleDragOver(e)}
            onDrop={(e) => handleDrop(e)}
          >
            {chartTabs.map((tab, idx) => {
              const isActive = tab.id === activeTabId;
              const isOptionChainTab = tab.tabType === 'option-chain';
              const isScannerTab = tab.tabType === 'scanner';
              const isJournalTab = tab.tabType === 'journal';
              const isCalendarTab = tab.tabType === 'calendar';
              const isCotTab = tab.tabType === 'cot';
              const isDraggingThis = tab.id === draggedTabId;
              const isOverThis = dragOverIndex === idx;
              const overClass = isOverThis ? (dragOverPos === 'left' ? 'drag-over-left' : 'drag-over-right') : '';

              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  data-testid={`chart-tab-${tab.id}`}
                  className={`titlebar-tab-item ${isActive ? 'active' : ''} ${isOptionChainTab ? 'option-chain-tab' : ''} ${isScannerTab ? 'scanner-tab' : ''} ${isJournalTab ? 'journal-tab' : ''} ${isCalendarTab ? 'calendar-tab' : ''} ${isCotTab ? 'cot-tab' : ''} ${isDraggingThis ? 'is-dragging' : ''} ${overClass}`}
                  draggable={true}
                  onDragStart={(e) => handleDragStart(e, tab)}
                  onDrag={(e) => handleDrag(e)}
                  onDragOver={(e) => handleDragOver(e, idx)}
                  onDrop={(e) => handleDrop(e, idx)}
                  onDragEnd={(e) => handleDragEnd(e, tab)}
                  onClick={() => setActiveChartTab(tab.id)}
                  title={
                    isOptionChainTab
                      ? `Option Chain · ${tab.optionChainUnderlying || tab.symbol} (Drag to reorder or drag outside to pop out)`
                      : isScannerTab
                        ? `${tab.title || 'Scanner'} (Drag to reorder or drag outside to pop out)`
                        : isJournalTab
                          ? `${tab.title || 'Trading Journal'} (Drag to reorder or drag outside to pop out)`
                          : isCalendarTab
                            ? `${tab.title || 'Economic Calendar'} (Drag to reorder or drag outside to pop out)`
                            : isCotTab
                              ? `${tab.title || 'COT Report'} (Drag to reorder or drag outside to pop out)`
                              : `${tab.symbol} · ${tab.timeframe} (Drag to reorder or drag outside to pop out)`
                  }
                >
                  {isOptionChainTab ? (
                    <span className="titlebar-tab-badge-opt">OPT</span>
                  ) : isScannerTab ? (
                    <span
                      className="titlebar-tab-badge-opt"
                      style={{
                        background: 'rgba(16, 185, 129, 0.16)',
                        color: '#10B981',
                      }}
                    >
                      SCN
                    </span>
                  ) : isJournalTab ? (
                    <span
                      className="titlebar-tab-badge-opt"
                      style={{
                        background: 'rgba(56, 189, 248, 0.16)',
                        color: '#38BDF8',
                      }}
                    >
                      JRN
                    </span>
                  ) : isCalendarTab ? (
                    <span
                      className="titlebar-tab-badge-opt"
                      style={{
                        background: 'rgba(242, 54, 69, 0.16)',
                        color: '#F23645',
                      }}
                    >
                      CAL
                    </span>
                  ) : isCotTab ? (
                    <span
                      className="titlebar-tab-badge-opt"
                      style={{
                        background: 'rgba(41, 98, 255, 0.18)',
                        color: '#3B82F6',
                      }}
                    >
                      COT
                    </span>
                  ) : (
                    <span className="titlebar-tab-dot" aria-hidden="true" />
                  )}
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
                      draggable={false}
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

      {shouldShowTabs && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            marginRight: '6px',
            WebkitAppRegion: 'no-drag',
          } as React.CSSProperties}
        >
          {/* Multi-Monitor Window Symbol Link Group (Calm flat TradingView-grade trigger) */}
          <label
            className="titlebar-util-chip"
            title="Multi-Monitor Window Link Group (syncs symbol across popped-out DOM / Tape / Chart windows)"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              height: '22px',
              padding: '0 7px',
              borderRadius: '5px',
              border: '1px solid transparent',
              background: 'transparent',
              cursor: 'pointer',
            }}
          >
            <span
              style={{
                width: '7px',
                height: '7px',
                borderRadius: '50%',
                background: activeLinkGroupObj.color,
                display: 'inline-block',
                flexShrink: 0,
              }}
            />
            <select
              data-testid="titlebar-link-group-select"
              value={windowLinkGroup}
              onChange={(e) => setWindowLinkGroup(e.target.value as WindowLinkGroup)}
              style={{
                background: 'transparent',
                color: isLight ? '#0f0f0f' : 'var(--text-primary)',
                border: 'none',
                outline: 'none',
                fontSize: '11.5px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {WINDOW_LINK_GROUPS.map((g) => (
                <option
                  key={g.id}
                  value={g.id}
                  style={{
                    background: isLight ? '#FFFFFF' : '#1E222D',
                    color: isLight ? '#0F0F0F' : '#E2E8F0',
                  }}
                >
                  {g.label}
                </option>
              ))}
            </select>
          </label>

          {/* Institutional Hotkey Manager Trigger */}
          <button
            type="button"
            className="titlebar-util-chip"
            data-testid="titlebar-hotkeys-btn"
            onClick={() => setHotkeyModalOpen(true)}
            title="Institutional Hotkey Manager (Ctrl+Shift+K)"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              height: '22px',
              padding: '0 8px',
              borderRadius: '5px',
              border: '1px solid transparent',
              background: 'transparent',
              color: isLight ? '#0f0f0f' : 'var(--text-primary)',
              fontSize: '11.5px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            <Keyboard size={13} strokeWidth={1.6} color={isLight ? '#0f0f0f' : undefined} />
            <span>Hotkeys</span>
          </button>
        </div>
      )}

      {typeof window !== 'undefined' &&
        Boolean(window.insiderview) &&
        !window.insiderview?.__isWebRuntime && (
        <div className="titlebar-controls" data-testid="titlebar-controls">
          <button
            type="button"
            className="win-btn win-btn-minimize"
            data-testid="win-minimize-btn"
            onClick={handleMinimize}
            aria-label="Minimize window"
            title="Minimize"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            className="win-btn win-btn-maximize"
            data-testid="win-maximize-btn"
            onClick={handleToggleMaximize}
            aria-label="Maximize / Fullscreen"
            title="Maximize / Fullscreen"
          >
            <Square size={11} />
          </button>
          <button
            type="button"
            className="win-btn win-btn-close close"
            data-testid="win-close-btn"
            onClick={handleClose}
            aria-label="Close window"
            title="Close"
          >
            <X size={13} />
          </button>
        </div>
      )}
    </header>
  );
};
