/**
 * Strict TypeScript contracts for Workspace Persistence, Chart Drawings,
 * Price Alerts, Instrument Asset-Class Metadata, and Dynamic Right-Panel Routing.
 */

export type ChartType = 'candles' | 'hollow_candles' | 'line' | 'area' | 'heikin_ashi';
export type AlertCondition = 'CROSS_ABOVE' | 'CROSS_BELOW';
export type AlertStatus = 'ACTIVE' | 'TRIGGERED' | 'CANCELLED';
export type AssetClass = 'FOREX' | 'CRYPTO' | 'EQUITY';
export type RightPanelMode = 'FOREX_LIQUIDITY' | 'EXCHANGE_DEPTH';

export interface WorkspaceTab {
  tab_id: string;
  instrument_id: string;
  timeframe: string;
  chart_type: ChartType;
  is_active: boolean;
}

export interface OneClickTradingConfig {
  enabled: boolean;
  require_confirmation: boolean;
  default_lot_size: number;
}

export interface WorkspaceLayout {
  workspace_id: string;
  version: number;
  tabs: WorkspaceTab[];
  active_timezone: string;
  one_click_trading: OneClickTradingConfig;
  watchlist: string[];
  updated_at_ms: number;
}

export interface DrawingAnchor {
  timestamp_ms: number;
  price: number;
}

export interface DrawingStyle {
  color: string;
  line_width: number;
  line_style: 'solid' | 'dashed' | 'dotted';
  fill_color?: string | null;
  fill_opacity?: number;
}

export interface ChartDrawing {
  drawing_id: string;
  instrument_id?: string;
  timeframe?: string;
  tool_type: string;
  anchors: DrawingAnchor[];
  style: DrawingStyle;
  locked: boolean;
  visible: boolean;
  version: number;
  updated_at_ms: number;
}

export interface DrawingsPutRequest {
  version: number;
  drawings: ChartDrawing[];
}

export interface PriceAlertRecord {
  alert_id: string;
  canonical_instrument_id: string;
  condition: AlertCondition;
  target_price: number;
  status: AlertStatus;
  note: string;
  last_price: number | null;
  triggered_price: number | null;
  created_at_ms: number;
  triggered_at_ms: number | null;
  updated_at_ms: number;
}

export interface PriceAlertCreateRequest {
  instrument_id: string;
  condition: AlertCondition;
  target_price: number;
  note?: string;
  initial_price?: number;
}

export interface InstrumentMetadata {
  canonical_instrument_id: string;
  asset_class: AssetClass;
  exchange: string;
  symbol: string;
  display_name: string;
  base_currency: string;
  quote_currency: string;
  contract_size: number;
  tick_size: number;
  pip_size: number;
  price_precision: number;
  right_panel_mode: RightPanelMode;
  supports_l2_order_book: boolean;
  supports_time_and_sales: boolean;
  supports_spread_heatmap: boolean;
  supports_tick_velocity: boolean;
}

export type RightPanelTabKind =
  | 'FOREX_SPREAD_HEATMAP'
  | 'FOREX_TICK_VELOCITY'
  | 'L2_ORDER_BOOK'
  | 'TIME_AND_SALES'
  | 'PRICE_ALERTS';

export interface RightPanelTabSpec {
  id: string;
  label: string;
  kind: RightPanelTabKind;
}

export interface ForexLiquidityViewConfig {
  mode: 'FOREX_LIQUIDITY';
  pipSize: number;
  contractSize: number;
  quoteCurrency: string;
  showSpreadHeatmap: true;
  showTickVelocity: true;
  showOrderBook: false;
  showTimeAndSales: false;
}

export interface ExchangeDepthViewConfig {
  mode: 'EXCHANGE_DEPTH';
  tickSize: number;
  contractSize: number;
  quoteCurrency: string;
  showOrderBook: true;
  showTimeAndSales: true;
  showSpreadHeatmap: false;
  showTickVelocity: false;
}

export interface RightPanelViewModel {
  instrumentId: string;
  assetClass: AssetClass;
  mode: RightPanelMode;
  displayName: string;
  primaryTitle: string;
  tabs: RightPanelTabSpec[];
  defaultActiveTabId: string;
  config: ForexLiquidityViewConfig | ExchangeDepthViewConfig;
  metadata: InstrumentMetadata;
}
