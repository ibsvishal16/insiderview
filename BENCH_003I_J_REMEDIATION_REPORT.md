# BENCH-003I-J — G Audit Remediation Report

**Scope:** Source remediation of the defects identified in the independent BENCH-003I-G audit.  
**Baseline identity:** Current untracked working-tree source files whose SHA-256 values matched the G source intake report. This establishes the intake snapshot only; Git history does not establish G ancestry.  
**Benchmark authorization:** None. Remediation does not authorize a benchmark or imply certification readiness.  
**Master progress:** 46%, locked and unchanged.

## 1. Files changed

| File | Change | Before SHA-256 | After SHA-256 |
|---|---|---|---|
| `scripts/benchmark_b05_production_orderbook.mjs` | Remediated process isolation, OrderBook checks, scenarios C/G, dry-run boundary, official window accounting, cleanup result propagation, and revision labels. | `a564d67aca8b4ff5ff28a43cce3ace43573fbb7cbd63f81b398b708b8527d7ce` | `aaa45e141e1ecaf6025f101fa0ad54d7a4347998a3ebfdce0fe1a9da9f713952` |
| `scripts/test_b05_corrected_harness.mjs` | Removed fabricated C/G engine simulations; added isolated validation and source-structure assertions. Removed its native sampler process startup. | `11190b898f38e9c6ac5c2345689d80f2618f7074657c9f4dd76036563c38f303` | `f9b0b2aa92ef1aff98d90f07ade71960368ff414aa27da4394ab20c46433b302` |
| `scripts/native_process_sampler.py` | Added explicit Toolhelp enumeration completion and host CPU delta validation. | `341125f7641989a53fbaadf6328a6c12b339600e74af803a08bebd1499fe62e` | `2bf45754e40146eadff68a088a36df26a5ab5a8427aea3a69ed91648261b7f41` |
| `scripts/b05_source_validation.py` | New pure validation functions for process snapshots and host CPU deltas. | Not present | `2249771476503c055d06bb41ec8c2665e1896b92bca1bdd056cf8a71c80dc8a5` |
| `scripts/test_b05_source_validation.py` | New pure unit tests; does not import or start the Win32 sampler. | Not present | `ee00a4d4fbd1dc10cb06fd0590633dc09ffa606c9671acde353ddbdf12c754cd` |
| `BENCH_003I_J_REMEDIATION_REPORT.md` | New report; the prior G report and source evidence were retained. | Not present | Self-hash omitted; available from the final workspace integrity check. |

The three baseline hashes above match the G intake manifest. All target files were already untracked when remediation began. The repository contains no tracked revision evidence for these files; no G ancestry claim is made.

## 2. Defect status

