import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { ALL_DRAWING_TOOLS_META_MAP } from '../layout/DrawingToolIcons';
import { useAppStore } from '../../store/useAppStore';

export const FavoriteDrawingFloatingBar: React.FC = () => {
  const favoriteDrawingTools = useAppStore((s) => s.favoriteDrawingTools);
  const showFavoriteBar = useAppStore((s) => s.showFavoriteBar);
  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const activeDrawingTool = useAppStore((s) => s.activeDrawingTool);
  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);
  const setShowFavoriteBar = useAppStore((s) => s.setShowFavoriteBar);

  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const parent = barRef.current?.parentElement;
      const maxX = parent ? Math.max(8, parent.clientWidth - (barRef.current?.offsetWidth ?? 160) - 8) : 1200;
      const maxY = parent ? Math.max(8, parent.clientHeight - (barRef.current?.offsetHeight ?? 40) - 8) : 800;
      setPos({
        x: Math.max(8, Math.min(maxX, dragRef.current.origX + (e.clientX - dragRef.current.startX))),
        y: Math.max(8, Math.min(maxY, dragRef.current.origY + (e.clientY - dragRef.current.startY))),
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

  const favoriteItems = favoriteDrawingTools
    .map((id) => ALL_DRAWING_TOOLS_META_MAP.get(id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  if (
    !showFavoriteBar ||
    favoriteItems.length === 0 ||
    multiChartLayout === '4x' ||
    multiChartLayout === '2v' ||
    multiChartLayout === '3l' ||
    multiChartLayout === '3c'
  ) {
    return null;
  }

  return (
    <div
      ref={barRef}
      className="chart-favorites-floating-bar"
      data-testid="chart-favorites-floating-bar"
      aria-label="Favorite Drawing Tools"
      style={
        pos
          ? { left: `${pos.x}px`, top: `${pos.y}px`, right: 'auto', bottom: 'auto', transform: 'none' }
          : undefined
      }
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {/* TradingView exact 8-dot (2×4) delicate drag grip handle */}
      <button
        type="button"
        className="dqt-drag-grip"
        data-testid="chart-favorites-drag-grip"
        title="Drag favorites bar"
        aria-label="Drag favorites bar"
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
          setIsDragging(true);
        }}
      >
        <svg width="10" height="18" viewBox="0 0 10 18" fill="currentColor" aria-hidden="true">
          <circle cx="3" cy="3" r="0.95" />
          <circle cx="7" cy="3" r="0.95" />
          <circle cx="3" cy="7" r="0.95" />
          <circle cx="7" cy="7" r="0.95" />
          <circle cx="3" cy="11" r="0.95" />
          <circle cx="7" cy="11" r="0.95" />
          <circle cx="3" cy="15" r="0.95" />
          <circle cx="7" cy="15" r="0.95" />
        </svg>
      </button>

      {favoriteItems.map(({ id, label, Icon }) => {
        const isActive = activeDrawingTool === id;
        return (
          <button
            key={`chart-fav-${id}`}
            type="button"
            className={`fav-float-btn ${isActive ? 'active' : ''}`}
            data-testid={`drawing-fav-quick-${id}`}
            title={label}
            aria-label={label}
            onClick={() => setActiveDrawingTool(id)}
          >
            <Icon size={16} strokeWidth={1.35} />
          </button>
        );
      })}

      <div className="dqt-divider" />

      <button
        type="button"
        className="fav-float-btn close"
        data-testid="chart-favorites-close-btn"
        title="Hide Favorites Toolbar"
        aria-label="Hide Favorites Toolbar"
        onClick={() => setShowFavoriteBar(false)}
      >
        <X size={11} strokeWidth={1.5} />
      </button>
    </div>
  );
};
