import React from 'react';
import type { DrawingToolId } from '../../chart-engine';

export interface ToolIconProps {
  size?: number;
  strokeWidth?: number;
  className?: string;
}

export interface DrawingToolItemMeta {
  id: DrawingToolId;
  label: string;
  Icon: React.ComponentType<ToolIconProps>;
}

const baseSvgProps = (size = 24, strokeWidth = 1.25, className?: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
});

/* 1. Crosshair (TradingView exact open 4-line precision crosshair) */
export const CrosshairToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="12" y1="3" x2="12" y2="9.5" />
    <line x1="12" y1="14.5" x2="12" y2="21" />
    <line x1="3" y1="12" x2="9.5" y2="12" />
    <line x1="14.5" y1="12" x2="21" y2="12" />
  </svg>
);

export const CursorToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M5.5 3.5L18.5 11.5L12.5 13L10 19.5L5.5 3.5Z" />
  </svg>
);

/* 2. Trend Line */
export const TrendLineToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="6.5" y1="17.5" x2="17.5" y2="6.5" />
    <circle cx="5" cy="19" r="2" />
    <circle cx="19" cy="5" r="2" />
  </svg>
);

/* 3. Horizontal Line */
export const HLineToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="2.5" y1="12" x2="9.8" y2="12" />
    <circle cx="12" cy="12" r="2.2" />
    <line x1="14.2" y1="12" x2="21.5" y2="12" />
  </svg>
);

/* 4. Horizontal Ray */
export const HRayToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="5.5" cy="12" r="2.2" />
    <line x1="8" y1="12" x2="21.5" y2="12" />
  </svg>
);

/* 5. Vertical Line */
export const VLineToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="12" y1="2.5" x2="12" y2="9.8" />
    <circle cx="12" cy="12" r="2.2" />
    <line x1="12" y1="14.2" x2="12" y2="21.5" />
  </svg>
);

/* 6. Ray */
export const RayToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="5.5" cy="18.5" r="2" />
    <line x1="7" y1="17" x2="20" y2="4" />
  </svg>
);

/* 7. Gann & Fibonacci (3-4 parallel lines with alternating dots) */
export const FibBarsToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="3" y1="6" x2="18.5" y2="6" />
    <circle cx="19.5" cy="6" r="1.8" />
    <line x1="3" y1="10" x2="21" y2="10" />
    <line x1="5.5" y1="14" x2="21" y2="14" />
    <circle cx="4.5" cy="14" r="1.8" />
    <line x1="3" y1="18" x2="21" y2="18" />
  </svg>
);

/* 8. Geometric Shapes (3 vertical lines with circle knobs) */
export const GeometricShapesToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="6" y1="4" x2="6" y2="20" />
    <circle cx="6" cy="15" r="1.8" />
    <line x1="12" y1="4" x2="12" y2="20" />
    <circle cx="12" cy="9" r="1.8" />
    <line x1="18" y1="4" x2="18" y2="20" />
    <circle cx="18" cy="14" r="1.8" />
  </svg>
);

/* 9. Rectangle (Box with 4 corner hollow circles) */
export const RectangleToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <rect x="5.5" y="5.5" width="13" height="13" />
    <circle cx="5.5" cy="5.5" r="1.8" fill="var(--bg-panel, currentColor)" />
    <circle cx="18.5" cy="5.5" r="1.8" fill="var(--bg-panel, currentColor)" />
    <circle cx="18.5" cy="18.5" r="1.8" fill="var(--bg-panel, currentColor)" />
    <circle cx="5.5" cy="18.5" r="1.8" fill="var(--bg-panel, currentColor)" />
  </svg>
);

/* 10. Fixed Range Volume Profile / Volume Profile Icon */
export const FRVPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    {/* Left vertical line with bottom circle */}
    <line x1="10.5" y1="4.5" x2="10.5" y2="18" />
    <circle cx="10.5" cy="18.5" r="1.8" />
    {/* 3 horizontal volume bars on left */}
    <line x1="6.5" y1="7" x2="10.5" y2="7" />
    <line x1="4" y1="10.5" x2="10.5" y2="10.5" />
    <line x1="7" y1="14" x2="10.5" y2="14" />
    {/* Right vertical line with top circle */}
    <line x1="17.5" y1="6.5" x2="17.5" y2="19.5" />
    <circle cx="17.5" cy="5.5" r="1.8" />
  </svg>
);

