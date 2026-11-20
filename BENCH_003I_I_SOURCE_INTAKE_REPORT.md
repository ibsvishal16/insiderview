# BENCH-003I-I — SOURCE INTAKE & INDEPENDENT CODE AUDIT PREPARATION REPORT

**Date:** 2026-11-20  
**Phase:** BENCH-003I-I (Evidence Transfer & Independent Audit Intake)  
**Status:** EVIDENCE TRANSFER COMPLETE — READY FOR INDEPENDENT AUDIT  
**Master Progress:** **46% (STRICTLY LOCKED)**  
**Execution Status:** ZERO EXECUTION / NO PROCESSES SPAWNED  

---

## 1. Executive Summary

This document establishes the official cryptographic intake and evidence transfer manifest for the **BENCH-003I-G** remediated benchmark harness. All four core artifacts have been verified in place within the working tree and staged into the artifact repository for independent code inspection.

Strict adherence to execution prohibitions has been maintained:
- **No benchmark runs:** Neither `--official`, `--dry-run`, nor `--quick` was invoked.
- **No test execution:** Unit/integration test scripts were not executed during this intake phase.
- **No process launches:** Neither Electron nor the Python backend sidecar was spawned.
- **No production modifications:** Files in `src/`, `electron/`, and `backend/` remain untouched.
- **Zero code mutations:** Working tree files are identical bit-for-bit to the BENCH-003I-H export bundle.

---

## 2. Cryptographic Manifest & File Integrity

All four intake files have been independently hashed and verified using SHA-256. The file sizes, line counts (measured via standard CRLF line-feed accounting), and cryptographic hashes match the **BENCH-003I-H** export manifest exactly.