| Defect | Status | Source remediation and evidence |
|---|---|---|
| **G01 — Process enumeration** | **PASS — isolated source checks** | Toolhelp enumeration now distinguishes `ERROR_NO_MORE_FILES` from enumeration errors, validates complete nonempty snapshots and root PID presence, and returns `enumerationComplete`. The harness strictly parses tasklist CSV and cross-checks its Electron PID set against the native snapshot. Pure tests cover partial snapshots, missing root, duplicate PID, malformed/truncated tasklist, and contradictory source results. Actual Win32 enumeration was not run. |
| **G02 — Host CPU counters** | **PASS — isolated arithmetic tests** | Pure helper rejects non-monotonic deltas, zero/negative total time, negative busy time, and busy greater than total; invalid samples remain unavailable and carry an error. `HOST_SYSTEM_WIDE` scope is retained. The 15% threshold is unchanged; its policy approval is still not established by this task. The Win32 API was not sampled. |
| **G03 — Depth and virtualization** | **PASS — helper and gate tests** | Bids and asks require 50 finite positive price/quantity levels each. Virtualization requires a bounded DOM and positive spacer heights matching omitted rows at the configured 22px row height, independently for bids and asks. Tests cover valid geometry, missing/zero/wrong-sized spacers, and invalid numeric values. No live DOM was inspected. |
| **G04 — Gap preservation and recovery** | **PARTIAL — source assertions only** | Scenario C captures the complete pre-gap OrderBook state, dispatches through `dispatchStreamEvent`, checks stale status and gap reason, verifies preserved state, then ties recovery to the subsequent valid recovery snapshot. Tests inspect that implementation and reject the prior fabricated engine simulation. The production path was not executed, so runtime engine behavior remains unverified. |
| **G05 — Crossed-book preservation** | **PARTIAL — source assertions only** | Scenario G captures complete OrderBook state, unrelated store state, and rendered rows; it dispatches a crossed update through the production stream path and requires the valid book/store/UI state to remain intact. Tests inspect these assertions and reject the previous simulated result. Runtime engine behavior remains unverified. |
| **G06 — Lifecycle-only dry-run** | **PASS — source-order assertion** | Dry-run exits after startup/readiness, isolated database, sampler readiness, and process isolation checks. The branch precedes OrderBook seeding, chart timers, harness installation, warm-up, timing capture, and workload dispatch. A test asserts this ordering. Dry-run was not launched. |
| **G07 — Official duration integrity** | **PASS — isolated dispatch-window tests** | Official mode rejects `--quick`; the 60-second window is defined as 1,500 successful dispatch calls with monotonic timestamps in `[0, 60000ms)`, scheduled at 25Hz, stopping on event count. A distinct duration stop fails acceptance. Existing span and frequency tolerances were preserved. Pure stop-decision and window validation tests cover success and failure cases. No timed workload ran. |
| **G08 — Cleanup propagation** | **PARTIAL — isolated helper and source checks** | Cleanup now records CDP/sampler failures, includes the sampler PID in termination/survivor checks, retains process/CDP/sampler handles for signals, and prevents a passing verdict on incomplete cleanup. Failure artifacts and manifests are updated after teardown. Tests cover clean cleanup, survivor, CDP timeout, sampler stop timeout, and verdict rejection; signal-handler wiring is source-checked, not signal-executed. OS process teardown was not run. |

## 3. Test results

- `node --check scripts/benchmark_b05_production_orderbook.mjs` — passed.
- `node --check scripts/test_b05_corrected_harness.mjs` — passed.
- `node scripts/test_b05_corrected_harness.mjs` — **42 passed, 0 failed**.
- `python -B -m unittest discover -s scripts -p test_b05_source_validation.py` — **8 passed**.
- Build/type-check: not run; the edits are confined to benchmark scripts, pure validation helpers, tests, and this report.

The C/G tests are static source assertions, not production integration evidence. The pure Python tests validate helper logic but do not invoke Win32 APIs.

## 4. Policy and provenance

No CPU threshold was changed. The harness still contains the 15.0% host-settle threshold found in the intake snapshot; this remediation does not approve that policy change. The source file labels now identify BENCH-003I-J and state that prior revision ancestry is unverified.

The master progress tracker remains unchanged at **46% locked**. No previous report or evidence bundle was overwritten or removed.

## 5. Execution and working-tree status

Confirmed: **no benchmark, official run, quick run, dry-run, Electron launch, backend/sidecar startup, live market stream, or synthetic performance workload was executed.** The Node tests used mocks and a temporary directory cleanup case; the Python tests exercised only pure functions. No build or type-check was run.

Git reports the repository snapshot as untracked (`??`), including the audited inputs and the remediation files. No tracked files were modified. The broader workspace already contained many unrelated untracked artifacts; none were staged, deleted, or rewritten. The locked tracker was not changed.

## 6. Remaining limitations

Independent runtime validation is still required for Scenario C/G against the actual application processing path, native Win32 process enumeration, and OS cleanup behavior. Those checks are outside the authorized execution scope here. This report does not authorize those runs or declare BENCH-003I certified.
