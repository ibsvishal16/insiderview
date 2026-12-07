# INSIDERVIEW DESKTOP — PHASE 2, WAVE 3: PHASE A FINAL RUNTIME VERDICT

**Verification Target:** Rebuilt Windows Desktop Package ([`Insiderview Desktop.exe`](file:///E:/Insiderview-Desktop/release/win-unpacked/Insiderview%20Desktop.exe))  
**Overall Project Baseline:** **46% — FROZEN**  
**Phase A Runtime Verdict:** **PASS — APPROVED FOR PHASE B GATING (Pending Project-Owner Sign-Off)**

---

## 1. Verdict Basis & Acceptance Summary

All Phase A reliability fixes and the Mandatory Instrument Scope Lock passed packaged EXE runtime verification in strict READ-ONLY mode (`0` source/schema/config edits, production database untouched):

1. **Startup, Lifecycle & Error Boundary (`PASS`):** Cold startup settled to `CONNECTED` in `6.30s–6.34s` (`284` active instruments on clean boot), `2/2` open/close cycles exited with `cleanExitCode: 0` and `leakedChildBackendPids: []`, window resize/maximize/minimize worked cleanly, and zero Recovery Mode (`hasRecovery: false`) or renderer runtime exceptions (`runtimeExceptions: []`) occurred across 4 isolated EXE test runs.
2. **Real Unexpected Crash Auto-Recovery (`PASS`):** Terminating child `insiderview-backend.exe` (`PID 3992`) inside live `Sandbox 1` triggered Electron supervisor crash recovery, respawning `PID 11796` and restoring `CONNECTED` within **`2,691.2 ms`** with UI intact (`hasRecovery: false`).
3. **Mandatory Instrument Scope Lock (`PASS`):** Both clean EXE runs (before & after live `/instruments/refresh`) and cloned `1.54 GiB` DB startup converged on **`284` active instruments** (`Exness=32`, `Binance Spot=23`, `Binance Futures/Options=0`, `Deribit Futures=2`, `Deribit Options=23` (`shortfall=0`, `0` duplicates), `FYERS Stocks=50 NIFTY 50`, `FYERS Index=1`, `FYERS Futures=153`).
4. **Live Public Exchange Runtime (`PASS` for Binance Spot & Deribit Futures; `AUTH-GATED` for Exness/FYERS):**
   - `BINANCE:SPOT:BTCUSDT` streamed **`552` real WS frames** in 3.5s (`0` drops), `20` REST candles, and `SYNCHRONIZED` orderbook.
   - `DERIBIT:FUTURES:BTC-PERPETUAL` returned `10` candles, `SYNCHRONIZED` orderbook, and `10` live Time & Sales trades tagged `source: "DERIBIT_FUTURES_REST"`.
   - Authenticated **Exness** & **FYERS** live ticks could not run in unauthenticated sandboxes (`NOT VERIFIED LIVE`; verified in controlled pytest harnesses).
5. **Multi-Chart & Cache Depth (`PASS`):** Live packaged UI switched `1x` (`7` canvases) -> `2h` (`14`) -> `4x` (`28`) -> `1x`; `SecondaryChartSlot` quick-TF (`4h`) updated Slot `#2` independently (`#2BTCUSDT15m` -> `#2BTCUSDT4h`); `150` vs `350` candle requests returned exact depth (`150`, `350`, `hasMore150: true`); controlled backend (`17/17`) and frontend (`22/22`) suites passed during verification.

---

## 2. Explicit Caveats & Non-Blocking Items Logged Before Phase B

- **No Blocking / HIGH Runtime Defects (`0` Blockers, `0` High).**
- **1 MEDIUM Scope Boundary (`OBS-A-01`):** Backend L2/T&S endpoints (`orderbook.get`, `timesales.get`) return `UNAVAILABLE` / `0` for `DERIBIT:OPTIONS` (OptionChain & client `fetchDeribitOptionCandles` handle Options today; backend Options L2/streaming awaits Phase B–D if required).
- **2 LOW Observations (`OBS-A-02`, `OBS-A-03`):** `instruments:list` IPC drops `'COINDCX'` to `undefined` returning all `284` permitted active rows (`0` CoinDCX present); async `_bg_discovery()` reports `261` on earliest `/health` poll before adding `23` options (`284`); scheduled `90`-day candle retention pruned `141` >90d expired rows `10s` after boot on cloned `1.54 GiB` DB.

**Next Action:** **STOP HERE** as instructed — **Phase B–E implementation has NOT started**. Awaiting project-owner approval to either remediate `OBS-A-01`/`02`/`03` or proceed to **Phase B (Central Subscription & Consumer Lease Manager)**.
