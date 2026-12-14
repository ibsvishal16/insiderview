import React, { useEffect, useState } from 'react';
import { Minus, Pin, PinOff, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { OrderBookPanel } from './OrderBookPanel';
import { TimeSalesPanel } from './TimeSalesPanel';
import {
  WINDOW_LINK_GROUPS,
  type WindowLinkGroup,
} from '../../utils/multiWindowLinkBus';

export interface PopoutPanelShellProps {
  panel: 'dom' | 'tape';
}

export const PopoutPanelShell: React.FC<PopoutPanelShellProps> = ({ panel }) => {
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const windowLinkGroup = useAppStore((s) => s.windowLinkGroup);
  const setWindowLinkGroup = useAppStore((s) => s.setWindowLinkGroup);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);

  useEffect(() => {
    let active = true;
    const api = window.insiderview?.windowControls;
    if (api?.isAlwaysOnTop) {
      void api.isAlwaysOnTop().then((pinned) => {
        if (active) setAlwaysOnTop(Boolean(pinned));
      });
    }
    return () => {
      active = false;
    };
  }, []);

  const handleTogglePin = async () => {
    const api = window.insiderview?.windowControls;
    const next = !alwaysOnTop;
    if (api?.setAlwaysOnTop) {
      const confirmed = await api.setAlwaysOnTop(next);
      setAlwaysOnTop(Boolean(confirmed));
    } else {
      setAlwaysOnTop(next);
    }
  };

  const activeGroup =
    WINDOW_LINK_GROUPS.find((g) => g.id === windowLinkGroup) ?? WINDOW_LINK_GROUPS[0];

  return (
    <div
      data-testid={`popout-panel-shell-${panel}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        background: isDark ? '#0B0E14' : '#FFFFFF',
        color: isDark ? '#E2E8F0' : '#0F172A',
      }}
    >
      {/* Draggable Detached Panel TitleBar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: '32px',
          padding: '0 8px',
          background: isDark ? '#111622' : '#F1F5F9',
          borderBottom: isDark ? '1px solid #1E293B' : '1px solid #CBD5E1',
          userSelect: 'none',
          WebkitAppRegion: 'drag',
          flexShrink: 0,
        } as React.CSSProperties}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <span
            style={{
              fontSize: '10px',
              fontWeight: 700,
              letterSpacing: '0.06em',
              padding: '2px 6px',
              borderRadius: '4px',
              background: panel === 'dom' ? 'rgba(56, 189, 248, 0.16)' : 'rgba(16, 185, 129, 0.16)',
              color: panel === 'dom' ? '#38BDF8' : '#34D399',
              textTransform: 'uppercase',
            }}
          >
            {panel === 'dom' ? 'Smart DOM' : 'Smart Tape'}
          </span>
          <span
            style={{
              fontSize: '11.5px',
              fontWeight: 700,
              fontFamily: 'ui-monospace, "JetBrains Mono", Consolas, monospace',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {selectedSymbol || '—'}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            WebkitAppRegion: 'no-drag',
          } as React.CSSProperties}
        >
          {/* Multi-Monitor Color Link Group Selector */}
          <label
            title="Window Symbol Link Group (syncs symbol across detached monitors)"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 5px',
              borderRadius: '4px',
              border: `1px solid ${activeGroup.color}66`,
              background: `${activeGroup.color}1A`,
              cursor: 'pointer',
            }}
          >
            <span
              style={{
                width: '7px',
                height: '7px',
                borderRadius: '50%',
                background: activeGroup.color,
                display: 'inline-block',
              }}
            />
            <select
              data-testid="popout-link-group-select"
              value={windowLinkGroup}
              onChange={(e) => setWindowLinkGroup(e.target.value as WindowLinkGroup)}
              style={{
                background: 'transparent',
                color: isDark ? '#E2E8F0' : '#0F172A',
                border: 'none',
                outline: 'none',
                fontSize: '10px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {WINDOW_LINK_GROUPS.map((g) => (
                <option
                  key={g.id}
                  value={g.id}
                  style={{ background: '#111622', color: '#E2E8F0' }}
                >
                  {g.label}
                </option>
              ))}
            </select>
          </label>

          {/* Always-on-Top Pin Toggle */}
          <button
            type="button"
            data-testid="popout-pin-toggle"
            onClick={() => void handleTogglePin()}
            title={alwaysOnTop ? 'Unpin from Always on Top' : 'Pin Always on Top'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '24px',
              height: '22px',
              borderRadius: '4px',
              border: 'none',
              background: alwaysOnTop ? 'rgba(250, 204, 21, 0.2)' : 'transparent',
              color: alwaysOnTop ? '#FACC15' : '#94A3B8',
              cursor: 'pointer',
            }}
          >
            {alwaysOnTop ? <Pin size={12} /> : <PinOff size={12} />}
          </button>

          <button
            type="button"
            onClick={() => void window.insiderview?.windowControls.minimize()}
            title="Minimize"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '24px',
              height: '22px',
              borderRadius: '4px',
              border: 'none',
              background: 'transparent',
              color: '#94A3B8',
              cursor: 'pointer',
            }}
          >
            <Minus size={12} />
          </button>

          <button
            type="button"
            onClick={() => {
              if (window.insiderview?.windowControls?.close) {
                void window.insiderview.windowControls.close();
              } else {
                window.close();
              }
            }}
            title="Close detached window"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '24px',
              height: '22px',
              borderRadius: '4px',
              border: 'none',
              background: 'transparent',
              color: '#F87171',
              cursor: 'pointer',
            }}
          >
            <X size={13} />
          </button>
        </div>
      </header>

      {/* Detached Panel Content */}
      <main style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {panel === 'dom' ? (
          <OrderBookPanel isCollapsed={false} forceEnabled={true} />
        ) : (
          <TimeSalesPanel isCollapsed={false} forceEnabled={true} />
        )}
      </main>
    </div>
  );
};
