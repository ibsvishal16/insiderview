import React, { useEffect, useRef, useState } from 'react';
import { GripVertical, Settings, X } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import { useAppStore } from '../../store/useAppStore';

export interface DeltaProfileQuickToolbarProps {
  target: 'adp' | 'frdp';
  onSwitchTool?: (newTool: 'frvp' | 'avp') => void;
  onOpenSettings: () => void;
  onDelete: () => void;
  onClose: () => void;
}

const TITLE_MAP: Record<'adp' | 'frdp', string> = {
  adp: 'Anchored Delta Profile',
  frdp: 'Fixed Range Delta Profile',
};

export const DeltaProfileQuickToolbar: React.FC<DeltaProfileQuickToolbarProps> = ({
  target,
  onSwitchTool,
  onOpenSettings,
  onDelete,
  onClose,
}) => {
  const adpSettings = useAppStore((s) => s.adpSettings);
  const frdpSettings = useAppStore((s) => s.frdpSettings);
  const updateADPSettings = useAppStore((s) => s.updateADPSettings);
  const updateFRDPSettings = useAppStore((s) => s.updateFRDPSettings);

  const activeSettings = target === 'adp' ? adpSettings : frdpSettings;
  const calcMode = activeSettings.calculationMode || 'auto';

  const toggleMode = () => {
    const nextMode =
      calcMode === 'auto'
        ? 'real_volume'
        : calcMode === 'real_volume'
          ? 'intrabar_1m'
          : 'auto';
    if (target === 'adp') {
      updateADPSettings({ calculationMode: nextMode });
    } else {
      updateFRDPSettings({ calculationMode: nextMode });
    }
  };

  const hasFavBarVisible = useAppStore((s) => s.showFavoriteBar && s.favoriteDrawingTools.length > 0);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const el = barRef.current;
      const parent = el?.parentElement;
      const maxX = parent ? Math.max(8, parent.clientWidth - (el?.offsetWidth ?? 260) - 8) : 1400;
      const maxY = parent ? Math.max(8, parent.clientHeight - (el?.offsetHeight ?? 44) - 8) : 900;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      setPos({
        x: Math.max(8, Math.min(maxX, dragRef.current.origX + dx)),
        y: Math.max(8, Math.min(maxY, dragRef.current.origY + dy)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
      setIsDragging(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isDragging]);

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = barRef.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const r = el.getBoundingClientRect();
    const pr = parent.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pos ? pos.x : r.left - pr.left,
      origY: pos ? pos.y : r.top - pr.top,
    };
    setIsDragging(true);
  };

  return (
    <div
      ref={barRef}
      className="drawing-quick-toolbar"
      data-testid="delta-profile-quick-toolbar"
      style={
        pos
          ? { left: `${pos.x}px`, top: `${pos.y}px`, transform: 'none' }
          : hasFavBarVisible
            ? { top: '56px' }
            : undefined
      }
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="dqt-drag-grip"
        title="Drag toolbar"
        aria-label="Drag toolbar"
        onMouseDown={startDrag}
      >
        <GripVertical size={13} />
      </button>

      <span
        className="dqt-tool-badge"
        data-testid="delta-profile-quick-title"
        style={{ cursor: isDragging ? 'grabbing' : 'grab', userSelect: 'none', color: '#22C55E' }}
        onMouseDown={startDrag}
      >
        {TITLE_MAP[target]}
      </span>

      {/* 1-Click Profile Mode Toggle */}
      <div
        data-testid="delta-profile-mode-group"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 2,
          background: 'rgba(255, 255, 255, 0.08)',
          borderRadius: 4,
          padding: 2,
          marginLeft: 4,
        }}
      >
        <button
          type="button"
          data-testid="delta-profile-mode-vol"
          title="Switch to Volume Profile"
          onClick={() => {
            onSwitchTool?.(target === 'frdp' ? 'frvp' : 'avp');
          }}
          style={{
            background: 'transparent',
            color: '#848E9C',
            border: 'none',
            borderRadius: 3,
            padding: '2px 6px',
            fontSize: '10px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          VOL
        </button>
        <button
          type="button"
          data-testid="delta-profile-mode-delta"
          title="Active Delta Profile"
          style={{
            background: '#F23645',
            color: '#FFFFFF',
            border: 'none',
            borderRadius: 3,
            padding: '2px 6px',
            fontSize: '10px',
            fontWeight: 600,
            cursor: 'default',
          }}
        >
          DELTA
        </button>
      </div>

      <button
        type="button"
        className="dqt-btn"
        data-testid="delta-profile-quick-mode-toggle"
        title={`Volume Source: ${calcMode === 'intrabar_1m' ? '1m Intrabar (Click to switch to Auto)' : calcMode === 'real_volume' ? 'Real Volume (Click to switch to 1m Intrabar)' : 'Auto (Click to switch to Real Volume)'}`}
        onClick={toggleMode}
        style={{
          fontSize: 10.5,
          fontWeight: 600,
          padding: '2px 8px',
          color: calcMode === 'intrabar_1m' ? '#F59E0B' : calcMode === 'real_volume' ? '#10B981' : '#38BDF8',
          backgroundColor:
            calcMode === 'intrabar_1m'
              ? 'rgba(245, 158, 11, 0.14)'
              : calcMode === 'real_volume'
                ? 'rgba(16, 185, 129, 0.14)'
                : 'rgba(56, 189, 248, 0.14)',
          borderRadius: 3,
          border: `1px solid ${
            calcMode === 'intrabar_1m'
              ? 'rgba(245, 158, 11, 0.35)'
              : calcMode === 'real_volume'
                ? 'rgba(16, 185, 129, 0.35)'
                : 'rgba(56, 189, 248, 0.35)'
          }`,
          cursor: 'pointer',
        }}
      >
        {calcMode === 'intrabar_1m' ? '1m Intrabar' : calcMode === 'real_volume' ? 'Real Volume' : 'Auto Vol'}
      </button>

      <div className="dqt-separator" />

      {/* Settings */}
      <button
        type="button"
        className="dqt-btn"
        data-testid="delta-profile-quick-settings-btn"
        title="Settings"
        aria-label="Settings"
        onClick={onOpenSettings}
      >
        <Settings size={14} />
      </button>

      {/* Delete */}
      <button
        type="button"
        className="dqt-btn danger"
        data-testid="delta-profile-quick-delete-btn"
        title="Delete"
        aria-label="Delete"
        onClick={onDelete}
      >
        <SolidTrashIcon size={14} />
      </button>

      <div className="dqt-separator" />

      {/* Close floating toolbar */}
      <button
        type="button"
        className="dqt-btn"
        data-testid="delta-profile-quick-close-btn"
        title="Close floating toolbar"
        aria-label="Close"
        onClick={onClose}
      >
        <X size={13} />
      </button>
    </div>
  );
};
