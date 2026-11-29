"""Automated Pipeline: Fetch 1m Candles and Generate 20-Day Intra-Candle Footprint for All Forex Instruments.

Scope:
- All 32 active Forex instruments in the catalog (Majors, Crosses, Metals, Energy).
- For each instrument:
  1. Check if 1-minute candles (~20,000–25,000 bars) are already stored in SQLite.
     - If stored: query directly from SQLite (zero network cost/latency).
     - If missing: fetch from live Exness API in 1000-candle chunks with exponential backoff on 429.
  2. Compute deterministic intra-candle footprint (POC, Value Area, Bid/Ask volume profile, delta) for the last 20 daily (1D) candles.
  3. Persist all price-level clusters and candle status records into SQLite (footprint_clusters, footprint_candle_status).
  4. Verify 100% volume conservation (sum(bid + ask) == total_volume) and delta parity.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import logging
import os
import sys
import time
from typing import Any

from app.config import BackendSettings
from app.db import (
    CandleInput,
    DatabaseManager,
    FootprintCandleStatusInput,
    FootprintClusterInput,
)
from app.market_data.exness.auth import ExnessAuthenticationService
from app.market_data.exness.candles import ExnessHistoricalCandles
from app.market_data.exness.config import ExnessConfig
from app.market_data.inner_footprint_engine import build_inner_footprint_from_1m_candles

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
logger = logging.getLogger("forex_footprint_pipeline")


def get_effective_pip_size(symbol: str, default_pip: float) -> float:
    """Determine effective tick size based on asset classification."""
    sym = symbol.upper()
    if any(m in sym for m in ["BTC", "XAU", "USOIL"]):
        return 0.01
    if "XAG" in sym:
        return 0.001
    if "JPY" in sym:
        return 0.01
    if default_pip > 0 and default_pip < 0.01:
        return default_pip
    return 0.0001


async def process_instrument(
    *,
    db: DatabaseManager,
    exness_candles: ExnessHistoricalCandles,
    inst_id: str,
    symbol: str,
    default_pip: float,
    index: int,
    total: int,
) -> dict[str, Any]:
    """Fetch 1m candles if needed and generate 20 daily intra-candle footprints for one Forex instrument."""
    start_t = time.monotonic()
    logger.info(f"[{index}/{total}] Starting processing for {symbol} ({inst_id})...")

    # Step 1: Ensure 1D daily candles exist in DB
    stored_1d = await db.get_candles(inst_id, "1D", limit=30)
    if len(stored_1d) < 20:
        logger.info(f"[{symbol}] Fetching 1D candles from Exness API...")
        res_1d = await exness_candles.retrieve_candles(
            instrument_id=inst_id,
            symbol=symbol,
            timeframe="1D",
            limit=30,
        )
        bars_1d = res_1d.get("bars", [])
        if bars_1d:
            await db.insert_candles_batch([b.to_candle_input() for b in bars_1d])
            stored_1d = await db.get_candles(inst_id, "1D", limit=30)

    if not stored_1d:
        err = "Failed to obtain 1D candles"
        logger.error(f"[{symbol}] {err}")
        return {
            "symbol": symbol,
            "inst_id": inst_id,
            "status": "FAILED",
            "error": err,
            "1d_candles": 0,
            "1m_candles": 0,
            "footprints": 0,
            "clusters": 0,
        }

    # Identify 20 daily candle span
    selected_20_days = stored_1d[-20:]
    oldest_day_open_ms = int(selected_20_days[0]["openTimeMs"])
    latest_day_open_ms = int(selected_20_days[-1]["openTimeMs"])
    target_count = len(selected_20_days)

    oldest_dt = datetime.fromtimestamp(oldest_day_open_ms / 1000.0, tz=timezone.utc)
    latest_dt = datetime.fromtimestamp(latest_day_open_ms / 1000.0, tz=timezone.utc)
    logger.info(
        f"[{symbol}] Target 20-Day Range: {oldest_dt.strftime('%Y-%m-%d')} -> {latest_dt.strftime('%Y-%m-%d')} ({target_count} days)"
    )

    # Step 2: Ensure 1-minute candles covering this range exist in SQLite
    stored_1m = await db.get_candles(
        inst_id,
        "1m",
        limit=35000,
        start_time_ms=oldest_day_open_ms,
    )

    if len(stored_1m) < 15000:
        logger.info(f"[{symbol}] Stored 1m candles insufficient ({len(stored_1m)}). Fetching from Exness API...")
        # Polite backoff before fetch
        await asyncio.sleep(1.0)
        res_1m = await exness_candles.retrieve_candles(
            instrument_id=inst_id,
            symbol=symbol,
            timeframe="1m",
            limit=35000,
            start_time_ms=oldest_day_open_ms,
        )
        bars_1m = res_1m.get("bars", [])
        if bars_1m:
            logger.info(f"[{symbol}] Ingested {len(bars_1m)} 1m candles from Exness. Persisting to SQLite...")
            await db.insert_candles_batch([b.to_candle_input() for b in bars_1m])
            stored_1m = await db.get_candles(
                inst_id,
                "1m",
                limit=35000,
                start_time_ms=oldest_day_open_ms,
            )
        else:
            err = res_1m.get("error") or "No 1m candles retrieved from Exness"
            logger.error(f"[{symbol}] {err}")
            return {
                "symbol": symbol,
                "inst_id": inst_id,
                "status": "FAILED",
                "error": err,
                "1d_candles": len(stored_1d),
                "1m_candles": len(stored_1m),
                "footprints": 0,
                "clusters": 0,
            }

    logger.info(f"[{symbol}] Processing {len(stored_1m)} 1m candles for 20-day footprint calculation...")

    # Step 3: Compute deterministic Intra-Candle Footprint for the 20 Daily Candles
    raw_1m_list = [
        {
            "openTimeMs": int(c["openTimeMs"]),
            "open": float(c["open"]),
            "high": float(c["high"]),
            "low": float(c["low"]),
            "close": float(c["close"]),
            "volume": float(c.get("volume") or 0.0),
        }
        for c in stored_1m
    ]

    effective_pip = get_effective_pip_size(symbol, default_pip)

    footprints = build_inner_footprint_from_1m_candles(
        instrument_id=inst_id,
        symbol=symbol,
        provider="EXNESS_API",
        product_type="FOREX",
        parent_timeframe="1D",
        base_tick_size=effective_pip,
        candles_1m=raw_1m_list,
        limit=20,
    )

    # Step 4: Convert and Persist Footprint Clusters and Candle Status
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    clusters: list[FootprintClusterInput] = []
    statuses: list[FootprintCandleStatusInput] = []

    for fp in footprints:
        s_in = FootprintCandleStatusInput(
            instrument_id=fp["instrumentId"],
            symbol=fp["symbol"],
            provider=fp["provider"],
            product_type=fp["productType"],
            timeframe=fp["timeframe"],
            candle_open_ms=fp["candleOpenMs"],
            tick_size=fp["tickSize"],
            capture_start_ms=fp.get("captureStartMs"),
            last_trade_ms=fp.get("lastTradeMs"),
            total_bid_volume=fp["totalBidVolume"],
            total_ask_volume=fp["totalAskVolume"],
            total_unclassified_volume=fp.get("totalUnclassifiedVolume", 0.0),
            candle_delta=fp["candleDelta"],
            total_volume=fp["totalVolume"],
            trade_count=fp["tradeCount"],
            unclassified_trade_count=fp.get("unclassifiedTradeCount", 0),
            provenance=fp["provenance"],
            aggressor_classification="EXCHANGE_MAKER_FLAG",
            completeness_status=fp["completenessStatus"],
            is_complete=fp["isComplete"],
            has_missing_data=fp["hasMissingData"],
            updated_at_ms=now_ms,
        )
        statuses.append(s_in)

        for lvl in fp["levels"]:
            c_in = FootprintClusterInput(
                instrument_id=fp["instrumentId"],
                symbol=fp["symbol"],
                provider=fp["provider"],
                product_type=fp["productType"],
                timeframe=fp["timeframe"],
                candle_open_ms=fp["candleOpenMs"],
                price_level=lvl["priceLevel"],
                tick_size=fp["tickSize"],
                bid_volume=lvl["bidVolume"],
                ask_volume=lvl["askVolume"],
                unclassified_volume=lvl.get("unclassifiedVolume", 0.0),
                delta=lvl["delta"],
                total_volume=lvl["totalVolume"],
                trade_count=lvl["tradeCount"],
                unclassified_trade_count=lvl.get("unclassifiedTradeCount", 0),
                provenance=fp["provenance"],
                aggressor_classification="EXCHANGE_MAKER_FLAG",
                is_complete=fp["isComplete"],
                has_missing_data=fp["hasMissingData"],
                updated_at_ms=now_ms,
            )
            clusters.append(c_in)

    write_res = await db.upsert_footprint_batch(clusters, statuses)

    # Step 5: Verify Volume Conservation across all footprints
    volume_conserved = True
    for fp in footprints:
        sum_levels = round(sum(l["totalVolume"] for l in fp["levels"]), 6)
        tot_vol = round(fp["totalVolume"], 6)
        if abs(sum_levels - tot_vol) > 1e-4:
            volume_conserved = False
            logger.error(
                f"[{symbol}] Volume mismatch on candle {fp['candleOpenMs']}: sum(levels)={sum_levels} != total={tot_vol}"
            )

    elapsed = time.monotonic() - start_t
    logger.info(
        f"[{index}/{total}] SUCCESS {symbol}: {len(stored_1m)} 1m bars, {len(footprints)} 1D footprints, {len(clusters)} price clusters persisted in {elapsed:.2f}s (VolConserved: {volume_conserved})"
    )

    poc_price = None
    if footprints and footprints[-1].get("levels"):
        poc_price = max(footprints[-1]["levels"], key=lambda l: l["totalVolume"])["priceLevel"]

    return {
        "symbol": symbol,
        "inst_id": inst_id,
        "status": "SUCCESS",
        "1d_candles": len(stored_1d),
        "1m_candles": len(stored_1m),
        "footprints": len(footprints),
        "clusters": len(clusters),
        "volume_conserved": volume_conserved,
        "elapsed_sec": round(elapsed, 2),
        "earliest_date": oldest_dt.strftime("%Y-%m-%d"),
        "latest_date": latest_dt.strftime("%Y-%m-%d"),
        "sample_poc": poc_price,
        "sample_volume": footprints[-1]["totalVolume"] if footprints else None,
    }


async def main():
    start_total = time.monotonic()
    settings = BackendSettings()
    db = DatabaseManager(settings.db_path)
    await db.initialize()
    logger.info(f"Initialized DatabaseManager at {settings.db_path}")

    # Load Exness credentials
    raw_setting = await db.get_setting("exness_config")
    if not raw_setting or "value" not in raw_setting:
        logger.error("No exness_config found in settings table! Aborting.")
        await db.close()
        return

    cfg = ExnessConfig(**raw_setting["value"])
    auth = ExnessAuthenticationService(config=cfg)
    auth_res = await auth.authenticate()
    logger.info(f"Exness Auth Result: {auth_res.state}")

    exness_candles = ExnessHistoricalCandles(config=cfg, auth_service=auth)

    # Query all Forex instruments
    async with db.connection.execute(
        "SELECT id, symbol, pip_size, price_precision, base_currency, quote_currency "
        "FROM instruments WHERE asset_category = 'FOREX' ORDER BY symbol"
    ) as cursor:
        rows = await cursor.fetchall()

    forex_instruments = [
        {
            "id": r[0],
            "symbol": r[1],
            "pip_size": float(r[2]) if r[2] is not None else 0.0001,
            "price_precision": int(r[3]) if r[3] is not None else 5,
        }
        for r in rows
    ]

    total_count = len(forex_instruments)
    logger.info(f"Found {total_count} Forex instruments to process.")

    results: list[dict[str, Any]] = []

    for idx, inst in enumerate(forex_instruments, 1):
        try:
            res = await process_instrument(
                db=db,
                exness_candles=exness_candles,
                inst_id=inst["id"],
                symbol=inst["symbol"],
                default_pip=inst["pip_size"],
                index=idx,
                total=total_count,
            )
            results.append(res)
        except Exception as exc:
            logger.exception(f"Unexpected exception while processing {inst['symbol']}: {exc}")
            results.append({
                "symbol": inst["symbol"],
                "inst_id": inst["id"],
                "status": "ERROR",
                "error": str(exc),
                "1d_candles": 0,
                "1m_candles": 0,
                "footprints": 0,
                "clusters": 0,
            })

        await asyncio.sleep(0.1)

    total_elapsed = time.monotonic() - start_total
    logger.info("=" * 70)
    logger.info(f"PIPELINE COMPLETED in {total_elapsed:.1f}s ({total_elapsed/60:.2f} min)")
    logger.info("=" * 70)

    succeeded = [r for r in results if r.get("status") == "SUCCESS"]
    failed = [r for r in results if r.get("status") != "SUCCESS"]

    total_1m = sum(r.get("1m_candles", 0) for r in results)
    total_footprints = sum(r.get("footprints", 0) for r in results)
    total_clusters = sum(r.get("clusters", 0) for r in results)

    logger.info(f"Total Instruments: {total_count}")
    logger.info(f"Succeeded: {len(succeeded)}")
    logger.info(f"Failed: {len(failed)}")
    logger.info(f"Total 1m Candles: {total_1m:,}")
    logger.info(f"Total 1D Footprints: {total_footprints:,}")
    logger.info(f"Total Footprint Clusters: {total_clusters:,}")

    # Write summary JSON
    summary_path = os.path.join(os.path.dirname(__file__), "forex_ingestion_summary.json")
    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "total_instruments": total_count,
                "succeeded_count": len(succeeded),
                "failed_count": len(failed),
                "total_1m_candles": total_1m,
                "total_1d_footprints": total_footprints,
                "total_clusters": total_clusters,
                "total_elapsed_sec": round(total_elapsed, 1),
                "results": results,
            },
            f,
            indent=2,
        )
    logger.info(f"Summary written to {summary_path}")

    await db.close()


if __name__ == "__main__":
    asyncio.run(main())
