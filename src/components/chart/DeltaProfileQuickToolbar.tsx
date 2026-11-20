import React, { useEffect, useRef, useState } from 'react';
import { GripVertical, Settings, Trash2, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';

export interface DeltaProfileQuickToolbarProps {
  target: 'adp' | 'frdp';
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
    const nextMode = calcMode === 'real_volume' ? 'intrabar_1m' : 'real_volume';
    if (target === 'adp') {
      updateADPSettings({ calculationMode: nextMode });
    } else {
      updateFRDPSettings({ calculationMode: nextMode });
    }
  };

  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      setPos({
        x: Math.max(8, dragRef.current.origX + dx),
        y: Math.max(8, dragRef.current.origY + dy),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  return (
    <div
      ref={barRef}
      className="drawing-quick-toolbar"
      data-testid="delta-profile-quick-toolbar"
      style={pos ? { left: `${pos.x}px`, top: `${pos.y}px`, transform: 'none' } : undefined}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="dqt-drag-grip"
        title="Drag toolbar"
        aria-label="Drag toolbar"
        onMouseDown={(e) => {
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
        }}
      >
        <GripVertical size={13} />
      </button>

      <span
        className="dqt-tool-badge"
        data-testid="delta-profile-quick-title"
        style={{ cursor: 'grab', userSelect: 'none', color: '#22C55E' }}
        onMouseDown={(e) => {
          e.preventDefault();
          const r = barRef.current?.getBoundingClientRect();
          const pr = barRef.current?.parentElement?.getBoundingClientRect();
          if (!r || !pr) return;
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: pos ? pos.x : r.left - pr.left,
            origY: pos ? pos.y : r.top - pr.top,
          };
        }}
      >
        {TITLE_MAP[target]}
      </span>

      <button
        type="button"
        className="dqt-btn"
        data-testid="delta-profile-quick-mode-toggle"
        title={`Volume Source: ${calcMode === 'intrabar_1m' ? '1m Intrabar (Click to switch to Real Volume)' : 'Real Volume (Click to switch to 1m Intrabar)'}`}
        onClick={toggleMode}
        style={{
          fontSize: 10.5,
          fontWeight: 600,
          padding: '2px 8px',
          color: calcMode === 'intrabar_1m' ? '#F59E0B' : '#10B981',
          backgroundColor: calcMode === 'intrabar_1m' ? 'rgba(245, 158, 11, 0.14)' : 'rgba(16, 185, 129, 0.14)',
          borderRadius: 3,
          border: `1px solid ${calcMode === 'intrabar_1m' ? 'rgba(245, 158, 11, 0.35)' : 'rgba(16, 185, 129, 0.35)'}`,
          cursor: 'pointer',
        }}
      >
        {calcMode === 'intrabar_1m' ? '1m Intrabar' : 'Real Volume'}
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
        <Trash2 size={14} />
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
