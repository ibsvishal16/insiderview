import React, { useEffect, useRef, useState } from 'react';
import { GripVertical, Settings, X } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import { useAppStore } from '../../store/useAppStore';

export interface VolumeProfileQuickToolbarProps {
  target: 'vrvp' | 'svp' | 'pvp' | 'avp';
  onOpenSettings: () => void;
  onDelete: () => void;
  onClose: () => void;
}

const TITLE_MAP: Record<'vrvp' | 'svp' | 'pvp' | 'avp', string> = {
  vrvp: 'Visible Range Volume Profile',
  svp: 'Session Volume Profile',
  pvp: 'Periodic Volume Profile',
  avp: 'Anchored Volume Profile',
};

export const VolumeProfileQuickToolbar: React.FC<VolumeProfileQuickToolbarProps> = ({
  target,
  onOpenSettings,
  onDelete,
  onClose,
}) => {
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
      data-testid="volume-profile-quick-toolbar"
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
        data-testid="volume-profile-quick-title"
        style={{ cursor: isDragging ? 'grabbing' : 'grab', userSelect: 'none' }}
        onMouseDown={startDrag}
      >
        {TITLE_MAP[target]}
      </span>

      <div className="dqt-divider" />

      {/* Settings */}
      <button
        type="button"
        className="dqt-btn"
        data-testid="volume-profile-quick-settings-btn"
        title="Settings"
        aria-label="Settings"
        onClick={onOpenSettings}
      >
        <Settings size={14} />
      </button>

      {/* Delete / Remove from chart */}
      <button
        type="button"
        className="dqt-btn danger"
        data-testid="volume-profile-quick-delete-btn"
        title="Remove from chart"
        aria-label="Remove from chart"
        onClick={onDelete}
      >
        <SolidTrashIcon size={14} />
      </button>

      {/* Close toolbar / Deselect */}
      <button
        type="button"
        className="dqt-btn"
        data-testid="volume-profile-quick-close-btn"
        title="Close"
        aria-label="Close"
        onClick={onClose}
      >
        <X size={14} />
      </button>
    </div>
  );
};