/* Anchored Volume Profile Icon */
export const AVPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    {/* Anchor pin / circle at anchor point */}
    <circle cx="6" cy="17.5" r="1.8" />
    <line x1="6" y1="4.5" x2="6" y2="15.7" />
    {/* Horizontal volume profile bars originating from anchor */}
    <line x1="6" y1="7" x2="14" y2="7" />
    <line x1="6" y1="10" x2="19.5" y2="10" />
    <line x1="6" y1="13" x2="15.5" y2="13" />
    <line x1="6" y1="16" x2="11" y2="16" />
  </svg>
);

/* Anchored VWAP (±StdDev Bands) Icon */
export const AVWAPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="5" cy="17.5" r="1.8" />
    <line x1="5" y1="4.5" x2="5" y2="15.7" opacity="0.65" />
    <path d="M5 14 Q11 10 20 8" />
    <path d="M5 14 Q12 6.5 20 4.5" strokeDasharray="2 2" opacity="0.7" />
    <path d="M5 14 Q12 13.5 20 12" strokeDasharray="2 2" opacity="0.7" />
  </svg>
);

/* Anchored Delta Profile Icon (Center-based bidirectional Net Delta with Anchor Pin) */
export const ADPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="5" cy="17.5" r="1.8" />
    <line x1="5" y1="4" x2="5" y2="15.7" />
    {/* Center zero axis */}
    <line x1="14" y1="4" x2="14" y2="20" strokeDasharray="1.5 1.5" opacity="0.6" />
    {/* Negative delta bars (left from axis) */}
    <line x1="9" y1="7" x2="14" y2="7" stroke="#EF4444" strokeWidth={strokeWidth} />
    <line x1="11" y1="14" x2="14" y2="14" stroke="#EF4444" strokeWidth={strokeWidth} />
    {/* Positive delta bars (right from axis) */}
    <line x1="14" y1="10" x2="20" y2="10" stroke="#22C55E" strokeWidth={strokeWidth} />
    <line x1="14" y1="17" x2="18" y2="17" stroke="#22C55E" strokeWidth={strokeWidth} />
  </svg>
);

/* Fixed Range Delta Profile Icon (Boundaries with Center-based Bidirectional Delta) */
export const FRDPToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    {/* Left boundary with bottom pin */}
    <line x1="4" y1="4" x2="4" y2="17.5" stroke="#22C55E" opacity="0.7" />
    <circle cx="4" cy="18" r="1.5" fill="#22C55E" />
    {/* Right boundary with top pin */}
    <line x1="20" y1="6.5" x2="20" y2="20" stroke="#22C55E" opacity="0.7" />
    <circle cx="20" cy="5" r="1.5" fill="#22C55E" />
    {/* Center zero axis */}
    <line x1="12" y1="4" x2="12" y2="20" strokeDasharray="1.5 1.5" opacity="0.5" />
    {/* Delta bars */}
    <line x1="7" y1="8" x2="12" y2="8" stroke="#EF4444" strokeWidth={strokeWidth} />
    <line x1="12" y1="12" x2="18" y2="12" stroke="#22C55E" strokeWidth={strokeWidth} />
    <line x1="9" y1="16" x2="12" y2="16" stroke="#EF4444" strokeWidth={strokeWidth} />
  </svg>
);

/* 11. Short Position (2 lines with left circles and letter S) */
export const ShortPositionToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="8" y1="6" x2="21" y2="6" />
    <circle cx="6" cy="6" r="1.8" />
    <line x1="8" y1="18" x2="21" y2="18" />
    <circle cx="6" cy="18" r="1.8" />
    <text
      x="14"
      y="14.5"
      fontSize="9"
      fontWeight={400}
      fontFamily="var(--font-ui)"
      textAnchor="middle"
      fill="currentColor"
      stroke="none"
    >
      S
    </text>
  </svg>
);

/* 12. Long Position (2 lines with left circles and letter L) */
export const LongPositionToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="8" y1="6" x2="21" y2="6" />
    <circle cx="6" cy="6" r="1.8" />
    <line x1="8" y1="18" x2="21" y2="18" />
    <circle cx="6" cy="18" r="1.8" />
    <text
      x="14"
      y="14.5"
      fontSize="9"
      fontWeight={400}
      fontFamily="var(--font-ui)"
      textAnchor="middle"
      fill="currentColor"
      stroke="none"
    >
      L
    </text>
  </svg>
);

/* 13. Brush (Teardrop artistic paintbrush) */
export const BrushToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M19 4 C20.5 3 21.5 4 20.5 5.5 L12.5 13.5 C11 15 9.5 15.5 8 16.5 C6.5 17.5 5 18.5 4.5 18 C4 17.5 5 16 6 14.5 C7 13 7.5 11.5 9 10 Z" />
    <path d="M14 8 L16.5 10.5" />
  </svg>
);

