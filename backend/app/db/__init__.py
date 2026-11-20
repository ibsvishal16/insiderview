"""SQLite WAL Database Manager, Versioned Schema Migrations, and Repositories."""

from __future__ import annotations

from datetime import datetime, timezone
import asyncio
import json
import math
from pathlib import Path
import re
from typing import Any
import sqlite3

import aiosqlite
from pydantic import BaseModel, Field, field_validator, model_validator

from app.db.instruments_catalog import INITIAL_INSTRUMENTS
from app.diagnostics import log_event

SCHEMA_VERSION = "6"
FOOTPRINT_RETENTION_DAYS = 60
FOOTPRINT_RETENTION_MS = FOOTPRINT_RETENTION_DAYS * 86_400_000
HEATMAP_RETENTION_HOURS = 24
HEATMAP_RETENTION_MS = HEATMAP_RETENTION_HOURS * 3_600_000
HEATMAP_MAX_SNAPSHOTS_PER_INSTRUMENT = 43_200
LARGE_ORDER_RETENTION_HOURS = 24
LARGE_ORDER_MAX_EVENTS_PER_INSTRUMENT = 5_000
VALID_TIMEFRAMES = {"1m", "5m", "15m", "30m", "1h", "4h", "6h", "12h", "1D", "1W", "1M"}
_TIMEFRAME_PATTERN = re.compile(r"^([1-9][0-9]{0,2})([smhDWM])$")
_UNIT_MAX_VALUE = {
    "s": 300,
    "m": 1440,
    "h": 168,
    "D": 365,
    "W": 52,
    "M": 60,
}


def parse_timeframe(tf: str) -> tuple[int, str]:
    """Parse canonical timeframe string ('1s', '15m', '3h', '2D', '1W', '3M') -> (count, unit)."""
    m = _TIMEFRAME_PATTERN.match(tf)
    if not m:
        raise ValueError(f"Unsupported timeframe: {tf}")
    value = int(m.group(1))
    unit = m.group(2)
    if value < 1 or value > _UNIT_MAX_VALUE[unit]:
        raise ValueError(f"Timeframe out of supported range: {tf}")
    return value, unit


def is_valid_timeframe(tf: str) -> bool:
    """Return True if `tf` is a valid standard, seconds, or custom timeframe."""
    try:
        parse_timeframe(tf)
        return True
    except ValueError:
        return False


class CandleInput(BaseModel):
    """Strict OHLCV validator enforcing market data integrity rules.

    `symbol` may be either a plain symbol ('BTCUSDT') or a composite instrument ID
    ('COINDCX:SPOT:BTCUSDT', 'COINDCX:FUTURES:BTCUSDT', 'EXNESS:FOREX:EURUSD').
    """

    symbol: str = Field(..., min_length=2, max_length=64)
    timeframe: str
    open_time_ms: int = Field(..., gt=0)
    open: float
    high: float
    low: float
    close: float
    volume: float
    is_complete: bool = True
    source: str = Field(..., min_length=1, max_length=64)

    @field_validator("timeframe")
    @classmethod
    def validate_timeframe(cls, v: str) -> str:
        if not is_valid_timeframe(v):
            raise ValueError(f"Unsupported timeframe: {v}")
        return v

    @field_validator("open", "high", "low", "close")
    @classmethod
    def validate_positive_finite_price(cls, v: float) -> float:
        if not math.isfinite(v) or v <= 0:
            raise ValueError("OHLC prices must be finite positive numbers")
        return v

    @field_validator("volume")
    @classmethod
    def validate_finite_non_negative_volume(cls, v: float) -> float:
        if not math.isfinite(v) or v < 0:
            raise ValueError("Volume must be a finite non-negative number")
        return v

    @model_validator(mode="after")
    def validate_ohlc_envelope(self) -> "CandleInput":
        if self.high < max(self.open, self.close, self.low):
            raise ValueError(
                f"Invalid OHLC envelope: high ({self.high}) < max(open={self.open}, close={self.close}, low={self.low})"
            )
        if self.low > min(self.open, self.close, self.high):
            raise ValueError(
                f"Invalid OHLC envelope: low ({self.low}) > min(open={self.open}, close={self.close}, high={self.high})"
            )
        return self


class FootprintClusterInput(BaseModel):
    """Validated price-level Bid/Ask/Delta cluster record for `footprint_clusters`."""

    instrument_id: str = Field(..., min_length=5, max_length=64)
    symbol: str = Field(..., min_length=2, max_length=32)
    provider: str = Field(default="COINDCX", min_length=2, max_length=32)
    product_type: str
    timeframe: str
    candle_open_ms: int = Field(..., gt=0)
    price_level: float = Field(..., gt=0)
    tick_size: float = Field(..., gt=0)
    bid_volume: float = Field(default=0.0, ge=0)
    ask_volume: float = Field(default=0.0, ge=0)
    unclassified_volume: float = Field(default=0.0, ge=0)
    delta: float
    total_volume: float = Field(..., ge=0)
    trade_count: int = Field(..., ge=0)
    unclassified_trade_count: int = Field(default=0, ge=0)
    provenance: str = Field(..., min_length=1, max_length=64)
    aggressor_classification: str = "EXCHANGE_MAKER_FLAG"
    is_complete: bool = False
    has_missing_data: bool = False
    updated_at_ms: int = Field(..., gt=0)

    @field_validator("timeframe")
    @classmethod
    def validate_fp_timeframe(cls, v: str) -> str:
        if not is_valid_timeframe(v):
            raise ValueError(f"Unsupported timeframe: {v}")
        return v

    @model_validator(mode="after")
    def validate_cluster_math(self) -> "FootprintClusterInput":
        for name, val in (
            ("price_level", self.price_level),
            ("tick_size", self.tick_size),
            ("bid_volume", self.bid_volume),
            ("ask_volume", self.ask_volume),
            ("unclassified_volume", self.unclassified_volume),
            ("delta", self.delta),
            ("total_volume", self.total_volume),
        ):
            if not math.isfinite(val):
                raise ValueError(f"{name} must be finite")
        expected_delta = self.ask_volume - self.bid_volume
        if abs(self.delta - expected_delta) > 1e-6 * max(1.0, self.total_volume):
            raise ValueError("Footprint cluster delta must equal ask_volume - bid_volume")
        expected_total = self.bid_volume + self.ask_volume + self.unclassified_volume
        if abs(self.total_volume - expected_total) > 1e-6 * max(1.0, expected_total):
            raise ValueError("Footprint cluster total_volume must equal bid + ask + unclassified volume")
        return self


class FootprintCandleStatusInput(BaseModel):
    """Candle-level provenance & completeness summary for `footprint_candle_status`."""

    instrument_id: str = Field(..., min_length=5, max_length=64)
    symbol: str = Field(..., min_length=2, max_length=32)
    provider: str = Field(default="COINDCX", min_length=2, max_length=32)
    product_type: str
    timeframe: str
    candle_open_ms: int = Field(..., gt=0)
    tick_size: float = Field(..., gt=0)
    capture_start_ms: int | None = None
    last_trade_ms: int | None = None
    total_bid_volume: float = Field(default=0.0, ge=0)
    total_ask_volume: float = Field(default=0.0, ge=0)
    total_unclassified_volume: float = Field(default=0.0, ge=0)
    candle_delta: float = 0.0
    total_volume: float = Field(default=0.0, ge=0)
    trade_count: int = Field(default=0, ge=0)
    unclassified_trade_count: int = Field(default=0, ge=0)
    provenance: str = Field(..., min_length=1, max_length=64)
    aggressor_classification: str = "EXCHANGE_MAKER_FLAG"
    completeness_status: str = "PARTIAL_LIVE_SESSION"
    is_complete: bool = False
    has_missing_data: bool = False
    updated_at_ms: int = Field(..., gt=0)


class HeatmapSnapshotInput(BaseModel):
    """Validated bounded Level-2 time-slice snapshot for `orderbook_heatmap_snapshots`."""

    instrument_id: str = Field(..., min_length=5, max_length=64)
    symbol: str = Field(..., min_length=2, max_length=32)
    provider: str = Field(default="COINDCX", min_length=2, max_length=32)
    product_type: str
    timestamp_ms: int = Field(..., gt=0)
    tick_size: float = Field(..., gt=0)
    best_bid: float | None = None
    best_ask: float | None = None
    midpoint: float | None = None
    sequence_vs: int | None = None
    bids: list[list[float]] = Field(default_factory=list)
    asks: list[list[float]] = Field(default_factory=list)
    provenance: str = Field(..., min_length=1, max_length=64)
    completeness_status: str = "COMPLETE"
    has_missing_data: bool = False
    gap_start_ms: int | None = None
    gap_end_ms: int | None = None


class LargeOrderEventInput(BaseModel):
    """Validated large executed trade or pending book event for `large_order_events`."""

    event_id: str = Field(..., min_length=4, max_length=192)
    instrument_id: str = Field(..., min_length=5, max_length=64)
    symbol: str = Field(..., min_length=2, max_length=32)
    provider: str = Field(default="COINDCX", min_length=2, max_length=32)
    product_type: str
    event_kind: str  # "FILLED" | "PENDING"
    side: str  # "BUY" | "SELL"
    pending_action: str | None = None
    price: float = Field(..., gt=0)
    quantity: float = Field(..., ge=0)
    previous_quantity: float | None = None
    timestamp_ms: int = Field(..., gt=0)
    threshold_mode: str
    threshold_value: float = Field(..., ge=0)
    baseline_value: float | None = None
    relative_ratio: float | None = None
    event_source: str
    provenance: str


def _default_composite_id(inst: dict[str, Any]) -> tuple[str, str, str]:
    """Compute (composite_id, product_type, provider_pair) for initial seed instruments."""
    sym = str(inst["symbol"]).upper()
    cat = str(inst.get("asset_category", "")).upper()
    if cat == "FOREX":
        return f"EXNESS:FOREX:{sym}", "FOREX", sym
    if cat == "STOCK":
        return f"EXNESS:STOCK:{sym}", "STOCK", sym
    if cat == "INDEX":
        return f"EXNESS:INDEX:{sym}", "INDEX", sym
    base = str(inst.get("base_currency", "")).upper()
    quote = str(inst.get("quote_currency", "")).upper()
    return f"COINDCX:SPOT:{sym}", "SPOT", f"B-{base}_{quote}"


