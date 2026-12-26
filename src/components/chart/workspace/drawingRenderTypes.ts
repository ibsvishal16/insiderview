import React from 'react';
import {
  CandlestickChartController,
  getDefaultDrawingStyleForTool,
  type ChartDrawingObject,
  type ChartPoint,
  type DrawingToolId,
} from '../../../chart-engine';
import type {
  CanonicalCandle,
  FootprintAvailability,
  FootprintCandle,
  Timeframe,
  AppThemeId,
  ChartSettings,
  DeltaProfileSettings,
  ExchangeFilter,
  Instrument,
  PriceAlertItem,
  VolumeProfileSettings,
} from '../../../types/market';
import type { VolumeProfileResult } from '../../../chart-engine/volume-profile';
import type { DeltaProfileResult } from '../../../chart-engine/delta-profile';
import type { AppState } from '../../../store/types';

export interface PlotBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DragAnchorState {
  drawingId: string;
  pointIndex: number;
  syncPositionWidth?: boolean;
  moved?: boolean;
}

export interface DragMoveState {
  drawingId: string;
  startClientX: number;
  startClientY: number;
  startPt: ChartPoint;
  originalPoints: ChartPoint[];
  moved: boolean;
}

export interface DragBoxResizeState {
  drawingId: string;
  adjustMinT: boolean;
  adjustMaxT: boolean;
  adjustMinP: boolean;
  adjustMaxP: boolean;
  minTIdx: number;
  maxTIdx: number;
  minPIdx: number;
  maxPIdx: number;
  isBrushScale?: boolean;
  origMinT: number;
  origMaxT: number;
  origMinP: number;
  origMaxP: number;
  origPoints: ChartPoint[];
  moved?: boolean;
}

export interface ChartContextMenuState {
  x: number;
  y: number;
  hitDrawingId: string | null;
  confirmAction: null | 'delete-drawings' | 'remove-indicators';
  resetAnchor: { timeSec: number; x: number } | null;
  priceAtCursor?: number | null;
}

export interface FootprintMetaState {
  loading: boolean;
  error: string | null;
  availability: FootprintAvailability | null;
  latestCandle: FootprintCandle | null;
  candleCount: number;
  hasGap: boolean;
}

export interface OptionsLevelsData {
  status:
    | 'LIVE'
    | 'DELAYED'
    | 'STALE'
    | 'UNKNOWN_FRESHNESS'
    | 'PARTIAL'
    | 'UNAVAILABLE'
    | 'INVALID'
    | 'MODELLED';
  statusReason: string | null;
  isStale: boolean;
  provider: string;
  oiStatus?: string;
  oiDelayHours?: number | null;
  gexStatus?: string;
  callWallStrike: number | null;
  callWallOi: number;
  putWallStrike: number | null;
  putWallOi: number;
  maxPainStrike: number | null;
  gammaFlipStrike: number | null;
  callGammaWallStrike: number | null;
  putGammaWallStrike: number | null;
  netGexUsd: number;
  underlying: string;
  updatedAt: number;
}

export interface RenderedOiLevels {
  status: OptionsLevelsData['status'];
  statusReason: string | null;
  callWall: { strike: number; oi: number; y: number | null; visible: boolean };
  putWall: { strike: number; oi: number; y: number | null; visible: boolean };
  maxPain: { strike: number; y: number | null; visible: boolean };
  underlying: string;
}

export interface RenderedGexLevels {
  status: OptionsLevelsData['status'];
  statusReason: string | null;
  gammaFlip: { strike: number; y: number | null; visible: boolean };
  callGammaWall: { strike: number; y: number | null; visible: boolean };
  putGammaWall: { strike: number; y: number | null; visible: boolean };
  netGexUsd: number;
  underlying: string;
}

export type DrawingRenderInput = Pick<ChartDrawingObject, 'id' | 'tool' | 'points' | 'color' | 'text'> &
  Partial<ChartDrawingObject>;