/* 14. Path (Polyline with 3 node circles and arrowhead) */
export const PathToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="4.5" cy="18" r="1.8" />
    <circle cx="10" cy="10" r="1.8" />
    <circle cx="14.5" cy="15" r="1.8" />
    <line x1="5.8" y1="16.5" x2="8.7" y2="11.5" />
    <line x1="11.2" y1="11.2" x2="13.3" y2="13.8" />
    <line x1="15.8" y1="13.8" x2="19.5" y2="6.5" />
    <polyline points="16,6 20,6 20,10" />
  </svg>
);

/* 15. Text Annotation (Serif capital T) */
export const TextToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M5.5 7 L5.5 5 L18.5 5 L18.5 7" />
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="9" y1="19" x2="15" y2="19" />
  </svg>
);

/* 16. Price Range / Measure */
export const PriceRangeToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="5" y1="4.5" x2="19" y2="4.5" />
    <line x1="5" y1="19.5" x2="19" y2="19.5" />
    <line x1="12" y1="17.5" x2="12" y2="7.5" />
    <polyline points="8.5,10.5 12,7 15.5,10.5" />
  </svg>
);

/* 17. Date Range */
export const DateRangeToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="4.5" y1="5" x2="4.5" y2="19" />
    <line x1="19.5" y1="5" x2="19.5" y2="19" />
    <line x1="6.5" y1="12" x2="16.8" y2="12" />
    <polyline points="13.5,8.5 17,12 13.5,15.5" />
  </svg>
);

/* 18. Emoji / Smiley Face */
export const SmileyToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="9" cy="10" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="15" cy="10" r="1.2" fill="currentColor" stroke="none" />
    <path d="M8.5 14.5 C10 17 14 17 15.5 14.5" />
  </svg>
);

/* 19. Measure Ruler */
export const MeasureRulerToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M4.5 17.5 L17.5 4.5 L20 7 L7 20 Z" />
    <line x1="9" y1="13" x2="11.5" y2="10.5" />
    <line x1="12" y1="16" x2="14.5" y2="13.5" />
    <line x1="15" y1="19" x2="17.5" y2="16.5" />
  </svg>
);

/* 20. Zoom In */
export const ZoomInToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <circle cx="11" cy="11" r="7" />
    <line x1="16" y1="16" x2="21" y2="21" />
    <line x1="11" y1="8" x2="11" y2="14" />
    <line x1="8" y1="11" x2="14" y2="11" />
  </svg>
);

/* 21. Magnet */
export const MagnetToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M6 4.5 L6 13 C6 16.3 8.7 19 12 19 C15.3 19 18 16.3 18 13 L18 4.5" />
    <line x1="6" y1="8.5" x2="10" y2="8.5" />
    <line x1="14" y1="8.5" x2="18" y2="8.5" />
    <path d="M10 4.5 L10 13 C10 14.1 10.9 15 12 15 C13.1 15 14 14.1 14 13 L14 4.5" />
  </svg>
);

/* 22. Stay in Drawing Mode (Pencil with Lock) */
export const DrawLockToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M15 3.5 L19.5 8 L8.5 19 L4 19.5 L4.5 15 Z" />
    <rect x="14.5" y="14.5" width="6.5" height="5" rx="0.8" />
    <path d="M16 14.5 V12.5 C16 11.7 16.7 11 17.5 11 C18.3 11 19 11.7 19 12.5 V14.5" />
  </svg>
);

/* 23. Lock All Drawings (Padlock) */
export const LockDrawingsToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <rect x="5.5" y="10" width="13" height="10" rx="1.5" />
    <path d="M8.5 10 V6 C8.5 4 10 2.5 12 2.5 C14 2.5 15.5 4 15.5 6 V10" />
  </svg>
);

export const UnlockDrawingsToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <rect x="5.5" y="10" width="13" height="10" rx="1.5" />
    <path d="M8.5 10 V6 C8.5 4 10 2.5 12 2.5 C14 2.5 15.5 4 15.5 6" />
  </svg>
);

/* 24. Hide All Drawings (Eye with Brush) */
export const HideDrawingsToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M2.5 11.5 C5.5 6.5 18.5 6.5 21.5 11.5 C18.5 16.5 5.5 16.5 2.5 11.5 Z" />
    <circle cx="12" cy="11.5" r="3" />
    <path d="M15 17 L18.5 20.5" />
    <path d="M16.5 19 L19 19.5" />
  </svg>
);