class DatabaseManager:
    """Async SQLite manager enforcing WAL mode, foreign keys, and atomic transactions."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._conn: aiosqlite.Connection | None = None
        self.__db_lock: asyncio.Lock | None = None

    @property
    def _db_lock(self) -> asyncio.Lock:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            if self.__db_lock is None:
                self.__db_lock = asyncio.Lock()
            return self.__db_lock
        if self.__db_lock is None:
            self.__db_lock = asyncio.Lock()
        elif getattr(self.__db_lock, "_loop", None) is not None and self.__db_lock._loop is not loop:
            self.__db_lock = asyncio.Lock()
        return self.__db_lock

    @property
    def connection(self) -> aiosqlite.Connection:
        if self._conn is None:
            raise RuntimeError("DatabaseManager is not connected")
        return self._conn

    async def initialize(self) -> None:
        """Open connection, set WAL & FK pragmas, run versioned migrations, and seed base catalog."""
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = await aiosqlite.connect(str(self.db_path))
        self._conn.row_factory = aiosqlite.Row

        await self._conn.execute("PRAGMA journal_mode=WAL;")
        await self._conn.execute("PRAGMA synchronous=NORMAL;")
        await self._conn.execute("PRAGMA foreign_keys=ON;")
        await self._conn.execute("PRAGMA temp_store=MEMORY;")
        await self._conn.execute("PRAGMA busy_timeout=5000;")
        await self._conn.execute("PRAGMA journal_size_limit=67108864;")
        await self._conn.execute("PRAGMA mmap_size=268435456;")
        await self._conn.execute("PRAGMA cache_size=-64000;")

        legacy_instruments, legacy_candles, legacy_gaps = await self._migrate_v1_to_v2_if_needed()
        prev_schema_version = await self._peek_existing_schema_version()

        schema_file = Path(__file__).parent / "schema.sql"
        if schema_file.exists():
            schema_sql = schema_file.read_text(encoding="utf-8")
        else:
            try:
                from app.db.schema_fallback import SCHEMA_SQL
                schema_sql = SCHEMA_SQL
            except Exception:
                # If neither file nor fallback module is found, raise clear error
                schema_sql = schema_file.read_text(encoding="utf-8")
        await self._conn.executescript(schema_sql)
        await self._conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_candles_retention ON candles (open_time_ms ASC);"
        )
        await self._migrate_candles_timeframe_check_if_needed()
        await self._migrate_instruments_category_check_if_needed()
        if prev_schema_version is not None and prev_schema_version != SCHEMA_VERSION:
            log_event(
                "database_migration_complete",
                f"SQLite schema upgraded from v{prev_schema_version} to v{SCHEMA_VERSION} (non-destructive)",
                details={"from_version": prev_schema_version, "to_version": SCHEMA_VERSION},
            )

        now_iso = datetime.now(timezone.utc).isoformat()
        await self._conn.execute(
            """
            INSERT INTO application_metadata (key, value, updated_at)
            VALUES ('schema_version', ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
            """,
            (SCHEMA_VERSION, now_iso),
        )
        await self._conn.execute(
            """
            INSERT INTO application_metadata (key, value, updated_at)
            VALUES ('initialized_at', ?, ?)
            ON CONFLICT(key) DO NOTHING;
            """,
            (now_iso, now_iso),
        )

        if legacy_instruments:
            await self._restore_legacy_instruments(legacy_instruments, now_iso)
        await self._seed_instruments(now_iso)
        # Auto-correct precision for meme/sub-cent futures instruments where price_precision defaulted to 2
        await self._conn.execute(
            """
            UPDATE instruments
            SET price_precision = CASE
                WHEN symbol LIKE '1000000%' THEN 7
                WHEN symbol LIKE '1000%' THEN 6
                WHEN symbol LIKE '%PEPE%' OR symbol LIKE '%SHIB%' OR symbol LIKE '%BONK%'
                     OR symbol LIKE '%FLOKI%' OR symbol LIKE '%LUNC%' OR symbol LIKE '%CAT%'
                     OR symbol LIKE '%SATS%' OR symbol LIKE '%RATS%' OR symbol LIKE '%MOG%'
                     OR symbol LIKE '%XEC%' OR symbol LIKE '%CHEEMS%' THEN 6
                ELSE price_precision
            END,
            pip_size = CASE
                WHEN symbol LIKE '1000000%' THEN 0.0000001
                WHEN symbol LIKE '1000%' THEN 0.000001
                WHEN symbol LIKE '%PEPE%' OR symbol LIKE '%SHIB%' OR symbol LIKE '%BONK%'
                     OR symbol LIKE '%FLOKI%' OR symbol LIKE '%LUNC%' OR symbol LIKE '%CAT%'
                     OR symbol LIKE '%SATS%' OR symbol LIKE '%RATS%' OR symbol LIKE '%MOG%'
                     OR symbol LIKE '%XEC%' OR symbol LIKE '%CHEEMS%' THEN 0.000001
                ELSE pip_size
            END
            WHERE price_precision <= 2
              AND (
                symbol LIKE '1000%'
                OR symbol LIKE '%PEPE%'
                OR symbol LIKE '%SHIB%'
                OR symbol LIKE '%BONK%'
                OR symbol LIKE '%FLOKI%'
                OR symbol LIKE '%LUNC%'
                OR symbol LIKE '%CAT%'
                OR symbol LIKE '%SATS%'
                OR symbol LIKE '%RATS%'
                OR symbol LIKE '%MOG%'
                OR symbol LIKE '%XEC%'
                OR symbol LIKE '%CHEEMS%'
              );
            """
        )
        # Migrate any legacy 'light' workspace themes to 'dark' for dark terminal aesthetic
        await self._conn.execute(
            """
            UPDATE user_workspace_settings
            SET value_json = replace(value_json, '"theme": "light"', '"theme": "dark"')
            WHERE setting_key = 'workspace_profile' AND value_json LIKE '%"theme": "light"%';
            """
        )
        if legacy_candles:
            await self.insert_candles_batch(legacy_candles)
        if legacy_gaps:
            await self.insert_data_gaps_batch(legacy_gaps)

        await self._conn.commit()
        await self.prune_footprint_retention()

        journal_mode = await self.get_journal_mode()
        fk_enabled = await self.get_foreign_keys_enabled()
        instrument_count = await self.get_instrument_count()

        log_event(
            "database_initialized",
            f"SQLite database initialized in WAL mode with {instrument_count} instruments",
            details={
                "db_path": str(self.db_path),
                "journal_mode": journal_mode,
                "foreign_keys": fk_enabled,
                "schema_version": SCHEMA_VERSION,
                "instrument_count": instrument_count,
            },
        )

    async def _migrate_candles_timeframe_check_if_needed(self) -> None:
        """Relax legacy 11-item timeframe CHECK constraint on existing DBs so custom & seconds intervals persist."""
        async with self.connection.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='candles';"
        ) as cur:
            row = await cur.fetchone()
        if not row or not row["sql"]:
            return
        ddl = str(row["sql"])
        if "'1m', '5m'" not in ddl:
            return

        log_event("database_migration_start", "Upgrading candles table CHECK constraint for custom timeframes")
        await self.connection.execute("PRAGMA foreign_keys=OFF;")
        try:
            await self.connection.executescript(
                """
                DROP TABLE IF EXISTS candles_migrated;
                CREATE TABLE candles_migrated (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    instrument_id TEXT NOT NULL,
                    symbol TEXT NOT NULL,
                    provider TEXT NOT NULL DEFAULT 'COINDCX',
                    product_type TEXT NOT NULL DEFAULT 'SPOT' CHECK (product_type IN ('FOREX', 'SPOT', 'FUTURES')),
                    timeframe TEXT NOT NULL CHECK (length(timeframe) BETWEEN 2 AND 8),
                    open_time_ms INTEGER NOT NULL CHECK (open_time_ms > 0),
                    open REAL NOT NULL CHECK (open > 0),
                    high REAL NOT NULL CHECK (high > 0 AND high >= open AND high >= close AND high >= low),
                    low REAL NOT NULL CHECK (low > 0 AND low <= open AND low <= close AND low <= high),
                    close REAL NOT NULL CHECK (close > 0),
                    volume REAL NOT NULL CHECK (volume >= 0),
                    is_complete INTEGER NOT NULL DEFAULT 1 CHECK (is_complete IN (0, 1)),
                    source TEXT NOT NULL,
                    ingested_at TEXT NOT NULL,
                    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT,
                    UNIQUE (instrument_id, timeframe, open_time_ms)
                );
                INSERT INTO candles_migrated (
                    id, instrument_id, symbol, provider, product_type, timeframe,
                    open_time_ms, open, high, low, close, volume, is_complete, source, ingested_at
                )
                SELECT
                    id, instrument_id, symbol, provider, product_type, timeframe,
                    open_time_ms, open, high, low, close, volume, is_complete, source, ingested_at
                FROM candles;
                DROP TABLE candles;
                ALTER TABLE candles_migrated RENAME TO candles;
                CREATE INDEX IF NOT EXISTS idx_candles_inst_tf_time
                    ON candles (instrument_id, timeframe, open_time_ms DESC);
                """
            )
            await self.connection.commit()
        finally:
            await self.connection.execute("PRAGMA foreign_keys=ON;")

    async def _migrate_instruments_category_check_if_needed(self) -> None:
        """Upgrade instruments and candles table CHECK constraints to include STOCK and INDEX."""
        async with self.connection.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='instruments';"
        ) as cur:
            row = await cur.fetchone()
        if not row or not row["sql"]:
            return
        ddl = str(row["sql"])
        if "'STOCK'" in ddl and "'INDEX'" in ddl:
            return

        log_event("database_migration_start", "Upgrading instruments table CHECK constraint for STOCK and INDEX categories")
        await self.connection.execute("PRAGMA foreign_keys=OFF;")
        try:
            await self.connection.executescript(
                """
                DROP TABLE IF EXISTS instruments_migrated;
                CREATE TABLE instruments_migrated (
                    id TEXT PRIMARY KEY NOT NULL,
                    symbol TEXT NOT NULL,
                    display_name TEXT NOT NULL,
                    asset_category TEXT NOT NULL CHECK (asset_category IN ('FOREX', 'CRYPTO', 'STOCK', 'INDEX')),
                    base_currency TEXT NOT NULL,
                    quote_currency TEXT NOT NULL,
                    data_provider TEXT NOT NULL,
                    product_type TEXT NOT NULL DEFAULT 'SPOT' CHECK (product_type IN ('FOREX', 'SPOT', 'FUTURES', 'STOCK', 'INDEX')),
                    provider_symbol TEXT NOT NULL DEFAULT '',
                    provider_pair TEXT NOT NULL DEFAULT '',
                    margin_currency TEXT,
                    pip_size REAL NOT NULL CHECK (pip_size > 0),
                    price_precision INTEGER NOT NULL CHECK (price_precision >= 0),
                    quantity_precision INTEGER NOT NULL DEFAULT 4 CHECK (quantity_precision >= 0),
                    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
                    feed_status TEXT NOT NULL DEFAULT 'OFFLINE_CATALOG',
                    last_discovered_at TEXT,
                    provider_metadata_json TEXT,
                    created_at TEXT NOT NULL,
                    UNIQUE (data_provider, product_type, symbol)
                );
                INSERT INTO instruments_migrated
                SELECT * FROM instruments;
                DROP TABLE instruments;
                ALTER TABLE instruments_migrated RENAME TO instruments;
                CREATE INDEX IF NOT EXISTS idx_instruments_category_product
                    ON instruments (asset_category, data_provider, product_type, symbol);
                """
            )
            # Also check candles table product_type check constraint
            async with self.connection.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='candles';"
            ) as c_cur:
                c_row = await c_cur.fetchone()
            if c_row and c_row["sql"] and "'STOCK'" not in str(c_row["sql"]):
                await self.connection.executescript(
                    """
                    DROP TABLE IF EXISTS candles_migrated_cat;
                    CREATE TABLE candles_migrated_cat (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        instrument_id TEXT NOT NULL,
                        symbol TEXT NOT NULL,
                        provider TEXT NOT NULL DEFAULT 'COINDCX',
                        product_type TEXT NOT NULL DEFAULT 'SPOT' CHECK (product_type IN ('FOREX', 'SPOT', 'FUTURES', 'STOCK', 'INDEX')),
                        timeframe TEXT NOT NULL CHECK (length(timeframe) BETWEEN 2 AND 8),
                        open_time_ms INTEGER NOT NULL CHECK (open_time_ms > 0),
                        open REAL NOT NULL CHECK (open > 0),
                        high REAL NOT NULL CHECK (high > 0 AND high >= open AND high >= close AND high >= low),
                        low REAL NOT NULL CHECK (low > 0 AND low <= open AND low <= close AND low <= high),
                        close REAL NOT NULL CHECK (close > 0),
                        volume REAL NOT NULL CHECK (volume >= 0),
                        is_complete INTEGER NOT NULL DEFAULT 1 CHECK (is_complete IN (0, 1)),
                        source TEXT NOT NULL,
                        ingested_at TEXT NOT NULL,
                        FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT,
                        UNIQUE (instrument_id, timeframe, open_time_ms)
                    );
                    INSERT INTO candles_migrated_cat
                    SELECT * FROM candles;
                    DROP TABLE candles;
                    ALTER TABLE candles_migrated_cat RENAME TO candles;
                    CREATE INDEX IF NOT EXISTS idx_candles_inst_tf_time
                        ON candles (instrument_id, timeframe, open_time_ms DESC);
                    """
                )
            await self.connection.commit()
        finally:
            await self.connection.execute("PRAGMA foreign_keys=ON;")

    async def _migrate_v1_to_v2_if_needed(
        self,
    ) -> tuple[list[dict[str, Any]], list[CandleInput], list[dict[str, Any]]]:
        """Safely migrate an existing Schema v1 SQLite database to Schema v2, preserving instruments, candles, and gaps."""
        async with self.connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='instruments';"
        ) as cur:
            row = await cur.fetchone()
            if not row:
                return [], [], []

        async with self.connection.execute("PRAGMA table_info(instruments);") as cur:
            cols = {str(r["name"]) for r in await cur.fetchall()}

        if "product_type" in cols and "provider_pair" in cols:
            return [], [], []

        log_event("database_migration_start", "Migrating SQLite schema from v1 to v2")
        preserved_instruments: list[dict[str, Any]] = []
        preserved_candles: list[CandleInput] = []
        preserved_gaps: list[dict[str, Any]] = []

        try:
            async with self.connection.execute(
                """
                SELECT symbol, display_name, asset_category, base_currency, quote_currency,
                       data_provider, pip_size, price_precision, is_active, feed_status, created_at
                FROM instruments;
                """
            ) as i_cur:
                i_rows = await i_cur.fetchall()
                for r in i_rows:
                    preserved_instruments.append(
                        {
                            "symbol": str(r["symbol"]).upper(),
                            "display_name": str(r["display_name"]),
                            "asset_category": str(r["asset_category"]).upper(),
                            "base_currency": str(r["base_currency"]).upper(),
                            "quote_currency": str(r["quote_currency"]).upper(),
                            "data_provider": str(r["data_provider"]).upper(),
                            "pip_size": float(r["pip_size"]),
                            "price_precision": int(r["price_precision"]),
                            "is_active": bool(r["is_active"]),
                            "feed_status": str(r["feed_status"]),
                            "created_at": str(r["created_at"]),
                        }
                    )
        except Exception:
            pass

        try:
            async with self.connection.execute(
                "SELECT symbol, timeframe, open_time_ms, open, high, low, close, volume, is_complete, source FROM candles;"
            ) as c_cur:
                c_rows = await c_cur.fetchall()
                for r in c_rows:
                    try:
                        preserved_candles.append(
                            CandleInput(
                                symbol=str(r["symbol"]),
                                timeframe=str(r["timeframe"]),
                                open_time_ms=int(r["open_time_ms"]),
                                open=float(r["open"]),
                                high=float(r["high"]),
                                low=float(r["low"]),
                                close=float(r["close"]),
                                volume=float(r["volume"]),
                                is_complete=bool(r["is_complete"]),
                                source=str(r["source"]),
                            )
                        )
                    except Exception:
                        pass
        except Exception:
            pass

        try:
            async with self.connection.execute(
                "SELECT symbol, timeframe, gap_start_ms, gap_end_ms, notes FROM data_gaps;"
            ) as g_cur:
                g_rows = await g_cur.fetchall()
                for r in g_rows:
                    preserved_gaps.append(
                        {
                            "symbol": str(r["symbol"]),
                            "timeframe": str(r["timeframe"]),
                            "gap_start_ms": int(r["gap_start_ms"]),
                            "gap_end_ms": int(r["gap_end_ms"]),
                            "notes": str(r["notes"] or ""),
                        }
                    )
        except Exception:
            pass

        await self.connection.execute("PRAGMA foreign_keys=OFF;")
        try:
            await self.connection.executescript(
                """
                DROP TABLE IF EXISTS data_gaps;
                DROP TABLE IF EXISTS candles;
                DROP TABLE IF EXISTS instruments;
                """
            )
            await self.connection.commit()
        finally:
            await self.connection.execute("PRAGMA foreign_keys=ON;")
        log_event(
            "database_migration_complete",
            f"SQLite schema migrated to v2 (preserved {len(preserved_instruments)} instruments, {len(preserved_candles)} candles, {len(preserved_gaps)} gaps)",
        )
        return preserved_instruments, preserved_candles, preserved_gaps

    async def _restore_legacy_instruments(
        self, legacy_instruments: list[dict[str, Any]], now_iso: str
    ) -> None:
        """Restore migrated v1 instruments with v2 composite IDs."""
        for inst in legacy_instruments:
            comp_id, prod_type, prov_pair = _default_composite_id(inst)
            await self.connection.execute(
                """
                INSERT INTO instruments (
                    id, symbol, display_name, asset_category,
                    base_currency, quote_currency, data_provider,
                    product_type, provider_symbol, provider_pair,
                    margin_currency, pip_size, price_precision, quantity_precision,
                    is_active, feed_status, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    display_name = excluded.display_name,
                    pip_size = excluded.pip_size,
                    price_precision = excluded.price_precision,
                    is_active = excluded.is_active,
                    feed_status = excluded.feed_status,
                    created_at = excluded.created_at;
                """,
                (
                    comp_id,
                    inst["symbol"],
                    inst["display_name"],
                    inst["asset_category"],
                    inst["base_currency"],
                    inst["quote_currency"],
                    inst["data_provider"],
                    prod_type,
                    inst["symbol"],
                    prov_pair,
                    None,
                    inst["pip_size"],
                    inst["price_precision"],
                    4,
                    1 if inst["is_active"] else 0,
                    inst.get("feed_status", "OFFLINE_CATALOG"),
                    inst.get("created_at", now_iso),
                ),
            )

    async def _seed_instruments(self, now_iso: str) -> None:
        """Seed the 20 Exness Forex instruments and initial 15 Crypto fallback catalog if empty."""
        current_count = await self.get_instrument_count()
        for inst in INITIAL_INSTRUMENTS:
            # Always ensure the 20 Forex instruments exist; only seed the 15 static crypto
            # instruments when no dynamic COINDCX instruments have been discovered yet.
            if inst["asset_category"] == "CRYPTO" and current_count > 35:
                continue

            comp_id, prod_type, prov_pair = _default_composite_id(inst)
            await self.connection.execute(
                """
                INSERT INTO instruments (
                    id, symbol, display_name, asset_category,
                    base_currency, quote_currency, data_provider,
                    product_type, provider_symbol, provider_pair,
                    margin_currency, pip_size, price_precision, quantity_precision,
                    is_active, feed_status, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO NOTHING;
                """,
                (
                    comp_id,
                    inst["symbol"],
                    inst["display_name"],
                    inst["asset_category"],
                    inst["base_currency"],
                    inst["quote_currency"],
                    inst["data_provider"],
                    prod_type,
                    inst["symbol"],
                    prov_pair,
                    None,
                    inst["pip_size"],
                    inst["price_precision"],
                    4,
                    1 if inst["is_active"] else 0,
                    "OFFLINE_CATALOG",
                    now_iso,
                ),
            )

    async def sync_coindcx_instruments(
        self,
        discovered_instruments: list[dict[str, Any]],
    ) -> dict[str, int]:
        """Atomically replace static CoinDCX catalog with dynamically discovered Spot & Futures instruments.

        - Preserves all 20 EXNESS_API Forex instruments.
        - Never deletes instruments that fail to refresh on network errors (caller only calls
          this method when discovery succeeds with non-empty validated lists).
        - Uses ON CONFLICT(id) DO UPDATE so repeated refreshes never duplicate rows or break
          foreign key references from stored candles.
        """
        if not discovered_instruments:
            raise ValueError("Refusing to sync empty CoinDCX instrument list")

        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            discovered_ids = {str(item["id"]) for item in discovered_instruments}

            # Remove any CoinDCX instruments that are not part of the active discovered set
            if discovered_ids:
                placeholders = ",".join("?" for _ in discovered_ids)
                await self.connection.execute(
                    f"""
                    DELETE FROM instruments
                    WHERE data_provider = 'COINDCX'
                      AND id NOT IN ({placeholders});
                    """,
                    tuple(discovered_ids),
                )

            rows = [
                (
                    item["id"],
                    item["symbol"],
                    item["display_name"],
                    item["asset_category"],
                    item["base_currency"],
                    item["quote_currency"],
                    item["data_provider"],
                    item["product_type"],
                    item["provider_symbol"],
                    item["provider_pair"],
                    item.get("margin_currency"),
                    item["pip_size"],
                    item["price_precision"],
                    item.get("quantity_precision", 4),
                    1 if item.get("is_active", True) else 0,
                    item.get("feed_status", "DISCOVERED_HTTP"),
                    item.get("last_discovered_at", now_iso),
                    item.get("provider_metadata_json", "{}"),
                    now_iso,
                )
                for item in discovered_instruments
            ]

            await self.connection.executemany(
                """
                INSERT INTO instruments (
                    id, symbol, display_name, asset_category,
                    base_currency, quote_currency, data_provider,
                    product_type, provider_symbol, provider_pair,
                    margin_currency, pip_size, price_precision, quantity_precision,
                    is_active, feed_status, last_discovered_at, provider_metadata_json,
                    created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    symbol = excluded.symbol,
                    display_name = excluded.display_name,
                    asset_category = excluded.asset_category,
                    base_currency = excluded.base_currency,
                    quote_currency = excluded.quote_currency,
                    data_provider = excluded.data_provider,
                    product_type = excluded.product_type,
                    provider_symbol = excluded.provider_symbol,
                    provider_pair = excluded.provider_pair,
                    margin_currency = excluded.margin_currency,
                    pip_size = excluded.pip_size,
                    price_precision = excluded.price_precision,
                    quantity_precision = excluded.quantity_precision,
                    is_active = excluded.is_active,
                    feed_status = excluded.feed_status,
                    last_discovered_at = excluded.last_discovered_at,
                    provider_metadata_json = excluded.provider_metadata_json;
                """,
                rows,
            )

            # Mark any previously discovered CoinDCX instruments absent from this refresh as inactive
            placeholders = ",".join("?" for _ in discovered_ids)
            await self.connection.execute(
                f"""
                UPDATE instruments
                SET is_active = 0, feed_status = 'INACTIVE_ON_EXCHANGE'
                WHERE data_provider = 'COINDCX'
                  AND id NOT IN ({placeholders});
                """,
                tuple(discovered_ids),
            )

            await self.connection.commit()

        spot_count = sum(1 for x in discovered_instruments if x["product_type"] == "SPOT")
        futures_count = sum(1 for x in discovered_instruments if x["product_type"] == "FUTURES")
        return {
            "spotCount": spot_count,
            "futuresCount": futures_count,
            "totalSynced": len(discovered_instruments),
        }

    async def sync_exness_catalog(self) -> dict[str, int]:
        """Atomically sync Exness Forex, Stock, and Index instruments into SQLite catalog."""
        from app.market_data.exness.catalog import ALL_EXNESS_INSTRUMENTS

        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            rows = [
                (
                    f"EXNESS:{inst['asset_category']}:{inst['symbol']}",
                    inst["symbol"],
                    inst["display_name"],
                    inst["asset_category"],
                    inst["base_currency"],
                    inst["quote_currency"],
                    inst["data_provider"],
                    inst["asset_category"],
                    inst["symbol"],
                    inst["symbol"],
                    None,
                    inst["pip_size"],
                    inst["price_precision"],
                    0,
                    1 if inst.get("is_active", True) else 0,
                    "OFFLINE_CATALOG",
                    now_iso,
                    "{}",
                    now_iso,
                )
                for inst in ALL_EXNESS_INSTRUMENTS
            ]

            await self.connection.execute(
                """
                DELETE FROM instruments
                WHERE data_provider = 'EXNESS_API'
                  AND asset_category IN ('STOCK', 'INDEX');
                """
            )

            await self.connection.executemany(
                """
                INSERT INTO instruments (
                    id, symbol, display_name, asset_category,
                    base_currency, quote_currency, data_provider,
                    product_type, provider_symbol, provider_pair,
                    margin_currency, pip_size, price_precision, quantity_precision,
                    is_active, feed_status, last_discovered_at, provider_metadata_json,
                    created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    symbol = excluded.symbol,
                    display_name = excluded.display_name,
                    asset_category = excluded.asset_category,
                    base_currency = excluded.base_currency,
                    quote_currency = excluded.quote_currency,
                    data_provider = excluded.data_provider,
                    product_type = excluded.product_type,
                    provider_symbol = excluded.provider_symbol,
                    provider_pair = excluded.provider_pair,
                    margin_currency = excluded.margin_currency,
                    pip_size = excluded.pip_size,
                    price_precision = excluded.price_precision,
                    quantity_precision = excluded.quantity_precision,
                    is_active = excluded.is_active,
                    feed_status = excluded.feed_status,
                    last_discovered_at = excluded.last_discovered_at,
                    provider_metadata_json = excluded.provider_metadata_json;
                """,
                rows,
            )
            await self.connection.commit()

        forex_count = sum(1 for x in ALL_EXNESS_INSTRUMENTS if x["asset_category"] == "FOREX")
        stock_count = sum(1 for x in ALL_EXNESS_INSTRUMENTS if x["asset_category"] == "STOCK")
        index_count = sum(1 for x in ALL_EXNESS_INSTRUMENTS if x["asset_category"] == "INDEX")
        return {
            "forexCount": forex_count,
            "stockCount": stock_count,
            "indexCount": index_count,
            "totalSynced": len(ALL_EXNESS_INSTRUMENTS),
        }

    async def sync_binance_catalog(self) -> dict[str, int]:
        """Atomically sync Binance Spot and USD-M Futures instruments into SQLite catalog."""
        from app.market_data.binance.catalog import get_binance_records

        spot_records = get_binance_records("SPOT")
        futures_records = get_binance_records("FUTURES")
        all_records = spot_records + futures_records

        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            rows = [
                (
                    inst["id"],
                    inst["symbol"],
                    inst["display_name"],
                    inst["asset_category"],
                    inst["base_currency"],
                    inst["quote_currency"],
                    inst["data_provider"],
                    inst["product_type"],
                    inst["provider_symbol"],
                    inst["provider_pair"],
                    inst.get("margin_currency"),
                    inst["pip_size"],
                    inst["price_precision"],
                    inst.get("quantity_precision", 4),
                    1 if inst.get("is_active", True) else 0,
                    "OFFLINE_CATALOG",
                    now_iso,
                    "{}",
                    now_iso,
                )
                for inst in all_records
            ]

            await self.connection.executemany(
                """
                INSERT INTO instruments (
                    id, symbol, display_name, asset_category,
                    base_currency, quote_currency, data_provider,
                    product_type, provider_symbol, provider_pair,
                    margin_currency, pip_size, price_precision, quantity_precision,
                    is_active, feed_status, last_discovered_at, provider_metadata_json,
                    created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    symbol = excluded.symbol,
                    display_name = excluded.display_name,
                    asset_category = excluded.asset_category,
                    base_currency = excluded.base_currency,
                    quote_currency = excluded.quote_currency,
                    data_provider = excluded.data_provider,
                    product_type = excluded.product_type,
                    provider_symbol = excluded.provider_symbol,
                    provider_pair = excluded.provider_pair,
                    margin_currency = excluded.margin_currency,
                    pip_size = excluded.pip_size,
                    price_precision = excluded.price_precision,
                    quantity_precision = excluded.quantity_precision,
                    is_active = excluded.is_active,
                    feed_status = excluded.feed_status,
                    last_discovered_at = excluded.last_discovered_at,
                    provider_metadata_json = excluded.provider_metadata_json
                """,
                rows,
            )

            # 1. Clean up duplicate candles if any before migration
            try:
                await self.connection.execute(
                    """
                    DELETE FROM candles
                    WHERE instrument_id LIKE 'BINANCE:SPOT:%USDT'
                      AND (replace(instrument_id, 'USDT', 'USD'), timeframe, open_time_ms) IN (
                          SELECT instrument_id, timeframe, open_time_ms FROM candles WHERE instrument_id LIKE 'BINANCE:SPOT:%USD'
                      )
                    """
                )
            except Exception:
                pass

            # 2. Migrate legacy Binance Spot tables from USDT to USD
            for table in [
                "candles",
                "data_gaps",
                "footprint_clusters",
                "footprint_candle_status",
                "orderbook_heatmap_snapshots",
                "large_order_events",
                "candle_trade_counts",
            ]:
                try:
                    await self.connection.execute(
                        f"""
                        UPDATE OR IGNORE {table}
                        SET instrument_id = replace(instrument_id, 'USDT', 'USD')
                        WHERE instrument_id LIKE 'BINANCE:SPOT:%USDT'
                        """
                    )
                    await self.connection.execute(
                        f"""
                        DELETE FROM {table}
                        WHERE instrument_id LIKE 'BINANCE:SPOT:%USDT'
                        """
                    )
                except Exception:
                    pass

            for table in [
                "candles",
                "data_gaps",
                "footprint_clusters",
                "footprint_candle_status",
                "orderbook_heatmap_snapshots",
                "large_order_events",
            ]:
                try:
                    await self.connection.execute(
                        f"""
                        UPDATE OR IGNORE {table}
                        SET symbol = replace(symbol, 'USDT', 'USD')
                        WHERE instrument_id LIKE 'BINANCE:SPOT:%USD' AND symbol LIKE '%USDT'
                        """
                    )
                except Exception:
                    pass

            # 3. Clean up obsolete legacy Binance Spot USDT instrument rows
            await self.connection.execute(
                """
                DELETE FROM instruments
                WHERE data_provider = 'BINANCE'
                  AND product_type = 'SPOT'
                  AND (quote_currency = 'USDT' OR id LIKE 'BINANCE:SPOT:%USDT' OR symbol LIKE '%USDT')
                """
            )

            # 4. Migrate saved workspace references if any
            try:
                await self.connection.execute(
                    """
                    UPDATE user_workspace_settings
                    SET value_json = replace(value_json, 'BINANCE:SPOT:PAXGUSDT', 'BINANCE:SPOT:PAXGUSD')
                    WHERE value_json LIKE '%BINANCE:SPOT:PAXGUSDT%'
                    """
                )
                await self.connection.execute(
                    """
                    UPDATE user_workspace_settings
                    SET value_json = replace(value_json, '"PAXGUSDT"', '"PAXGUSD"')
                    WHERE value_json LIKE '%"PAXGUSDT"%'
                    """
                )
            except Exception:
                pass

            await self.connection.commit()

        return {
            "spotCount": len(spot_records),
            "futuresCount": len(futures_records),
            "totalSynced": len(all_records),
        }

    async def sync_fyers_catalog(self) -> dict[str, int]:
        """Atomically sync FYERS NSE/BSE Stock and Index instruments into SQLite catalog."""
        from app.market_data.fyers.catalog import CORE_FYERS_INSTRUMENTS

        all_insts = CORE_FYERS_INSTRUMENTS

        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            rows = [
                (
                    inst["id"],
                    inst["symbol"],
                    inst["displayName"],
                    inst["assetCategory"],
                    inst["baseCurrency"],
                    inst["quoteCurrency"],
                    inst["dataProvider"],
                    inst["productType"],
                    inst["providerSymbol"],
                    inst["providerPair"],
                    None,
                    inst["pipSize"],
                    inst["pricePrecision"],
                    0,
                    1,
                    "OFFLINE_CATALOG",
                    now_iso,
                    "{}",
                    now_iso,
                )
                for inst in all_insts
            ]

            await self.connection.executemany(
                """
                INSERT INTO instruments (
                    id, symbol, display_name, asset_category,
                    base_currency, quote_currency, data_provider,
                    product_type, provider_symbol, provider_pair,
                    margin_currency, pip_size, price_precision, quantity_precision,
                    is_active, feed_status, last_discovered_at, provider_metadata_json,
                    created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    symbol = excluded.symbol,
                    display_name = excluded.display_name,
                    asset_category = excluded.asset_category,
                    base_currency = excluded.base_currency,
                    quote_currency = excluded.quote_currency,
                    data_provider = excluded.data_provider,
                    product_type = excluded.product_type,
                    provider_symbol = excluded.provider_symbol,
                    provider_pair = excluded.provider_pair,
                    margin_currency = excluded.margin_currency,
                    pip_size = excluded.pip_size,
                    price_precision = excluded.price_precision,
                    quantity_precision = excluded.quantity_precision,
                    is_active = excluded.is_active,
                    feed_status = excluded.feed_status,
                    last_discovered_at = excluded.last_discovered_at,
                    provider_metadata_json = excluded.provider_metadata_json
                """,
                rows,
            )
            # Remove any legacy DHAN / SAMCO instruments if still lingering
            await self.connection.execute("DELETE FROM instruments WHERE data_provider IN ('DHAN', 'SAMCO');")
            await self.connection.commit()

        stock_count = sum(1 for x in all_insts if x["assetCategory"] == "STOCK")
        index_count = sum(1 for x in all_insts if x["assetCategory"] == "INDEX")
        return {
            "stockCount": stock_count,
            "indexCount": index_count,
            "totalSynced": len(all_insts),
        }

    async def close(self) -> None:
        if self._conn is not None:
            await self._conn.close()
            self._conn = None
            log_event("database_closed", "SQLite database connection closed cleanly")

    async def get_journal_mode(self) -> str:
        async with self.connection.execute("PRAGMA journal_mode;") as cursor:
            row = await cursor.fetchone()
            return str(row[0]).lower() if row else "unknown"

    async def get_foreign_keys_enabled(self) -> bool:
        async with self.connection.execute("PRAGMA foreign_keys;") as cursor:
            row = await cursor.fetchone()
            return bool(row[0]) if row else False

    async def get_schema_version(self) -> str:
        async with self.connection.execute(
            "SELECT value FROM application_metadata WHERE key = 'schema_version';"
        ) as cursor:
            row = await cursor.fetchone()
            return str(row[0]) if row else "unknown"

    async def _peek_existing_schema_version(self) -> str | None:
        """Read existing schema_version before running schema.sql DDL, or None for brand-new DBs."""
        try:
            async with self.connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='application_metadata';"
            ) as cursor:
                tbl = await cursor.fetchone()
                if not tbl:
                    return None
            async with self.connection.execute(
                "SELECT value FROM application_metadata WHERE key = 'schema_version';"
            ) as cursor:
                row = await cursor.fetchone()
                return str(row[0]) if row else None
        except Exception:
            return None

    async def get_tables(self) -> list[str]:
        async with self.connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
        ) as cursor:
            rows = await cursor.fetchall()
            return [str(r[0]) for r in rows]

    async def get_instrument_count(self, *, active_only: bool = True) -> int:
        sql = "SELECT COUNT(*) FROM instruments WHERE is_active = 1;" if active_only else "SELECT COUNT(*) FROM instruments;"
        async with self.connection.execute(sql) as cursor:
            row = await cursor.fetchone()
            return int(row[0]) if row else 0

    async def get_catalog_counts_by_product(self) -> dict[str, int]:
        """Return active instrument counts grouped by product_type (SPOT, FUTURES, FOREX)."""
        counts: dict[str, int] = {"SPOT": 0, "FUTURES": 0, "FOREX": 0}
        async with self.connection.execute(
            "SELECT product_type, COUNT(*) FROM instruments WHERE is_active = 1 GROUP BY product_type;"
        ) as cursor:
            rows = await cursor.fetchall()
            for r in rows:
                counts[str(r[0])] = int(r[1])
        return counts

    async def get_instrument_by_id_or_symbol(self, identifier: str) -> dict[str, Any] | None:
        """Resolve an instrument by composite ID ('COINDCX:SPOT:BTCUSDT') or display symbol ('BTCUSDT')."""
        clean = identifier.strip().upper()
        async with self.connection.execute(
            """
            SELECT
                id, symbol, display_name, asset_category,
                base_currency, quote_currency, data_provider,
                product_type, provider_symbol, provider_pair,
                margin_currency, pip_size, price_precision, quantity_precision,
                is_active, feed_status, last_discovered_at, provider_metadata_json
            FROM instruments
            WHERE UPPER(id) = ? OR UPPER(symbol) = ?
            ORDER BY
                CASE WHEN UPPER(id) = ? THEN 0 ELSE 1 END,
                CASE product_type WHEN 'FOREX' THEN 1 WHEN 'SPOT' THEN 2 ELSE 3 END
            LIMIT 1;
            """,
            (clean, clean, clean),
        ) as cursor:
            r = await cursor.fetchone()
            if not r:
                return None
            return self._row_to_instrument_dict(r)

    def _row_to_instrument_dict(self, r: aiosqlite.Row) -> dict[str, Any]:
        return {
            "id": r["id"],
            "symbol": r["symbol"],
            "displayName": r["display_name"],
            "assetCategory": r["asset_category"],
            "baseCurrency": r["base_currency"],
            "quoteCurrency": r["quote_currency"],
            "dataProvider": r["data_provider"],
            "productType": r["product_type"],
            "providerSymbol": r["provider_symbol"],
            "providerPair": r["provider_pair"],
            "marginCurrency": r["margin_currency"],
            "pipSize": r["pip_size"],
            "pricePrecision": r["price_precision"],
            "quantityPrecision": r["quantity_precision"],
            "isActive": bool(r["is_active"]),
            "feedStatus": r["feed_status"],
            "lastDiscoveredAt": r["last_discovered_at"],
        }

    async def list_instruments(
        self,
        category: str | None = None,
        provider: str | None = None,
        product_type: str | None = None,
        search: str | None = None,
        active_only: bool = True,
    ) -> list[dict[str, Any]]:
        query = """
            SELECT
                id, symbol, display_name, asset_category,
                base_currency, quote_currency, data_provider,
                product_type, provider_symbol, provider_pair,
                margin_currency, pip_size, price_precision, quantity_precision,
                is_active, feed_status, last_discovered_at, provider_metadata_json
            FROM instruments
            WHERE 1=1
        """
        params: list[Any] = []
        if active_only:
            query += " AND is_active = 1"
        if category and category.upper() in ("FOREX", "CRYPTO", "STOCK", "INDEX"):
            query += " AND asset_category = ?"
            params.append(category.upper())
        if provider and provider.upper() in ("COINDCX", "EXNESS_API"):
            query += " AND data_provider = ?"
            params.append(provider.upper())
        if product_type and product_type.upper() in ("SPOT", "FUTURES", "FOREX", "STOCK", "INDEX"):
            query += " AND product_type = ?"
            params.append(product_type.upper())
        if search and search.strip():
            pattern = f"%{search.strip().upper()}%"
            query += " AND (UPPER(symbol) LIKE ? OR UPPER(display_name) LIKE ? OR UPPER(id) LIKE ? OR UPPER(provider_pair) LIKE ?)"
            params.extend([pattern, pattern, pattern, pattern])

        query += " ORDER BY asset_category DESC, product_type ASC, symbol ASC;"
        async with self.connection.execute(query, params) as cursor:
            rows = await cursor.fetchall()
            return [self._row_to_instrument_dict(r) for r in rows]

    async def _resolve_candle_identity(self, raw_identifier: str) -> tuple[str, str, str, str]:
        """Resolve `(instrument_id, display_symbol, provider, product_type)` for a candle."""
        inst = await self.get_instrument_by_id_or_symbol(raw_identifier)
        if inst is not None:
            return (
                str(inst["id"]),
                str(inst["symbol"]),
                str(inst["dataProvider"]),
                str(inst["productType"]),
            )
        # If not found in instruments, pass raw_identifier so SQLite FK constraint rejects it
        return (raw_identifier, raw_identifier, "COINDCX", "SPOT")

    async def insert_candle(self, candle: CandleInput, *, upsert: bool = False) -> None:
        """Insert a validated canonical OHLCV candle."""
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            inst_id, disp_sym, provider, prod_type = await self._resolve_candle_identity(candle.symbol)

            if upsert:
                sql = """
                    INSERT INTO candles (
                        instrument_id, symbol, provider, product_type,
                        timeframe, open_time_ms,
                        open, high, low, close, volume,
                        is_complete, source, ingested_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(instrument_id, timeframe, open_time_ms) DO UPDATE SET
                        open = excluded.open,
                        high = excluded.high,
                        low = excluded.low,
                        close = excluded.close,
                        volume = excluded.volume,
                        is_complete = excluded.is_complete,
                        source = excluded.source,
                        ingested_at = excluded.ingested_at;
                """
            else:
                sql = """
                    INSERT INTO candles (
                        instrument_id, symbol, provider, product_type,
                        timeframe, open_time_ms,
                        open, high, low, close, volume,
                        is_complete, source, ingested_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                """
            await self.connection.execute(
                sql,
                (
                    inst_id,
                    disp_sym,
                    provider,
                    prod_type,
                    candle.timeframe,
                    candle.open_time_ms,
                    candle.open,
                    candle.high,
                    candle.low,
                    candle.close,
                    candle.volume,
                    1 if candle.is_complete else 0,
                    candle.source,
                    now_iso,
                ),
            )
            await self.connection.commit()

    async def insert_candles_batch(self, candles: list[CandleInput]) -> int:
        """Atomically insert or update a batch of validated OHLCV candles in a single WAL transaction."""
        if not candles:
            return 0
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()

            # Cache identity lookups across the batch
            identity_cache: dict[str, tuple[str, str, str, str]] = {}
            rows: list[tuple[Any, ...]] = []

            for c in candles:
                if c.symbol not in identity_cache:
                    identity_cache[c.symbol] = await self._resolve_candle_identity(c.symbol)
                inst_id, disp_sym, provider, prod_type = identity_cache[c.symbol]
                rows.append(
                    (
                        inst_id,
                        disp_sym,
                        provider,
                        prod_type,
                        c.timeframe,
                        c.open_time_ms,
                        c.open,
                        c.high,
                        c.low,
                        c.close,
                        c.volume,
                        1 if c.is_complete else 0,
                        c.source,
                        now_iso,
                    )
                )

            await self.connection.executemany(
                """
                INSERT INTO candles (
                    instrument_id, symbol, provider, product_type,
                    timeframe, open_time_ms,
                    open, high, low, close, volume,
                    is_complete, source, ingested_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(instrument_id, timeframe, open_time_ms) DO UPDATE SET
                    open = excluded.open,
                    high = excluded.high,
                    low = excluded.low,
                    close = excluded.close,
                    volume = excluded.volume,
                    is_complete = excluded.is_complete,
                    source = excluded.source,
                    ingested_at = excluded.ingested_at;
                """,
                rows,
            )
            await self.connection.commit()
            return len(rows)

    async def insert_data_gaps_batch(self, gaps: list[Any]) -> int:
        """Persist detected missing interval ranges into `data_gaps`."""
        if not gaps:
            return 0
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            identity_cache: dict[str, tuple[str, str, str, str]] = {}
            rows: list[tuple[Any, ...]] = []

            for g in gaps:
                sym_key = str(getattr(g, "symbol", None) or g.get("symbol"))
                tf = str(getattr(g, "timeframe", None) or g.get("timeframe"))
                start_ms = int(getattr(g, "gap_start_ms", None) or g.get("gap_start_ms"))
                end_ms = int(getattr(g, "gap_end_ms", None) or g.get("gap_end_ms"))
                notes = str(getattr(g, "notes", None) or g.get("notes") or "")
                if end_ms <= start_ms or start_ms <= 0:
                    continue
                if sym_key not in identity_cache:
                    identity_cache[sym_key] = await self._resolve_candle_identity(sym_key)
                inst_id, disp_sym, _, _ = identity_cache[sym_key]
                rows.append((inst_id, disp_sym, tf, start_ms, end_ms, now_iso, 0, notes))

            if not rows:
                return 0

            await self.connection.executemany(
                """
                INSERT INTO data_gaps (
                    instrument_id, symbol, timeframe, gap_start_ms, gap_end_ms,
                    detected_at, resolved, notes
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(instrument_id, timeframe, gap_start_ms, gap_end_ms) DO UPDATE SET
                    detected_at = excluded.detected_at,
                    notes = excluded.notes;
                """,
                rows,
            )
            await self.connection.commit()
            return len(rows)

    async def get_candles(
        self,
        symbol_or_id: str,
        timeframe: str,
        limit: int = 500,
        *,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
    ) -> list[dict[str, Any]]:
        inst_id, _, _, _ = await self._resolve_candle_identity(symbol_or_id)
        where_parts = ["instrument_id = ?", "timeframe = ?"]
        params: list[Any] = [inst_id, timeframe]
        if start_time_ms is not None and start_time_ms > 0:
            where_parts.append("open_time_ms >= ?")
            params.append(int(start_time_ms))
        if end_time_ms is not None and end_time_ms > 0:
            where_parts.append("open_time_ms <= ?")
            params.append(int(end_time_ms))
        where_sql = " AND ".join(where_parts)
        # Fetch the most recent `limit` matching candles via idx_candles_inst_tf_time and return ascending
        async with self.connection.execute(
            f"""
            SELECT * FROM (
                SELECT
                    instrument_id, symbol, provider, product_type,
                    timeframe, open_time_ms, open, high, low, close, volume,
                    is_complete, source, ingested_at
                FROM candles
                WHERE {where_sql}
                ORDER BY open_time_ms DESC
                LIMIT ?
            ) ORDER BY open_time_ms ASC;
            """,
            (*params, limit),
        ) as cursor:
            rows = await cursor.fetchall()
            return [
                {
                    "instrumentId": r["instrument_id"],
                    "symbol": r["symbol"],
                    "provider": r["provider"],
                    "productType": r["product_type"],
                    "timeframe": r["timeframe"],
                    "openTimeMs": r["open_time_ms"],
                    "open": r["open"],
                    "high": r["high"],
                    "low": r["low"],
                    "close": r["close"],
                    "volume": r["volume"],
                    "isComplete": bool(r["is_complete"]),
                    "source": r["source"],
                    "ingestedAt": r["ingested_at"],
                }
                for r in rows
            ]

    async def has_candles_before(
        self, symbol_or_id: str, timeframe: str, before_open_time_ms: int
    ) -> bool:
        """O(1) index probe checking whether SQLite holds candles strictly older than `before_open_time_ms`."""
        inst_id, _, _, _ = await self._resolve_candle_identity(symbol_or_id)
        async with self.connection.execute(
            """
            SELECT 1 FROM candles
            WHERE instrument_id = ? AND timeframe = ? AND open_time_ms < ?
            LIMIT 1;
            """,
            (inst_id, timeframe, int(before_open_time_ms)),
        ) as cursor:
            return (await cursor.fetchone()) is not None

    async def get_data_gaps(
        self, symbol_or_id: str, timeframe: str
    ) -> list[dict[str, Any]]:
        inst_id, _, _, _ = await self._resolve_candle_identity(symbol_or_id)
        async with self.connection.execute(
            """
            SELECT id, instrument_id, symbol, timeframe, gap_start_ms, gap_end_ms, detected_at, resolved, notes
            FROM data_gaps
            WHERE instrument_id = ? AND timeframe = ?
            ORDER BY gap_start_ms ASC;
            """,
            (inst_id, timeframe),
        ) as cursor:
            rows = await cursor.fetchall()
            return [
                {
                    "id": r["id"],
                    "instrumentId": r["instrument_id"],
                    "symbol": r["symbol"],
                    "timeframe": r["timeframe"],
                    "gapStartMs": r["gap_start_ms"],
                    "gapEndMs": r["gap_end_ms"],
                    "detectedAt": r["detected_at"],
                    "resolved": bool(r["resolved"]),
                    "notes": r["notes"],
                }
                for r in rows
            ]

    async def get_candle_count(self, instrument_id: str | None = None) -> int:
        if instrument_id:
            inst_id, _, _, _ = await self._resolve_candle_identity(instrument_id)
            async with self.connection.execute(
                "SELECT COUNT(*) FROM candles WHERE instrument_id = ?;", (inst_id,)
            ) as cursor:
                row = await cursor.fetchone()
                return int(row[0]) if row else 0
        async with self.connection.execute("SELECT COUNT(*) FROM candles;") as cursor:
            row = await cursor.fetchone()
            return int(row[0]) if row else 0

    async def get_gap_count(self) -> int:
        async with self.connection.execute("SELECT COUNT(*) FROM data_gaps;") as cursor:
            row = await cursor.fetchone()
            return int(row[0]) if row else 0

    async def get_setting(self, key: str) -> dict[str, Any] | None:
        async with self.connection.execute(
            "SELECT key, value_json, category, updated_at FROM settings WHERE key = ?;",
            (key,),
        ) as cursor:
            row = await cursor.fetchone()
            if not row:
                return None
            return {
                "key": row["key"],
                "value": json.loads(row["value_json"]),
                "category": row["category"],
                "updatedAt": row["updated_at"],
            }

    async def upsert_setting(
        self, key: str, value: dict[str, Any], category: str = "chart"
    ) -> dict[str, Any]:
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            value_json = json.dumps(value, ensure_ascii=False)
            await self.connection.execute(
                """
                INSERT INTO settings (key, value_json, category, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value_json = excluded.value_json,
                    category = excluded.category,
                    updated_at = excluded.updated_at;
                """,
                (key, value_json, category, now_iso),
            )
            await self.connection.commit()
            return {
                "key": key,
                "value": value,
                "category": category,
                "updatedAt": now_iso,
            }

    # --- Metadata helpers (e.g. legacy workspace import state) ---

    async def get_metadata(self, key: str) -> str | None:
        async with self._db_lock:
            return await self._get_metadata_unlocked(key)

    async def _get_metadata_unlocked(self, key: str) -> str | None:
        async with self.connection.execute(
            "SELECT value FROM application_metadata WHERE key = ?;", (key,)
        ) as cursor:
            row = await cursor.fetchone()
            return str(row["value"]) if row else None

    async def set_metadata(self, key: str, value: str) -> None:
        async with self._db_lock:
            await self._set_metadata_unlocked(key, value)

    async def _set_metadata_unlocked(self, key: str, value: str) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        await self.connection.execute(
            """
            INSERT INTO application_metadata (key, value, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
            """,
            (key, value, now_iso),
        )
        await self.connection.commit()

    # --- Per-User Accounts, Sessions & Scoped Workspace Storage (Schema v3) ---

    async def create_user(
        self,
        *,
        user_id: str,
        full_name: str,
        email: str,
        password_hash: str,
        terms_accepted_at: str,
        terms_version: str = "1.0",
    ) -> dict[str, Any]:
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            normalized_email = email.strip().lower()
            await self.connection.execute(
                """
                INSERT INTO users (
                    id, full_name, email, password_hash, terms_accepted_at, terms_version,
                    is_active, created_at, updated_at, last_login_at, version
                )
                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, NULL, 1);
                """,
                (
                    user_id,
                    full_name.strip(),
                    normalized_email,
                    password_hash,
                    terms_accepted_at,
                    terms_version,
                    now_iso,
                    now_iso,
                ),
            )
            await self.connection.commit()
            return {
                "id": user_id,
                "fullName": full_name.strip(),
                "email": normalized_email,
                "termsAcceptedAt": terms_accepted_at,
                "termsVersion": terms_version,
                "isActive": True,
                "createdAt": now_iso,
                "updatedAt": now_iso,
                "lastLoginAt": None,
                "version": 1,
            }

    async def get_user_by_email(self, email: str) -> dict[str, Any] | None:
        normalized = email.strip().lower()
        async with self.connection.execute(
            """
            SELECT id, full_name, email, password_hash, terms_accepted_at, terms_version,
                   is_active, created_at, updated_at, last_login_at, version
            FROM users
            WHERE email = ?;
            """,
            (normalized,),
        ) as cursor:
            row = await cursor.fetchone()
            return self._row_to_user_dict(row) if row else None

    async def get_user_by_id(self, user_id: str) -> dict[str, Any] | None:
        async with self.connection.execute(
            """
            SELECT id, full_name, email, password_hash, terms_accepted_at, terms_version,
                   is_active, created_at, updated_at, last_login_at, version
            FROM users
            WHERE id = ?;
            """,
            (user_id,),
        ) as cursor:
            row = await cursor.fetchone()
            return self._row_to_user_dict(row) if row else None

    def _row_to_user_dict(self, row: aiosqlite.Row) -> dict[str, Any]:
        return {
            "id": str(row["id"]),
            "fullName": str(row["full_name"]),
            "email": str(row["email"]),
            "passwordHash": str(row["password_hash"]),
            "termsAcceptedAt": str(row["terms_accepted_at"]),
            "termsVersion": str(row["terms_version"]),
            "isActive": bool(row["is_active"]),
            "createdAt": str(row["created_at"]),
            "updatedAt": str(row["updated_at"]),
            "lastLoginAt": str(row["last_login_at"]) if row["last_login_at"] else None,
            "version": int(row["version"]),
        }

    async def update_user_last_login(self, user_id: str) -> str:
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            await self.connection.execute(
                "UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?;",
                (now_iso, now_iso, user_id),
            )
            await self.connection.commit()
            return now_iso

    async def create_user_session(
        self,
        *,
        session_id: str,
        user_id: str,
        token_hash: str,
        remember_me: bool,
        expires_at: str,
    ) -> dict[str, Any]:
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            await self.connection.execute(
                """
                INSERT INTO user_sessions (
                    id, user_id, token_hash, remember_me, created_at, expires_at, last_seen_at, revoked_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, NULL);
                """,
                (
                    session_id,
                    user_id,
                    token_hash,
                    1 if remember_me else 0,
                    now_iso,
                    expires_at,
                    now_iso,
                ),
            )
            await self.connection.commit()
            return {
                "id": session_id,
                "userId": user_id,
                "rememberMe": remember_me,
                "createdAt": now_iso,
                "expiresAt": expires_at,
                "lastSeenAt": now_iso,
            }

    async def get_session_by_token_hash(self, token_hash: str) -> dict[str, Any] | None:
        async with self._db_lock:
            async with self.connection.execute(
                """
                SELECT s.id, s.user_id, s.remember_me, s.created_at, s.expires_at, s.last_seen_at, s.revoked_at,
                       u.full_name, u.email, u.is_active, u.terms_accepted_at, u.terms_version,
                       u.created_at AS user_created_at, u.updated_at AS user_updated_at, u.last_login_at, u.version AS user_version
                FROM user_sessions s
                INNER JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ?;
                """,
                (token_hash,),
            ) as cursor:
                row = await cursor.fetchone()
                if not row:
                    return None
                return {
                    "session": {
                        "id": str(row["id"]),
                        "userId": str(row["user_id"]),
                        "rememberMe": bool(row["remember_me"]),
                        "createdAt": str(row["created_at"]),
                        "expiresAt": str(row["expires_at"]),
                        "lastSeenAt": str(row["last_seen_at"]),
                        "revokedAt": str(row["revoked_at"]) if row["revoked_at"] else None,
                    },
                    "user": {
                        "id": str(row["user_id"]),
                        "fullName": str(row["full_name"]),
                        "email": str(row["email"]),
                        "isActive": bool(row["is_active"]),
                        "termsAcceptedAt": str(row["terms_accepted_at"]),
                        "termsVersion": str(row["terms_version"]),
                        "createdAt": str(row["user_created_at"]),
                        "updatedAt": str(row["user_updated_at"]),
                        "lastLoginAt": str(row["last_login_at"]) if row["last_login_at"] else None,
                        "version": int(row["user_version"]),
                    },
                }

    async def touch_user_session(self, session_id: str) -> None:
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            await self.connection.execute(
                "UPDATE user_sessions SET last_seen_at = ? WHERE id = ?;",
                (now_iso, session_id),
            )
            await self.connection.commit()

    async def revoke_session_by_token_hash(self, token_hash: str) -> bool:
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            cur = await self.connection.execute(
                "UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL;",
                (now_iso, token_hash),
            )
            await self.connection.commit()
            return cur.rowcount > 0

    async def get_user_workspace_setting(
        self, user_id: str, setting_key: str
    ) -> dict[str, Any] | None:
        async with self._db_lock:
            async with self.connection.execute(
                """
                SELECT user_id, setting_key, value_json, category, version, updated_at, sync_status
                FROM user_workspace_settings
                WHERE user_id = ? AND setting_key = ?;
                """,
                (user_id, setting_key),
            ) as cursor:
                row = await cursor.fetchone()
                if not row:
                    return None
                return {
                    "userId": str(row["user_id"]),
                    "key": str(row["setting_key"]),
                    "value": json.loads(row["value_json"]),
                    "category": str(row["category"]),
                    "version": int(row["version"]),
                    "updatedAt": str(row["updated_at"]),
                    "syncStatus": str(row["sync_status"]),
                }

    async def get_all_user_workspace_settings(self, user_id: str) -> dict[str, Any]:
        async with self._db_lock:
            async with self.connection.execute(
                """
                SELECT setting_key, value_json, category, version, updated_at, sync_status
                FROM user_workspace_settings
                WHERE user_id = ?;
                """,
                (user_id,),
            ) as cursor:
                rows = await cursor.fetchall()
                out: dict[str, Any] = {}
                for r in rows:
                    out[str(r["setting_key"])] = {
                        "key": str(r["setting_key"]),
                        "value": json.loads(r["value_json"]),
                        "category": str(r["category"]),
                        "version": int(r["version"]),
                        "updatedAt": str(r["updated_at"]),
                        "syncStatus": str(r["sync_status"]),
                    }
                return out

    async def upsert_user_workspace_setting(
        self,
        *,
        user_id: str,
        setting_key: str,
        value: dict[str, Any],
        category: str = "workspace",
        expected_version: int | None = None,
    ) -> dict[str, Any]:
        max_retries = 3
        for attempt in range(max_retries):
            try:
                async with self._db_lock:
                    return await self._upsert_user_workspace_setting_unlocked(
                        user_id=user_id,
                        setting_key=setting_key,
                        value=value,
                        category=category,
                        expected_version=expected_version,
                    )
            except sqlite3.OperationalError as exc:
                err_msg = str(exc).lower()
                if ("locked" in err_msg or "busy" in err_msg) and attempt < max_retries - 1:
                    await asyncio.sleep(0.05 * (2 ** attempt))
                    continue
                raise

    async def _upsert_user_workspace_setting_unlocked(
        self,
        *,
        user_id: str,
        setting_key: str,
        value: dict[str, Any],
        category: str = "workspace",
        expected_version: int | None = None,
    ) -> dict[str, Any]:
        now_iso = datetime.now(timezone.utc).isoformat()
        value_json = json.dumps(value, ensure_ascii=False)
        async with self.connection.execute(
            "SELECT version FROM user_workspace_settings WHERE user_id = ? AND setting_key = ?;",
            (user_id, setting_key),
        ) as cursor:
            existing = await cursor.fetchone()

        if existing is not None:
            curr_ver = int(existing["version"])
            if expected_version is not None and expected_version != curr_ver:
                raise ValueError(
                    f"Workspace version conflict for key '{setting_key}': expected {expected_version}, found {curr_ver}"
                )
            next_ver = curr_ver + 1
            await self.connection.execute(
                """
                UPDATE user_workspace_settings
                SET value_json = ?, category = ?, version = ?, updated_at = ?, sync_status = 'LOCAL_MODIFIED'
                WHERE user_id = ? AND setting_key = ?;
                """,
                (value_json, category, next_ver, now_iso, user_id, setting_key),
            )
        else:
            next_ver = 1
            await self.connection.execute(
                """
                INSERT INTO user_workspace_settings (
                    user_id, setting_key, value_json, category, version, updated_at, sync_status
                )
                VALUES (?, ?, ?, ?, 1, ?, 'LOCAL_ONLY');
                """,
                (user_id, setting_key, value_json, category, now_iso),
            )
        await self.connection.commit()
        return {
            "userId": user_id,
            "key": setting_key,
            "value": value,
            "category": category,
            "version": next_ver,
            "updatedAt": now_iso,
            "syncStatus": "LOCAL_MODIFIED" if existing is not None else "LOCAL_ONLY",
        }

    async def get_legacy_anonymous_settings(self) -> dict[str, dict[str, Any]]:
        """Return unclaimed legacy anonymous workspace settings (chart_settings / workspace_layout)."""
        async with self._db_lock:
            return await self._get_legacy_anonymous_settings_unlocked()

    async def _get_legacy_anonymous_settings_unlocked(self) -> dict[str, dict[str, Any]]:
        claimed_by = await self._get_metadata_unlocked("legacy_workspace_claimed_by")
        if claimed_by:
            return {}
        async with self.connection.execute(
            "SELECT key, value_json, category, updated_at FROM settings WHERE key IN ('chart_settings', 'workspace_layout');"
        ) as cursor:
            rows = await cursor.fetchall()
            out: dict[str, dict[str, Any]] = {}
            for r in rows:
                out[str(r["key"])] = {
                    "value": json.loads(r["value_json"]),
                    "category": str(r["category"]),
                    "updatedAt": str(r["updated_at"]),
                }
            return out

    async def claim_legacy_settings_for_user(
        self, user_id: str, *, import_values: bool
    ) -> dict[str, Any]:
        """Explicitly import (or dismiss) legacy anonymous settings into a single user's scope atomically."""
        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            legacy = await self._get_legacy_anonymous_settings_unlocked()
            imported_keys: list[str] = []
            if import_values and legacy:
                for key in ("chart_settings", "workspace_layout"):
                    if key in legacy:
                        await self._upsert_user_workspace_setting_unlocked(
                            user_id=user_id,
                            setting_key=key,
                            value=legacy[key]["value"],
                            category=legacy[key]["category"],
                        )
                        imported_keys.append(key)
            await self._set_metadata_unlocked(
                "legacy_workspace_claimed_by",
                user_id if import_values else f"DISMISSED:{user_id}:{now_iso}",
            )
            return {
                "imported": import_values and len(imported_keys) > 0,
                "importedKeys": imported_keys,
                "claimedAt": now_iso,
            }

    # --- Schema v4 Footprint Cluster Persistence, Availability & 10-Day Retention ---

    async def upsert_footprint_batch(
        self,
        clusters: list[FootprintClusterInput],
        candle_statuses: list[FootprintCandleStatusInput] | None = None,
    ) -> dict[str, int]:
        """Atomically persist a batch of footprint clusters and candle statuses in a single WAL transaction."""
        if not clusters and not candle_statuses:
            return {"clustersWritten": 0, "statusesWritten": 0}

        async with self._db_lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            clusters_written = 0
            statuses_written = 0

            if clusters:
                cluster_rows = [
                    (
                        c.instrument_id,
                        c.symbol,
                        c.provider,
                        c.product_type,
                        c.timeframe,
                        c.candle_open_ms,
                        c.price_level,
                        c.tick_size,
                        c.bid_volume,
                        c.ask_volume,
                        c.unclassified_volume,
                        c.delta,
                        c.total_volume,
                        c.trade_count,
                        c.unclassified_trade_count,
                        c.provenance,
                        c.aggressor_classification,
                        1 if c.is_complete else 0,
                        1 if c.has_missing_data else 0,
                        c.updated_at_ms,
                        now_iso,
                    )
                    for c in clusters
                ]
                await self.connection.executemany(
                    """
                    INSERT INTO footprint_clusters (
                        instrument_id, symbol, provider, product_type,
                        timeframe, candle_open_ms, price_level, tick_size,
                        bid_volume, ask_volume, unclassified_volume,
                        delta, total_volume, trade_count, unclassified_trade_count,
                        provenance, aggressor_classification, is_complete, has_missing_data,
                        updated_at_ms, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(instrument_id, timeframe, candle_open_ms, price_level) DO UPDATE SET
                        tick_size = excluded.tick_size,
                        bid_volume = excluded.bid_volume,
                        ask_volume = excluded.ask_volume,
                        unclassified_volume = excluded.unclassified_volume,
                        delta = excluded.delta,
                        total_volume = excluded.total_volume,
                        trade_count = excluded.trade_count,
                        unclassified_trade_count = excluded.unclassified_trade_count,
                        provenance = excluded.provenance,
                        aggressor_classification = excluded.aggressor_classification,
                        is_complete = excluded.is_complete,
                        has_missing_data = excluded.has_missing_data,
                        updated_at_ms = excluded.updated_at_ms,
                        updated_at = excluded.updated_at;
                    """,
                    cluster_rows,
                )
                clusters_written = len(cluster_rows)

            if candle_statuses:
                status_rows = [
                    (
                        s.instrument_id,
                        s.symbol,
                        s.provider,
                        s.product_type,
                        s.timeframe,
                        s.candle_open_ms,
                        s.tick_size,
                        s.capture_start_ms,
                        s.last_trade_ms,
                        s.total_bid_volume,
                        s.total_ask_volume,
                        s.total_unclassified_volume,
                        s.candle_delta,
                        s.total_volume,
                        s.trade_count,
                        s.unclassified_trade_count,
                        s.provenance,
                        s.aggressor_classification,
                        s.completeness_status,
                        1 if s.is_complete else 0,
                        1 if s.has_missing_data else 0,
                        s.updated_at_ms,
                        now_iso,
                    )
                    for s in candle_statuses
                ]
                await self.connection.executemany(
                    """
                    INSERT INTO footprint_candle_status (
                        instrument_id, symbol, provider, product_type,
                        timeframe, candle_open_ms, tick_size,
                        capture_start_ms, last_trade_ms,
                        total_bid_volume, total_ask_volume, total_unclassified_volume,
                        candle_delta, total_volume, trade_count, unclassified_trade_count,
                        provenance, aggressor_classification, completeness_status,
                        is_complete, has_missing_data, updated_at_ms, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(instrument_id, timeframe, candle_open_ms) DO UPDATE SET
                        tick_size = excluded.tick_size,
                        capture_start_ms = COALESCE(
                            MIN(footprint_candle_status.capture_start_ms, excluded.capture_start_ms),
                            footprint_candle_status.capture_start_ms,
                            excluded.capture_start_ms
                        ),
                        last_trade_ms = COALESCE(
                            MAX(footprint_candle_status.last_trade_ms, excluded.last_trade_ms),
                            footprint_candle_status.last_trade_ms,
                            excluded.last_trade_ms
                        ),
                        total_bid_volume = excluded.total_bid_volume,
                        total_ask_volume = excluded.total_ask_volume,
                        total_unclassified_volume = excluded.total_unclassified_volume,
                        candle_delta = excluded.candle_delta,
                        total_volume = excluded.total_volume,
                        trade_count = excluded.trade_count,
                        unclassified_trade_count = excluded.unclassified_trade_count,
                        provenance = excluded.provenance,
                        aggressor_classification = excluded.aggressor_classification,
                        completeness_status = excluded.completeness_status,
                        is_complete = excluded.is_complete,
                        has_missing_data = MAX(footprint_candle_status.has_missing_data, excluded.has_missing_data),
                        updated_at_ms = excluded.updated_at_ms,
                        updated_at = excluded.updated_at;
                    """,
                    status_rows,
                )
                statuses_written = len(status_rows)

            await self.connection.commit()
            return {"clustersWritten": clusters_written, "statusesWritten": statuses_written}

    async def get_footprint_candles(
        self,
        symbol_or_id: str,
        timeframe: str,
        *,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Query persisted footprint candles (grouped with sorted price levels) in ascending open-time order."""
        inst_id, _, _, _ = await self._resolve_candle_identity(symbol_or_id)
        safe_limit = max(1, min(500, int(limit)))

        where_parts = ["instrument_id = ?", "timeframe = ?"]
        params: list[Any] = [inst_id, timeframe]
        if start_time_ms is not None and start_time_ms > 0:
            where_parts.append("candle_open_ms >= ?")
            params.append(int(start_time_ms))
        if end_time_ms is not None and end_time_ms > 0:
            where_parts.append("candle_open_ms <= ?")
            params.append(int(end_time_ms))
        where_sql = " AND ".join(where_parts)

        # Select matching candle timestamps from footprint_candle_status (1 row/candle covering PK)
        # with fallback to footprint_clusters if status rows are absent.
        async with self.connection.execute(
            f"""
            SELECT candle_open_ms FROM (
                SELECT candle_open_ms
                FROM footprint_candle_status
                WHERE {where_sql}
                ORDER BY candle_open_ms DESC
                LIMIT ?
            ) ORDER BY candle_open_ms ASC;
            """,
            (*params, safe_limit),
        ) as cursor:
            open_rows = await cursor.fetchall()

        if not open_rows:
            async with self.connection.execute(
                f"""
                SELECT candle_open_ms FROM (
                    SELECT DISTINCT candle_open_ms
                    FROM footprint_clusters
                    WHERE {where_sql}
                    ORDER BY candle_open_ms DESC
                    LIMIT ?
                ) ORDER BY candle_open_ms ASC;
                """,
                (*params, safe_limit),
            ) as cursor:
                open_rows = await cursor.fetchall()

        candle_times = [int(r["candle_open_ms"]) for r in open_rows]
        if not candle_times:
            return []

        placeholders = ",".join("?" for _ in candle_times)
        async with self.connection.execute(
            f"""
            SELECT
                instrument_id, symbol, provider, product_type, timeframe, candle_open_ms,
                tick_size, capture_start_ms, last_trade_ms,
                total_bid_volume, total_ask_volume, total_unclassified_volume,
                candle_delta, total_volume, trade_count, unclassified_trade_count,
                provenance, aggressor_classification, completeness_status,
                is_complete, has_missing_data, updated_at_ms, updated_at
            FROM footprint_candle_status
            WHERE instrument_id = ? AND timeframe = ? AND candle_open_ms IN ({placeholders})
            ORDER BY candle_open_ms ASC;
            """,
            (inst_id, timeframe, *candle_times),
        ) as s_cur:
            status_by_open = {int(r["candle_open_ms"]): dict(r) for r in await s_cur.fetchall()}

        async with self.connection.execute(
            f"""
            SELECT
                instrument_id, symbol, provider, product_type, timeframe, candle_open_ms,
                price_level, tick_size, bid_volume, ask_volume, unclassified_volume,
                delta, total_volume, trade_count, unclassified_trade_count,
                provenance, aggressor_classification, is_complete, has_missing_data,
                updated_at_ms, updated_at
            FROM footprint_clusters
            WHERE instrument_id = ? AND timeframe = ? AND candle_open_ms IN ({placeholders})
            ORDER BY candle_open_ms ASC, price_level ASC;
            """,
            (inst_id, timeframe, *candle_times),
        ) as c_cur:
            cluster_rows = await c_cur.fetchall()

        levels_by_open: dict[int, list[dict[str, Any]]] = {t: [] for t in candle_times}
        first_row_by_open: dict[int, dict[str, Any]] = {}
        for r in cluster_rows:
            open_ms = int(r["candle_open_ms"])
            if open_ms not in first_row_by_open:
                first_row_by_open[open_ms] = dict(r)
            levels_by_open[open_ms].append(
                {
                    "priceLevel": float(r["price_level"]),
                    "bidVolume": float(r["bid_volume"]),
                    "askVolume": float(r["ask_volume"]),
                    "unclassifiedVolume": float(r["unclassified_volume"]),
                    "delta": float(r["delta"]),
                    "totalVolume": float(r["total_volume"]),
                    "tradeCount": int(r["trade_count"]),
                    "unclassifiedTradeCount": int(r["unclassified_trade_count"]),
                }
            )

        candles_out: list[dict[str, Any]] = []
        for open_ms in candle_times:
            levels = levels_by_open.get(open_ms) or []
            st = status_by_open.get(open_ms)
            sample = first_row_by_open.get(open_ms, {})
            total_bid = sum(lv["bidVolume"] for lv in levels)
            total_ask = sum(lv["askVolume"] for lv in levels)
            total_uncl = sum(lv["unclassifiedVolume"] for lv in levels)
            total_vol = total_bid + total_ask + total_uncl
            has_levels = len(levels) > 0
            candles_out.append(
                {
                    "instrumentId": inst_id,
                    "symbol": str((st or sample).get("symbol") or ""),
                    "provider": str((st or sample).get("provider") or "COINDCX"),
                    "productType": str((st or sample).get("product_type") or "SPOT"),
                    "timeframe": timeframe,
                    "candleOpenMs": open_ms,
                    "tickSize": float((st or sample).get("tick_size") or 0.01),
                    "captureStartMs": st["capture_start_ms"] if st else None,
                    "lastTradeMs": st["last_trade_ms"] if st else None,
                    "totalBidVolume": total_bid if has_levels else float(st["total_bid_volume"]) if st else 0.0,
                    "totalAskVolume": total_ask if has_levels else float(st["total_ask_volume"]) if st else 0.0,
                    "totalUnclassifiedVolume": total_uncl if has_levels else float(st["total_unclassified_volume"]) if st else 0.0,
                    "candleDelta": (total_ask - total_bid) if has_levels else float(st["candle_delta"]) if st else 0.0,
                    "totalVolume": total_vol if has_levels else float(st["total_volume"]) if st else 0.0,
                    "tradeCount": sum(lv["tradeCount"] for lv in levels) if has_levels else int(st["trade_count"]) if st else 0,
                    "unclassifiedTradeCount": (
                        sum(lv["unclassifiedTradeCount"] for lv in levels)
                        if has_levels
                        else int(st["unclassified_trade_count"])
                        if st
                        else 0
                    ),
                    "provenance": str((st or sample).get("provenance") or "COINDCX_LIVE_WS"),
                    "aggressorClassification": str(
                        (st or sample).get("aggressor_classification") or "EXCHANGE_MAKER_FLAG"
                    ),
                    "completenessStatus": str(
                        st["completeness_status"] if st else "PARTIAL_LIVE_SESSION"
                    ),
                    "isComplete": bool((st or sample).get("is_complete", 0)),
                    "hasMissingData": bool((st or sample).get("has_missing_data", 0)),
                    "updatedAtMs": int((st or sample).get("updated_at_ms") or 0),
                    "levels": levels,
                }
            )
        return candles_out

    async def get_latest_footprint_candle(
        self, symbol_or_id: str, timeframe: str
    ) -> dict[str, Any] | None:
        rows = await self.get_footprint_candles(symbol_or_id, timeframe, limit=1)
        return rows[-1] if rows else None

    async def get_footprint_availability(
        self,
        symbol_or_id: str,
        timeframe: str,
        *,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
    ) -> dict[str, Any]:
        inst_id, _, _, _ = await self._resolve_candle_identity(symbol_or_id)
        async with self.connection.execute(
            """
            SELECT
                COUNT(DISTINCT candle_open_ms) AS candle_count,
                COUNT(*) AS cluster_count,
                MIN(candle_open_ms) AS earliest_ms,
                MAX(candle_open_ms) AS latest_ms,
                SUM(CASE WHEN has_missing_data = 1 THEN 1 ELSE 0 END) AS missing_cluster_rows
            FROM footprint_clusters
            WHERE instrument_id = ? AND timeframe = ?;
            """,
            (inst_id, timeframe),
        ) as cur:
            row = await cur.fetchone()

        gaps = await self.get_data_gaps(inst_id, timeframe)
        earliest_ms = int(row["earliest_ms"]) if row and row["earliest_ms"] is not None else None
        latest_ms = int(row["latest_ms"]) if row and row["latest_ms"] is not None else None
        candle_count = int(row["candle_count"] or 0) if row else 0
        cluster_count = int(row["cluster_count"] or 0) if row else 0

        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        retention_cutoff_ms = now_ms - FOOTPRINT_RETENTION_MS
        historical_unreconstructed = bool(
            start_time_ms is not None
            and (earliest_ms is None or int(start_time_ms) < earliest_ms)
        )
        return {
            "instrumentId": inst_id,
            "timeframe": timeframe,
            "hasCapturedFootprint": candle_count > 0,
            "capturedCandleCount": candle_count,
            "capturedClusterCount": cluster_count,
            "earliestCandleMs": earliest_ms,
            "latestCandleMs": latest_ms,
            "retentionDays": FOOTPRINT_RETENTION_DAYS,
            "retentionCutoffMs": retention_cutoff_ms,
            "historicalFootprintAvailable": False,
            "historicalLimitation": (
                "CoinDCX public REST APIs provide historical OHLCV candles without 10-day tick-by-tick "
                "trade replay; Footprint clusters are accumulated only from live executed trades "
                "(and brief recent-trades startup snapshots where available), never reconstructed from OHLCV."
            ),
            "requestedStartMs": start_time_ms,
            "requestedEndMs": end_time_ms,
            "requestedRangeHasMissingHistory": historical_unreconstructed,
            "recordedGaps": gaps,
        }

    async def prune_footprint_retention(
        self,
        *,
        retention_days: int = FOOTPRINT_RETENTION_DAYS,
        now_ms: int | None = None,
        instrument_id: str | None = None,
    ) -> dict[str, int]:
        """Enforce rolling N-day retention by deleting expired `footprint_clusters` & status rows."""
        safe_days = max(1, int(retention_days))
        ref_ms = int(now_ms) if now_ms is not None else int(datetime.now(timezone.utc).timestamp() * 1000)
        cutoff_ms = ref_ms - safe_days * 86_400_000

        async with self._db_lock:
            if instrument_id:
                c1 = await self.connection.execute(
                    "DELETE FROM footprint_clusters WHERE instrument_id = ? AND candle_open_ms < ?;",
                    (instrument_id, cutoff_ms),
                )
                c2 = await self.connection.execute(
                    "DELETE FROM footprint_candle_status WHERE instrument_id = ? AND candle_open_ms < ?;",
                    (instrument_id, cutoff_ms),
                )
            else:
                c1 = await self.connection.execute(
                    "DELETE FROM footprint_clusters WHERE candle_open_ms < ?;",
                    (cutoff_ms,),
                )
                c2 = await self.connection.execute(
                    "DELETE FROM footprint_candle_status WHERE candle_open_ms < ?;",
                    (cutoff_ms,),
                )
            await self.connection.commit()
            pruned_clusters = max(0, int(c1.rowcount or 0))
            pruned_candles = max(0, int(c2.rowcount or 0))

        if pruned_clusters > 0 or pruned_candles > 0:
            log_event(
                "footprint_retention_pruned",
                f"Pruned {pruned_clusters} cluster rows and {pruned_candles} candle statuses older than {safe_days}d",
                details={
                    "retention_days": safe_days,
                    "cutoff_ms": cutoff_ms,
                    "pruned_clusters": pruned_clusters,
                    "pruned_candles": pruned_candles,
                    "instrument_id": instrument_id,
                },
            )
        return {
            "retentionDays": safe_days,
            "cutoffMs": cutoff_ms,
            "prunedClusters": pruned_clusters,
            "prunedCandles": pruned_candles,
        }

    async def prune_candle_retention(
        self,
        *,
        retention_days: int = 90,
        now_ms: int | None = None,
    ) -> dict[str, int]:
        """Delete market candles older than the configured rolling retention window."""
        safe_days = max(1, int(retention_days))
        ref_ms = int(now_ms) if now_ms is not None else int(datetime.now(timezone.utc).timestamp() * 1000)
        cutoff_ms = ref_ms - safe_days * 86_400_000

        async with self._db_lock:
            cursor = await self.connection.execute(
                "DELETE FROM candles WHERE open_time_ms < ?;",
                (cutoff_ms,),
            )
            await self.connection.commit()
            pruned_candles = max(0, int(cursor.rowcount or 0))
            await cursor.close()
            if pruned_candles:
                # Release deleted pages from the WAL promptly. SQLite may defer this
                # checkpoint while concurrent readers are active; normal WAL
                # checkpointing remains enabled in that case.
                checkpoint = await self.connection.execute("PRAGMA wal_checkpoint(PASSIVE);")
                await checkpoint.close()

        if pruned_candles:
            log_event(
                "candle_retention_pruned",
                f"Pruned {pruned_candles} candle rows older than {safe_days}d",
                details={
                    "retention_days": safe_days,
                    "cutoff_ms": cutoff_ms,
                    "pruned_candles": pruned_candles,
                },
            )
        return {
            "retentionDays": safe_days,
            "cutoffMs": cutoff_ms,
            "prunedCandles": pruned_candles,
        }

    async def insert_heatmap_snapshots(
        self,
        snapshots: list[HeatmapSnapshotInput],
    ) -> int:
        """Persist bounded Level-2 order-book heatmap snapshots cleanly in WAL mode."""
        if not snapshots:
            return 0
        now_iso = datetime.now(timezone.utc).isoformat()
        rows = [
            (
                s.instrument_id.strip().upper(),
                s.symbol.strip().upper(),
                s.provider.strip().upper(),
                s.product_type.strip().upper(),
                int(s.timestamp_ms),
                float(s.tick_size),
                s.best_bid,
                s.best_ask,
                s.midpoint,
                s.sequence_vs,
                json.dumps(s.bids, separators=(",", ":")),
                json.dumps(s.asks, separators=(",", ":")),
                s.provenance,
                s.completeness_status,
                1 if s.has_missing_data else 0,
                s.gap_start_ms,
                s.gap_end_ms,
                now_iso,
            )
            for s in snapshots
        ]
        async with self._db_lock:
            await self.connection.executemany(
                """
                INSERT INTO orderbook_heatmap_snapshots (
                    instrument_id, symbol, provider, product_type,
                    timestamp_ms, tick_size, best_bid, best_ask, midpoint, sequence_vs,
                    bids_json, asks_json, provenance, completeness_status,
                    has_missing_data, gap_start_ms, gap_end_ms, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(instrument_id, timestamp_ms) DO UPDATE SET
                    tick_size = excluded.tick_size,
                    best_bid = excluded.best_bid,
                    best_ask = excluded.best_ask,
                    midpoint = excluded.midpoint,
                    sequence_vs = excluded.sequence_vs,
                    bids_json = excluded.bids_json,
                    asks_json = excluded.asks_json,
                    provenance = excluded.provenance,
                    completeness_status = excluded.completeness_status,
                    has_missing_data = excluded.has_missing_data,
                    gap_start_ms = excluded.gap_start_ms,
                    gap_end_ms = excluded.gap_end_ms,
                    created_at = excluded.created_at;
                """,
                rows,
            )
            await self.connection.commit()
        return len(rows)

    async def query_heatmap_snapshots(
        self,
        *,
        instrument_id: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        limit: int = 1200,
    ) -> dict[str, Any]:
        """Return historical persisted L2 liquidity snapshots & exact capture bounds."""
        inst_id = instrument_id.strip().upper()
        safe_limit = max(1, min(5000, int(limit)))
        clauses = ["instrument_id = ?"]
        params: list[Any] = [inst_id]
        if start_time_ms is not None and start_time_ms > 0:
            clauses.append("timestamp_ms >= ?")
            params.append(int(start_time_ms))
        if end_time_ms is not None and end_time_ms > 0:
            clauses.append("timestamp_ms <= ?")
            params.append(int(end_time_ms))
        where_sql = " AND ".join(clauses)

        async with self.connection.execute(
            f"""
            SELECT * FROM (
                SELECT instrument_id, symbol, provider, product_type,
                       timestamp_ms, tick_size, best_bid, best_ask, midpoint, sequence_vs,
                       bids_json, asks_json, provenance, completeness_status,
                       has_missing_data, gap_start_ms, gap_end_ms
                FROM orderbook_heatmap_snapshots
                WHERE {where_sql}
                ORDER BY timestamp_ms DESC
                LIMIT ?
            ) ORDER BY timestamp_ms ASC;
            """,
            (*params, safe_limit),
        ) as cur:
            db_rows = await cur.fetchall()

        async with self.connection.execute(
            """
            SELECT COUNT(*) AS cnt,
                   MIN(timestamp_ms) AS earliest_ms,
                   MAX(timestamp_ms) AS latest_ms,
                   COALESCE(SUM(LENGTH(bids_json) + LENGTH(asks_json)), 0) AS payload_bytes
            FROM orderbook_heatmap_snapshots
            WHERE instrument_id = ?;
            """,
            (inst_id,),
        ) as stat_cur:
            stat_row = await stat_cur.fetchone()

        snapshots: list[dict[str, Any]] = []
        for row in db_rows:
            try:
                bids = json.loads(row["bids_json"] or "[]")
                asks = json.loads(row["asks_json"] or "[]")
            except (ValueError, TypeError):
                bids, asks = [], []
            snapshots.append(
                {
                    "instrumentId": row["instrument_id"],
                    "symbol": row["symbol"],
                    "provider": row["provider"],
                    "productType": row["product_type"],
                    "timestampMs": int(row["timestamp_ms"]),
                    "tickSize": float(row["tick_size"]),
                    "bestBid": row["best_bid"],
                    "bestAsk": row["best_ask"],
                    "midpoint": row["midpoint"],
                    "sequenceVs": row["sequence_vs"],
                    "bids": bids,
                    "asks": asks,
                    "provenance": row["provenance"],
                    "completenessStatus": row["completeness_status"],
                    "hasMissingData": bool(row["has_missing_data"]),
                    "gapStartMs": row["gap_start_ms"],
                    "gapEndMs": row["gap_end_ms"],
                }
            )

        total_count = int(stat_row["cnt"] or 0) if stat_row else 0
        payload_bytes = int(stat_row["payload_bytes"] or 0) if stat_row else 0
        return {
            "snapshots": snapshots,
            "captureRange": {
                "earliestMs": int(stat_row["earliest_ms"]) if stat_row and stat_row["earliest_ms"] is not None else None,
                "latestMs": int(stat_row["latest_ms"]) if stat_row and stat_row["latest_ms"] is not None else None,
                "snapshotCount": total_count,
                "measuredPayloadBytes": payload_bytes,
                "avgPayloadBytesPerSnapshot": round(payload_bytes / total_count, 1) if total_count > 0 else 0.0,
            },
        }

    async def prune_expired_heatmap_snapshots(
        self,
        *,
        retention_hours: int = HEATMAP_RETENTION_HOURS,
        max_per_instrument: int = HEATMAP_MAX_SNAPSHOTS_PER_INSTRUMENT,
        now_ms: int | None = None,
        instrument_id: str | None = None,
    ) -> dict[str, int]:
        """Enforce bounded age & row-count retention on `orderbook_heatmap_snapshots`."""
        safe_hours = max(1, int(retention_hours))
        ref_ms = int(now_ms) if now_ms is not None else int(datetime.now(timezone.utc).timestamp() * 1000)
        cutoff_ms = ref_ms - safe_hours * 3_600_000
        pruned_age = 0
        pruned_cap = 0

        async with self._db_lock:
            if instrument_id:
                inst = instrument_id.strip().upper()
                cur = await self.connection.execute(
                    "DELETE FROM orderbook_heatmap_snapshots WHERE instrument_id = ? AND timestamp_ms < ?;",
                    (inst, cutoff_ms),
                )
                pruned_age = max(0, int(cur.rowcount or 0))
                cap_cur = await self.connection.execute(
                    """
                    DELETE FROM orderbook_heatmap_snapshots
                    WHERE instrument_id = ?
                      AND timestamp_ms NOT IN (
                          SELECT timestamp_ms FROM orderbook_heatmap_snapshots
                          WHERE instrument_id = ?
                          ORDER BY timestamp_ms DESC
                          LIMIT ?
                      );
                    """,
                    (inst, inst, max(100, int(max_per_instrument))),
                )
                pruned_cap = max(0, int(cap_cur.rowcount or 0))
            else:
                cur = await self.connection.execute(
                    "DELETE FROM orderbook_heatmap_snapshots WHERE timestamp_ms < ?;",
                    (cutoff_ms,),
                )
                pruned_age = max(0, int(cur.rowcount or 0))
            await self.connection.commit()

        return {
            "retentionHours": safe_hours,
            "cutoffMs": cutoff_ms,
            "prunedByAge": pruned_age,
            "prunedByCap": pruned_cap,
        }

    async def insert_large_order_events(
        self,
        events: list[LargeOrderEventInput],
    ) -> int:
        if not events:
            return 0
        now_iso = datetime.now(timezone.utc).isoformat()
        rows = [
            (
                ev.event_id,
                ev.instrument_id.strip().upper(),
                ev.symbol.strip().upper(),
                ev.provider.strip().upper(),
                ev.product_type.strip().upper(),
                ev.event_kind.strip().upper(),
                ev.side.strip().upper(),
                ev.pending_action,
                float(ev.price),
                float(ev.quantity),
                ev.previous_quantity,
                int(ev.timestamp_ms),
                ev.threshold_mode,
                float(ev.threshold_value),
                ev.baseline_value,
                ev.relative_ratio,
                ev.event_source,
                ev.provenance,
                now_iso,
            )
            for ev in events
        ]
        async with self._db_lock:
            await self.connection.executemany(
                """
                INSERT INTO large_order_events (
                    event_id, instrument_id, symbol, provider, product_type,
                    event_kind, side, pending_action, price, quantity,
                    previous_quantity, timestamp_ms, threshold_mode, threshold_value,
                    baseline_value, relative_ratio, event_source, provenance, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(event_id) DO NOTHING;
                """,
                rows,
            )
            await self.connection.commit()
        return len(rows)

    async def query_large_order_events(
        self,
        *,
        instrument_id: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        limit: int = 1000,
    ) -> list[dict[str, Any]]:
        inst_id = instrument_id.strip().upper()
        safe_limit = max(1, min(5000, int(limit)))
        clauses = ["instrument_id = ?"]
        params: list[Any] = [inst_id]
        if start_time_ms is not None and start_time_ms > 0:
            clauses.append("timestamp_ms >= ?")
            params.append(int(start_time_ms))
        if end_time_ms is not None and end_time_ms > 0:
            clauses.append("timestamp_ms <= ?")
            params.append(int(end_time_ms))
        where_sql = " AND ".join(clauses)
        async with self.connection.execute(
            f"""
            SELECT * FROM (
                SELECT event_id, instrument_id, symbol, provider, product_type,
                       event_kind, side, pending_action, price, quantity,
                       previous_quantity, timestamp_ms, threshold_mode, threshold_value,
                       baseline_value, relative_ratio, event_source, provenance
                FROM large_order_events
                WHERE {where_sql}
                ORDER BY timestamp_ms DESC
                LIMIT ?
            ) ORDER BY timestamp_ms ASC;
            """,
            (*params, safe_limit),
        ) as cur:
            rows = await cur.fetchall()
        return [
            {
                "eventId": r["event_id"],
                "instrumentId": r["instrument_id"],
                "symbol": r["symbol"],
                "provider": r["provider"],
                "productType": r["product_type"],
                "eventKind": r["event_kind"],
                "side": r["side"],
                "pendingAction": r["pending_action"],
                "price": float(r["price"]),
                "quantity": float(r["quantity"]),
                "previousQuantity": float(r["previous_quantity"]) if r["previous_quantity"] is not None else None,
                "timestampMs": int(r["timestamp_ms"]),
                "thresholdMode": r["threshold_mode"],
                "thresholdValue": float(r["threshold_value"]),
                "baselineValue": float(r["baseline_value"]) if r["baseline_value"] is not None else None,
                "relativeRatio": float(r["relative_ratio"]) if r["relative_ratio"] is not None else None,
                "eventSource": r["event_source"],
                "provenance": r["provenance"],
            }
            for r in rows
        ]

    async def prune_expired_large_order_events(
        self,
        *,
        retention_hours: int = LARGE_ORDER_RETENTION_HOURS,
        max_per_instrument: int = LARGE_ORDER_MAX_EVENTS_PER_INSTRUMENT,
        now_ms: int | None = None,
        instrument_id: str | None = None,
    ) -> dict[str, int]:
        safe_hours = max(1, int(retention_hours))
        ref_ms = int(now_ms) if now_ms is not None else int(datetime.now(timezone.utc).timestamp() * 1000)
        cutoff_ms = ref_ms - safe_hours * 3_600_000
        pruned_age = 0
        pruned_cap = 0
        async with self._db_lock:
            if instrument_id:
                inst = instrument_id.strip().upper()
                c1 = await self.connection.execute(
                    "DELETE FROM large_order_events WHERE instrument_id = ? AND timestamp_ms < ?;",
                    (inst, cutoff_ms),
                )
                pruned_age = max(0, int(c1.rowcount or 0))
                c2 = await self.connection.execute(
                    """
                    DELETE FROM large_order_events
                    WHERE instrument_id = ?
                      AND event_id NOT IN (
                          SELECT event_id FROM large_order_events
                          WHERE instrument_id = ?
                          ORDER BY timestamp_ms DESC
                          LIMIT ?
                      );
                    """,
                    (inst, inst, max(100, int(max_per_instrument))),
                )
                pruned_cap = max(0, int(c2.rowcount or 0))
            else:
                c1 = await self.connection.execute(
                    "DELETE FROM large_order_events WHERE timestamp_ms < ?;",
                    (cutoff_ms,),
                )
                pruned_age = max(0, int(c1.rowcount or 0))
            await self.connection.commit()
        return {"prunedByAge": pruned_age, "prunedByCap": pruned_cap}

    async def upsert_candle_trade_counts(
        self,
        counts: list[tuple[str, str, int, int, int, int]],
    ) -> int:
        """Persist exact `(instrument_id, timeframe, candle_open_ms, buy_trade_count, sell_trade_count, updated_at_ms)`."""
        if not counts:
            return 0
        async with self._db_lock:
            await self.connection.executemany(
                """
                INSERT INTO candle_trade_counts (
                    instrument_id, timeframe, candle_open_ms,
                    buy_trade_count, sell_trade_count, updated_at_ms
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(instrument_id, timeframe, candle_open_ms) DO UPDATE SET
                    buy_trade_count = MAX(candle_trade_counts.buy_trade_count, excluded.buy_trade_count),
                    sell_trade_count = MAX(candle_trade_counts.sell_trade_count, excluded.sell_trade_count),
                    updated_at_ms = MAX(candle_trade_counts.updated_at_ms, excluded.updated_at_ms);
                """,
                counts,
            )
            await self.connection.commit()
        return len(counts)

    async def query_candle_trade_counts(
        self,
        *,
        instrument_id: str,
        timeframe: str,
        candle_open_times: list[int] | None = None,
    ) -> dict[int, tuple[int, int]]:
        inst = instrument_id.strip().upper()
        if candle_open_times is not None and len(candle_open_times) == 0:
            return {}
        if candle_open_times is not None:
            placeholders = ", ".join("?" for _ in candle_open_times)
            sql = (
                f"SELECT candle_open_ms, buy_trade_count, sell_trade_count "
                f"FROM candle_trade_counts WHERE instrument_id = ? AND timeframe = ? "
                f"AND candle_open_ms IN ({placeholders});"
            )
            params: tuple[Any, ...] = (inst, timeframe, *[int(t) for t in candle_open_times])
        else:
            sql = (
                "SELECT candle_open_ms, buy_trade_count, sell_trade_count "
                "FROM candle_trade_counts WHERE instrument_id = ? AND timeframe = ? "
                "ORDER BY candle_open_ms DESC LIMIT 2000;"
            )
            params = (inst, timeframe)
        async with self.connection.execute(sql, params) as cur:
            rows = await cur.fetchall()
        return {
            int(r["candle_open_ms"]): (int(r["buy_trade_count"]), int(r["sell_trade_count"]))
            for r in rows
        }