export interface DrawingRenderContext {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  wrapperRef: React.MutableRefObject<HTMLDivElement | null>;
  plotBounds: PlotBounds;
  svgTick: number;
  selectedDrawingId: string | null;
  hoveredDrawingId: string | null;
  isDrawingInteractive: boolean;
  dragAnchor: DragAnchorState | null;
  dragBoxResize: DragBoxResizeState | null;
  drawingsLocked: boolean;
  activeTimeframe: Timeframe;
  appTheme: AppThemeId;
  activeInstrument: Instrument | undefined;
  selectedSymbol: string;
  selectedInstrumentId: string;
  selectedExchange: ExchangeFilter;
  candles: CanonicalCandle[];
  effectivePrecision: number;
  pipSize: number;
  alerts: PriceAlertItem[];
  magnetEnabled: boolean;
  frvpSettings: VolumeProfileSettings;
  avpSettings: VolumeProfileSettings;
  adpSettings: DeltaProfileSettings;
  frdpSettings: DeltaProfileSettings;
  avpProfileCacheRef: React.MutableRefObject<Map<string, { key: string; result: VolumeProfileResult; pHigh: number; pLow: number }>>;
  frvpProfileCacheRef: React.MutableRefObject<Map<string, { key: string; result: VolumeProfileResult; pHigh: number; pLow: number }>>;
  adpProfileCacheRef: React.MutableRefObject<Map<string, { key: string; result: DeltaProfileResult; pHigh: number; pLow: number }>>;
  frdpProfileCacheRef: React.MutableRefObject<Map<string, { key: string; result: DeltaProfileResult; pHigh: number; pLow: number }>>;
  intrabar1mCacheRef: React.MutableRefObject<Map<string, CanonicalCandle[]>>;
  footprintCandlesSortedRef: React.MutableRefObject<FootprintCandle[]>;
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  resolveCanvasPoint: (
    clientX: number,
    clientY: number,
    clampInside?: boolean,
    preciseTime?: boolean,
    bypassMagnet?: boolean,
    ctrlOrMetaHold?: boolean,
  ) => { pt: ChartPoint; x: number; y: number } | null;
  openChartContextMenu: (e: React.MouseEvent<Element>, hitDrawingId?: string | null) => void;
  openCreateAlertModal: AppState['openCreateAlertModal'];
  openFRVPSettingsModal: AppState['openFRVPSettingsModal'];
  openDeltaProfileSettingsModal: AppState['openDeltaProfileSettingsModal'];
  openVdtProfileSettingsModal: AppState['openVdtProfileSettingsModal'];
  setSelectedDrawingId: AppState['setSelectedDrawingId'];
  setEditingDrawingId: AppState['setEditingDrawingId'];
  setHoveredDrawingId: React.Dispatch<React.SetStateAction<string | null>>;
  setDragAnchor: React.Dispatch<React.SetStateAction<DragAnchorState | null>>;
  setDragMove: React.Dispatch<React.SetStateAction<DragMoveState | null>>;
  setDragBoxResize: React.Dispatch<React.SetStateAction<DragBoxResizeState | null>>;
}

export interface DrawingRenderFrame {
  controller: CandlestickChartController;
  wrapper: HTMLDivElement;
  w: number;
  h: number;
  p0: { x: number; y: number };
  defaults: ReturnType<typeof getDefaultDrawingStyleForTool>;
  strokeWidth: number;
  lineStyle: ChartDrawingObject['lineStyle'];
  opacity: number;
  strokeColor: string;
  dash: string | undefined;
  isSelected: boolean;
  isHovered: boolean;
  isDraggingThis: boolean;
  showHandles: boolean;
  isItemLocked: boolean;
  effectiveStrokeW: number;
  labelText: string;
  labelEnabled: boolean;
  labelFontSize: number;
  labelFamily: string;
  labelColor: string;
  labelWeight: number;
  labelStyle: string;
  labelDeco: string;
  alignV: NonNullable<ChartDrawingObject['textAlignV']>;
  alignH: NonNullable<ChartDrawingObject['textAlignH']>;
  renderOptionalLabel: (ax: number, ay: number) => React.ReactNode;
  selectHandlers: React.SVGProps<SVGGElement>;
  renderHandle: (ptCoord: { x: number; y: number }, pointIdx: number) => React.ReactNode;
  groupCursor: 'pointer' | 'move';
}

export interface DrawingOverlayContext {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  wrapperRef: React.MutableRefObject<HTMLDivElement | null>;
  plotBounds: PlotBounds;
  svgTick: number;
  chartSettings: ChartSettings;
  appTheme: AppThemeId;
  activeInstrument: Instrument | undefined;
  activeTimeframe: Timeframe;
  activeDrawingTool: DrawingToolId;
  visibleDrawings: ChartDrawingObject[];
  draftPoints: ChartPoint[];
  hoverPoint: ChartPoint | null;
  selectedDrawingId: string | null;
  hoveredDrawingId: string | null;
  drawingsLocked: boolean;
  effectivePrecision: number;
  isReplaySelecting: boolean;
  openChartContextMenu: (e: React.MouseEvent<Element>, hitDrawingId?: string | null) => void;
  setSelectedDrawingId: AppState['setSelectedDrawingId'];
  setEditingDrawingId: AppState['setEditingDrawingId'];
  setHoveredDrawingId: React.Dispatch<React.SetStateAction<string | null>>;
}
