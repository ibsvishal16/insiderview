import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Keyboard, RotateCcw, Search, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  HOTKEY_ACTION_CATALOG,
  detectHotkeyConflicts,
  formatKeyboardEventCombo,
  isAllowedHotkeyEvent,
  matchHotkeyAction,
  type HotkeyActionId,
  type HotkeyCategory,
} from '../../utils/hotkeyManager';

const CATEGORY_LABELS: Record<HotkeyCategory | 'all', string> = {
  all: 'All',
  trading: 'Trading',
  orderflow: 'Orderflow & Chart',
  window: 'Windows & UI',
};

export const HotkeyManagerModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isHotkeyModalOpen);
  const setHotkeyModalOpen = useAppStore((s) => s.setHotkeyModalOpen);
  const hotkeysEnabled = useAppStore((s) => s.hotkeysEnabled);
  const hotkeyBindings = useAppStore((s) => s.hotkeyBindings);
  const setHotkeysEnabled = useAppStore((s) => s.setHotkeysEnabled);
  const setHotkeyBinding = useAppStore((s) => s.setHotkeyBinding);
  const resetHotkeyBindings = useAppStore((s) => s.resetHotkeyBindings);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const isNebula = appTheme === 'nebula';

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<HotkeyCategory | 'all'>('all');
  const [capturingId, setCapturingId] = useState<HotkeyActionId | null>(null);
  const [captureHint, setCaptureHint] = useState<string | null>(null);

  const conflicts = useMemo(() => detectHotkeyConflicts(hotkeyBindings), [hotkeyBindings]);

  const filteredActions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return HOTKEY_ACTION_CATALOG.filter((item) => {
      if (category !== 'all' && item.category !== category) return false;
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (hotkeyBindings[item.id] || '').toLowerCase().includes(q)
      );
    });
  }, [category, query, hotkeyBindings]);

  useEffect(() => {
    if (!isOpen) {
      setCapturingId(null);
      setCaptureHint(null);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (capturingId) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') {
          setCapturingId(null);
          setCaptureHint(null);
          return;
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
          setHotkeyBinding(capturingId, '');
          setCapturingId(null);
          setCaptureHint(null);
          return;
        }
        if (!isAllowedHotkeyEvent(e)) {
          setCaptureHint('Use Ctrl / Alt / Shift + key, or a Function key (F1–F12).');
          return;
        }
        const combo = formatKeyboardEventCombo(e);
        if (combo) {
          setHotkeyBinding(capturingId, combo);
          setCapturingId(null);
          setCaptureHint(null);
        }
        return;
      }
      if (e.key === 'Escape' || matchHotkeyAction(e, hotkeyBindings) === 'ui.openHotkeys') {
        e.preventDefault();
        e.stopPropagation();
        setHotkeyModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, capturingId, hotkeyBindings, setHotkeyBinding, setHotkeyModalOpen]);

  if (!isOpen) return null;

  return (
    <div
      data-testid="hotkey-manager-modal"
      onClick={() => setHotkeyModalOpen(false)}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(2, 6, 23, 0.65)',
        backdropFilter: 'blur(3px)',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Institutional Hotkey Manager"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(640px, 94vw)',
          maxHeight: '84vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: '10px',
          overflow: 'hidden',
          background: isNebula ? '#090D1F' : isDark ? '#121723' : '#FFFFFF',
          border: isNebula ? '1px solid #1E284D' : isDark ? '1px solid #263147' : '1px solid #CBD5E1',
          color: isDark ? '#E2E8F0' : '#0F172A',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.5)',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: isDark ? '1px solid #1E293B' : '1px solid #E2E8F0',
            background: isDark ? '#0D111B' : '#F8FAFC',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Keyboard size={16} color="#38BDF8" />
            <span style={{ fontSize: '13.5px', fontWeight: 700 }}>
              Institutional Hotkey Manager
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              data-testid="hotkey-master-toggle"
              onClick={() => setHotkeysEnabled(!hotkeysEnabled)}
              style={{
                padding: '3px 9px',
                borderRadius: '5px',
                fontSize: '11px',
                fontWeight: 700,
                cursor: 'pointer',
                border: hotkeysEnabled
                  ? '1px solid rgba(16, 185, 129, 0.5)'
                  : '1px solid rgba(244, 63, 94, 0.5)',
                background: hotkeysEnabled
                  ? 'rgba(16, 185, 129, 0.16)'
                  : 'rgba(244, 63, 94, 0.16)',
                color: hotkeysEnabled ? '#34D399' : '#FB7185',
              }}
            >
              {hotkeysEnabled ? 'Hotkeys ON' : 'Hotkeys OFF'}
            </button>

            <button
              type="button"
              data-testid="hotkey-reset-btn"
              onClick={resetHotkeyBindings}
              title="Reset all hotkeys to institutional defaults"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '3px 8px',
                borderRadius: '5px',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
                border: isDark ? '1px solid #334155' : '1px solid #CBD5E1',
                background: 'transparent',
                color: isDark ? '#CBD5E1' : '#334155',
              }}
            >
              <RotateCcw size={11} />
              <span>Reset</span>
            </button>

            <button
              type="button"
              onClick={() => setHotkeyModalOpen(false)}
              style={{
                border: 'none',
                background: 'transparent',
                color: '#94A3B8',
                cursor: 'pointer',
                padding: '2px',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Search + Category Pills */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '10px 16px',
            borderBottom: isDark ? '1px solid #1E293B' : '1px solid #E2E8F0',
            flexWrap: 'wrap',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              flex: '1 1 200px',
              padding: '5px 8px',
              borderRadius: '6px',
              background: isDark ? '#0A0E17' : '#F1F5F9',
              border: isDark ? '1px solid #263147' : '1px solid #CBD5E1',
            }}
          >
            <Search size={13} color="#64748B" />
            <input
              type="text"
              placeholder="Search action or shortcut..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{
                flex: 1,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: 'inherit',
                fontSize: '12px',
              }}
            />
          </div>

          <div style={{ display: 'flex', gap: '4px' }}>
            {(['all', 'trading', 'orderflow', 'window'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                style={{
                  padding: '4px 8px',
                  borderRadius: '5px',
                  fontSize: '11px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border:
                    category === cat
                      ? '1px solid rgba(56, 189, 248, 0.5)'
                      : isDark
                        ? '1px solid #1E293B'
                        : '1px solid #CBD5E1',
                  background:
                    category === cat ? 'rgba(56, 189, 248, 0.16)' : 'transparent',
                  color: category === cat ? '#38BDF8' : isDark ? '#94A3B8' : '#475569',
                }}
              >
                {CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        </div>

        {captureHint && (
          <div
            data-testid="hotkey-capture-hint"
            style={{
              padding: '6px 16px',
              background: 'rgba(56, 189, 248, 0.14)',
              borderBottom: '1px solid rgba(56, 189, 248, 0.3)',
              color: '#7DD3FC',
              fontSize: '11px',
              fontWeight: 600,
            }}
          >
            {captureHint}
          </div>
        )}

        {conflicts.size > 0 && (
          <div
            data-testid="hotkey-conflict-banner"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '7px 16px',
              background: 'rgba(245, 158, 11, 0.14)',
              borderBottom: '1px solid rgba(245, 158, 11, 0.35)',
              color: '#FBBF24',
              fontSize: '11px',
              fontWeight: 600,
            }}
          >
            <AlertTriangle size={13} />
            <span>
              Duplicate shortcut detected ({Array.from(conflicts.keys()).join(', ')}). Click any binding to reassign.
            </span>
          </div>
        )}

        {/* Action List */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '8px 16px 14px' }}>
          {filteredActions.map((item) => {
            const combo = hotkeyBindings[item.id] || '';
            const isCapturing = capturingId === item.id;
            const hasConflict = Boolean(combo && conflicts.has(combo));
            return (
              <div
                key={item.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  padding: '8px 6px',
                  borderBottom: isDark ? '1px solid rgba(30, 41, 59, 0.7)' : '1px solid #F1F5F9',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '12px', fontWeight: 600 }}>{item.label}</div>
                  <div style={{ fontSize: '10.5px', color: '#64748B', marginTop: '1px' }}>
                    {item.description}
                  </div>
                </div>

                <button
                  type="button"
                  data-testid={`hotkey-bind-${item.id}`}
                  onClick={() => setCapturingId(isCapturing ? null : item.id)}
                  title="Click and press new key combination (Backspace to unbind, Esc to cancel)"
                  style={{
                    minWidth: '106px',
                    padding: '4px 10px',
                    borderRadius: '5px',
                    fontSize: '11px',
                    fontWeight: 700,
                    fontFamily: 'ui-monospace, "JetBrains Mono", Consolas, monospace',
                    cursor: 'pointer',
                    textAlign: 'center',
                    border: isCapturing
                      ? '1px solid #38BDF8'
                      : hasConflict
                        ? '1px solid #F59E0B'
                        : isDark
                          ? '1px solid #334155'
                          : '1px solid #CBD5E1',
                    background: isCapturing
                      ? 'rgba(56, 189, 248, 0.22)'
                      : hasConflict
                        ? 'rgba(245, 158, 11, 0.16)'
                        : isDark
                          ? '#0A0E17'
                          : '#F8FAFC',
                    color: isCapturing
                      ? '#7DD3FC'
                      : hasConflict
                        ? '#FBBF24'
                        : combo
                          ? isDark
                            ? '#F1F5F9'
                            : '#0F172A'
                          : '#64748B',
                  }}
                >
                  {isCapturing ? 'Press keys…' : combo || 'Unbound'}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