/* 25. Trash Can */
export const TrashToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <path d="M4 6 H20" />
    <path d="M9 3.5 H15" />
    <path d="M6 6 L7 20 H17 L18 6" />
  </svg>
);

/* 26. Fixed Range V·D·T Profile (Volume · Delta · Time synchronized columns inside range brackets) */
export const FRVDTToolIcon: React.FC<ToolIconProps> = ({ size = 24, strokeWidth = 1.25, className }) => (
  <svg {...baseSvgProps(size, strokeWidth, className)}>
    <line x1="3.5" y1="4.5" x2="3.5" y2="19.5" strokeDasharray="2 1.5" />
    <line x1="20.5" y1="4.5" x2="20.5" y2="19.5" strokeDasharray="2 1.5" />
    {/* Volume column (left) */}
    <rect x="6" y="7" width="3.2" height="2" rx="0.4" fill="currentColor" stroke="none" />
    <rect x="6" y="10.5" width="4.4" height="2.4" rx="0.4" fill="currentColor" stroke="none" />
    <rect x="6" y="14.5" width="2.6" height="2" rx="0.4" fill="currentColor" stroke="none" />
    {/* Delta column (middle) */}
    <rect x="11.5" y="7" width="2.2" height="2" rx="0.4" fill="#34D399" stroke="none" />
    <rect x="11.5" y="10.5" width="3" height="2.4" rx="0.4" fill="#34D399" stroke="none" />
    <rect x="11.5" y="14.5" width="2" height="2" rx="0.4" fill="#FB7185" stroke="none" />
    {/* Time column (right) */}
    <rect x="15.7" y="7" width="2.2" height="2" rx="0.4" fill="#A78BFA" stroke="none" />
    <rect x="15.7" y="10.5" width="2.8" height="2.4" rx="0.4" fill="#A78BFA" stroke="none" />
    <rect x="15.7" y="14.5" width="2" height="2" rx="0.4" fill="#A78BFA" stroke="none" />
  </svg>
);

/* TOOL COLLECTIONS */
export const PRIMARY_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'crosshair', label: 'Crosshair', Icon: CrosshairToolIcon },
  { id: 'cursor', label: 'Cursor (Hide Crosshair)', Icon: CursorToolIcon },
];

export const LINE_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'trendline', label: 'Trend Line', Icon: TrendLineToolIcon },
  { id: 'ray', label: 'Ray', Icon: RayToolIcon },
  { id: 'hray', label: 'Horizontal Ray', Icon: HRayToolIcon },
  { id: 'hline', label: 'Horizontal Line', Icon: HLineToolIcon },
  { id: 'vline', label: 'Vertical Line', Icon: VLineToolIcon },
];

export const POSITION_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'longPosition', label: 'Long Position', Icon: LongPositionToolIcon },
  { id: 'shortPosition', label: 'Short Position', Icon: ShortPositionToolIcon },
  { id: 'measure', label: 'Price Range', Icon: PriceRangeToolIcon },
  { id: 'dateRange', label: 'Date Range', Icon: DateRangeToolIcon },
  { id: 'path', label: 'Path', Icon: PathToolIcon },
  { id: 'frvp', label: 'Fixed Range Volume Profile', Icon: FRVPToolIcon },
  { id: 'frvdt', label: 'Fixed Range V·D·T Profile', Icon: FRVDTToolIcon },
  { id: 'avp', label: 'Anchored Volume Profile', Icon: AVPToolIcon },
  { id: 'avwap', label: 'Anchored VWAP (±σ Bands)', Icon: AVWAPToolIcon },
  { id: 'adp', label: 'Anchored Delta Profile', Icon: ADPToolIcon },
  { id: 'frdp', label: 'Fixed Range Delta Profile', Icon: FRDPToolIcon },
];

export const BRUSH_TEXT_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'brush', label: 'Brush', Icon: BrushToolIcon },
  { id: 'text', label: 'Text Annotation', Icon: TextToolIcon },
];

export const ANNOTATION_DRAWING_TOOLS: readonly DrawingToolItemMeta[] = [
  { id: 'fibRetracement', label: 'Fibonacci Retracement', Icon: FibBarsToolIcon },
  { id: 'rectangle', label: 'Rectangle', Icon: RectangleToolIcon },
];

export const ALL_DRAWING_TOOLS_META_MAP = new Map<string, DrawingToolItemMeta>(
  [
    ...PRIMARY_DRAWING_TOOLS,
    ...LINE_DRAWING_TOOLS,
    ...BRUSH_TEXT_DRAWING_TOOLS,
    ...ANNOTATION_DRAWING_TOOLS,
    ...POSITION_DRAWING_TOOLS,
  ].map((t) => [t.id, t]),
);