| Working-Tree Path | Bytes | Lines | SHA-256 Checksum | Git Status | Intake Link |
| :--- | :---: | :---: | :--- | :---: | :--- |
| `scripts/benchmark_b05_production_orderbook.mjs` | 118,873 | 2,633 | `a564d67aca8b4ff5ff28a43cce3ace43573fbb7cbd63f81b398b708b8527d7ce` | Untracked (`??`) | [benchmark_b05_production_orderbook.mjs](file:///e:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) |
| `scripts/test_b05_corrected_harness.mjs` | 36,788 | 843 | `11190b898f38e9c6ac5c2345689d80f2618f7074657c9f4dd76036563c38f303` | Untracked (`??`) | [test_b05_corrected_harness.mjs](file:///e:/Insiderview-Desktop/scripts/test_b05_corrected_harness.mjs) |
| `scripts/native_process_sampler.py` | 17,737 | 461 | `341125f7641989a53fbaaddf6328a6c12b339600e74af803a08bebd1499fe62e` | Untracked (`??`) | [native_process_sampler.py](file:///e:/Insiderview-Desktop/scripts/native_process_sampler.py) |
| `BENCH_003I_G_SOURCE_REMEDIATION_REPORT.md` | 25,690 | 439 | `4ac6981b2955dceb89ea3043c69cd9c9cc979136d99c07af732f0ef54ed0266f` | Untracked (`??`) | [BENCH_003I_G_SOURCE_REMEDIATION_REPORT.md](file:///e:/Insiderview-Desktop/BENCH_003I_G_SOURCE_REMEDIATION_REPORT.md) |

### Standalone Staged Copies in Artifact Repository
Direct access copies staged for review without workspace dependencies:
- [Staged benchmark_b05_production_orderbook.mjs](file:///C:/Users/ibsvi/.gemini/antigravity/brain/24de8dea-eef5-4e7f-b540-27526adcd939/audit_intake/benchmark_b05_production_orderbook.mjs)
- [Staged test_b05_corrected_harness.mjs](file:///C:/Users/ibsvi/.gemini/antigravity/brain/24de8dea-eef5-4e7f-b540-27526adcd939/audit_intake/test_b05_corrected_harness.mjs)
- [Staged native_process_sampler.py](file:///C:/Users/ibsvi/.gemini/antigravity/brain/24de8dea-eef5-4e7f-b540-27526adcd939/audit_intake/native_process_sampler.py)
- [Staged BENCH_003I_G_SOURCE_REMEDIATION_REPORT.md](file:///C:/Users/ibsvi/.gemini/antigravity/brain/24de8dea-eef5-4e7f-b540-27526adcd939/audit_intake/BENCH_003I_G_SOURCE_REMEDIATION_REPORT.md)
- [Source Evidence Zip Bundle](file:///C:/Users/ibsvi/.gemini/antigravity/brain/24de8dea-eef5-4e7f-b540-27526adcd939/BENCH_003I_H_SOURCE_EVIDENCE_BUNDLE.zip) (51,997 bytes, SHA-256: `b6eedc034941b057c9af3bec9ff4699465331b25c5ca1e727a64db85c286a503`)

---

## 3. Host-Settle Threshold Disclosure & Architectural Distinction

### Current Configuration
- **File:** [benchmark_b05_production_orderbook.mjs](file:///e:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs#L849)
- **Line 849:** `if (meanHostCpuPct >= 15.0)`
- **Configured Threshold:** **15.0%** host background CPU ceiling across preflight settle samples.

### Technical & Architectural Discrepancy Analysis

> [!WARNING]
> **Pending Independent Audit Status:**
> The 15.0% host-settle threshold is documented here as implemented during BENCH-003I-G. It has **NOT** been declared approved or accepted by the independent auditor and remains **EXPLICITLY PENDING INDEPENDENT REVIEW**.

#### 1. Difference from BENCH-003I-E Claim
- In the **BENCH-003I-E** report, the host-settle preflight gate was reported against an apparent **5.0%** threshold.
- **Architectural Defect (DEF-F02) in BENCH-003I-E:** In BENCH-003I-E, the sampler requested CPU utilization specifically for `mainPid` using `TotalProcessorTime` deltas. It measured only the *idle benchmark runner process*, not host-wide background activity. Applying a 5.0% ceiling to a quiescent single process was trivial, but structurally invalid as a host isolation check.

#### 2. Root Cause of 15.0% in Remediated Harness (BENCH-003I-G)
- Under **BENCH-003I-G (DEF-F02 remediation)**, host settle was re-engineered to query the Win32 OS-level API:
  ```c
  kernel32.GetSystemTimes(&idleTime, &kernelTime, &userTime)
  ```
  via `scripts/native_process_sampler.py` (`HOST_SYSTEM_WIDE` target).
- This samples aggregate CPU utilization across **all CPU cores and all background host processes** (Windows Defender, OS kernel interrupts, system services, IDE background indexing).
- On standard multi-core Windows 11 developer workstations, background OS jitter typically fluctuates between 3.0% and 10.0% total system utilization. Setting a rigid 5.0% ceiling on entire-system CPU would induce non-deterministic preflight aborts when unrelated background services execute routine maintenance.
- Setting the threshold at 15.0% guarantees that $\ge 85.0\%$ of aggregate multi-core CPU capacity is idle and available before benchmark initiation.

#### 3. Formal Audit Status
Execution of official benchmarks remains gated on auditor review. If the auditor specifies a different threshold (e.g., 5.0%, 10.0%, or dynamic multi-stage baseline), the parameter will be adjusted only upon written authorization.

---

## 4. Remediation Scope Verification (DEF-F01 through DEF-F08)

The table below confirms the exact source locations in [benchmark_b05_production_orderbook.mjs](file:///e:/Insiderview-Desktop/scripts/benchmark_b05_production_orderbook.mjs) where the BENCH-003I-G remediations reside:

| Defect ID | Description | Source File Location | Verification Summary |
| :--- | :--- | :--- | :--- |
| **DEF-F01** | Process Isolation Gate Fail-Closed | Lines 878–926 | Strict try/catch fail-closed; empty process list or any command failure throws `GATE_FAIL_CLOSED` |
| **DEF-F02** | Host-Settle Measures System-Wide CPU | Lines 821–854 | Invokes `native_process_sampler.py --host-settle` sampling `GetSystemTimes` |
| **DEF-F03** | Virtualization Independent Conjunction | Lines 1238–1271 | Asserts BOTH `hasSpacers === true` AND `mountedDomRows < totalMarketDepth` independently |
| **DEF-F04** | Scenario C Engine-Level Gap Detection | Lines 1421–1464 | Inspects production `OrderBookEngine.getStats().sequenceGapsDetected` directly |
| **DEF-F05** | Scenario G Crossed-Book Rejection | Lines 1603–1649 | Enforces `crossedRejections > 0` and uncrossed book integrity (`bestBid < bestAsk`) |
| **DEF-F06** | Dry-Run Workload Execution Enforcement | Lines 2200–2255 | Removed early exit; dry-run executes complete 10s warm-up + 60s workload |
| **DEF-F07** | Official Mode Lock / Flag Conflict Rejection | Lines 2170–2198 | CLI parser rejects conflicting `--official` + `--quick` with error code 1 |
| **DEF-F08** | Process Cleanup Latch & Survivor Sweep | Lines 1032–1105 | Double-entry guard latch + 3-stage `taskkill /F /T` with post-kill survivor verification |

---

## 5. Negative Execution Assertions

The following state invariants are formally certified:
1. `scripts/benchmark_b05_production_orderbook.mjs` was **NOT** executed.
2. No command line options (`--dry-run`, `--official`, `--quick`, etc.) were invoked.
3. `scripts/test_b05_corrected_harness.mjs` was **NOT** executed.
4. Electron was **NOT** launched.
5. Python backend sidecar was **NOT** launched.
6. No streaming market data was generated or injected.
7. No timer windows (warm-up or 60s measured window) were executed.
8. No production files in `src/`, `electron/`, or `backend/` were altered.
9. Phase B06 has **NOT** been started.

---

## 6. Master Project Tracker

| Phase / Milestone | Target | Status | Progress |
| :--- | :--- | :---: | :---: |
| B01–B04 Benchmarks | Baseline UI & Chart Performance | COMPLETE | 30% |
| BENCH-003I-A / B | Protocol Clarification & Definitions | COMPLETE | 38% |
| BENCH-003I-C | Harness Implementation | COMPLETE | 42% |
| BENCH-003I-D / E | Safety Audit & Defect Identification | COMPLETE | 44% |
| BENCH-003I-F / G | Remediation (DEF-F01–DEF-F08) | COMPLETE | 46% |
| BENCH-003I-H | Source Evidence Export | COMPLETE | 46% |
| **BENCH-003I-I** | **Source Intake & Audit Preparation** | **READY FOR REVIEW** | **46% (LOCKED)** |
| *B05 Official Trial* | *60s Production Virtualized Run* | *AWAITING AUDIT ACCEPTANCE* | *—* |
| *B06 Milestone* | *High-Density Multi-Chart Stress* | *PENDING B05 COMPLETION* | *—* |
