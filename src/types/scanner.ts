/**
 * Declarative Scanner Frontend TypeScript Definitions (ISTS-6.2)
 * Strictly mirrors backend Pydantic models in `backend/app/scanner/models.py`.
 */

export type ScannerProvider = 'BINANCE' | 'COINDCX' | 'EXNESS';
export type ScannerProductType = 'SPOT' | 'FUTURES' | 'FOREX';

export type ConditionType =
  | 'BIG_TRADE'
  | 'LIQUIDITY_WALL'
  | 'PRICE_RANGE'
  | 'PRICE_ABOVE'
  | 'PRICE_BELOW'
  | 'SPREAD_THRESHOLD'
  | 'QUOTE_CHANGE';

export type ConditionOperator =
  | 'GREATER_THAN'
  | 'GREATER_THAN_OR_EQUAL'
  | 'LESS_THAN'
  | 'LESS_THAN_OR_EQUAL'
  | 'BETWEEN'
  | 'OUTSIDE'
  | 'PERCENT_CHANGE_GREATER';

export type ConditionStatus = 'RUNNABLE' | 'PENDING_ENGINE' | 'NOT_SUPPORTED';

export type ScannerState =
  | 'STOPPED'
  | 'VALIDATING'
  | 'STARTING'
  | 'RUNNING'
  | 'WAITING_FOR_DATA'
  | 'PENDING_LIMITS'
  | 'UNSUPPORTED'
  | 'ERROR'
  | 'STOPPING';

export interface ConditionRule {
  type: ConditionType;
  operator: ConditionOperator;
  parameters: Record<string, string | number | boolean>;
}

export interface EvaluationConfig {
  cooldown_ms: number;
  notify_on_trigger: boolean;
  max_alerts_per_minute: number;
}

export interface ScannerConfig {
  schema_version: number;
  scanner_id: string;
  name: string;
  description?: string;
  provider: ScannerProvider;
  product_type: ScannerProductType;
  instruments: string[];
  conditions: ConditionRule[];
  evaluation_config?: EvaluationConfig;
  enabled?: boolean;
  auto_start?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ScannerRuntimeStatus {
  scanner_id: string;
  name: string;
  state: ScannerState;
  provider: ScannerProvider;
  product_type: ScannerProductType;
  instruments: string[];
  active_leases: string[];
  state_reason?: string | null;
  last_error?: string | null;
  started_at?: string | null;
  stopped_at?: string | null;
  evaluation_count: number;
  trigger_count: number;
}

export interface ScannerValidationResult {
  valid: boolean;
  status: ConditionStatus;
  message?: string | null;
}

// ============================================================================
// Phase 6 Unified Alert Event Definitions (ISTS-6.4)
// ============================================================================

export type AlertSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export type AlertSourceType =
  | 'PRICE_ALERT'
  | 'SCANNER_CONDITION'
  | 'BIG_TRADE'
  | 'LIQUIDITY_WALL'
  | 'QUOTE_ALERT'
  | 'DATA_QUALITY';

export type AlertCategory = 'PRICE' | 'VOLUME' | 'ORDERBOOK' | 'QUALITY';

export type AlertLifecycleState =
  | 'CREATED'
  | 'QUEUED'
  | 'DELIVERED'
  | 'ACKNOWLEDGED'
  | 'DISMISSED'
  | 'EXPIRED'
  | 'FAILED';

export interface ChartNavigationContext {
  symbol: string;
  instrument_id: string;
  timestamp_ms: number;
  target_price?: number | null;
  timeframe?: string;
}

export interface UnifiedAlertEvent {
  id: string;
  sourceEventId: string;
  sourceType: AlertSourceType;
  scannerId?: string | null;
  instrumentId: string;
  provider: ScannerProvider;
  productType: ScannerProductType;
  symbol: string;
  timestampMs: number;
  ingestedAtMs: number;
  category: AlertCategory;
  lifecycleState: AlertLifecycleState;
  severity: AlertSeverity;
  title: string;
  message: string;
  triggerPrice?: number | null;
  thresholdValue?: number | null;
  executedQuantity?: number | null;
  quoteNotional?: number | null;
  aggressorSide?: 'BUY' | 'SELL' | 'UNKNOWN' | null;
  wallSide?: 'BID' | 'ASK' | null;
  wallPrice?: number | null;
  wallAction?: 'APPEARED' | 'INCREASED' | 'REDUCED' | 'REMOVED' | 'STALE' | 'INVALIDATED' | null;
  depthRatio?: number | null;
  dataQualityState: string;
  provenance: string;
  chartContext: ChartNavigationContext;
  fingerprint: string;
  suppressionCount: number;
  deliveredAtMs?: number | null;
  acknowledgedAtMs?: number | null;
  dismissedAtMs?: number | null;
}

