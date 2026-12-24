/**
 * Strict TypeScript types for Sandboxed Python Strategy Backtesting and Gemini AI Copilot.
 */

export interface EquityCurvePoint {
  timestamp_ms: number;
  equity: number;
}

export interface TradeMarker {
  timestamp_ms: number;
  side: 'BUY' | 'SELL';
  price: number;
  reason: string;
}

export interface BacktestTradeRecord {
  entry_ts_ms: number;
  exit_ts_ms: number;
  side: 'BUY' | 'SELL';
  lot_size: number;
  entry_price: number;
  exit_price: number;
  pnl: number;
  reason: string;
}

export interface BacktestMetrics {
  initial_capital: number;
  final_equity: number;
  net_pnl: number;
  win_rate_pct: number;
  profit_factor: number | null;
  max_drawdown_pct: number;
  sharpe_ratio: number;
  total_trades: number;
  execution_time_ms: number;
}

export interface BacktestRunRequest {
  instrument_id: string;
  timeframe: string;
  code: string;
  limit?: number;
  start_time?: string;
  end_time?: string;
  initial_capital?: number;
  fee_bps?: number;
  slippage_bps?: number;
  contract_size?: number;
  timeout_sec?: number;
  memory_limit_mb?: number;
}

export interface BacktestRunResult {
  instrument_id: string;
  timeframe: string;
  candles_count: number;
  metrics: BacktestMetrics;
  equity_curve: EquityCurvePoint[];
  trade_markers: TradeMarker[];
  trades: BacktestTradeRecord[];
}

export interface AiAnalyzeRequest {
  instrument_id: string;
  timeframe: string;
  prompt: string;
  candle_limit?: number;
  account_id?: string;
  session_id?: string;
  backtest_summary?: Record<string, unknown> | null;
}

export type AiSseEvent =
  | {
      type: 'context';
      provider: string;
      instrument_id: string;
      timeframe: string;
      candles_count: number;
      stats: Record<string, unknown>;
    }
  | { type: 'chunk'; text: string }
  | { type: 'done'; finish_reason: string }
  | { type: 'error'; code: string; message: string };
