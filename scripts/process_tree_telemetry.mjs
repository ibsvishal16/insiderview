/**
 * Process Tree Discovery & Resource Telemetry Module
 * 
 * Shared between production benchmark runner (benchmark_b05_production_orderbook.mjs)
 * and validation test suites (test_process_tree_discovery.mjs).
 * 
 * Provides:
 * - Robust PowerShell WMI recursive descendant process discovery.
 * - Elimination of stdout contamination via strict [void] casts.
 * - Dynamic process role classification (Main, Renderer, GPU, Utility, Python).
 * - PID reuse detection via Win32_Process.CreationDate.
 * - Working Set and Private Bytes physical memory aggregation.
 * - Aggregate Process Tree CPU delta calculation across sampling intervals.
 * - Exited process CPU energy retention and whole-run effective CPU calculation.
 * - Fail-closed gate enforcement on incomplete or failed discovery.
 */

import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { validateSystemTelemetrySample } from './b05_acceptance_validation.mjs';

/**
 * Persistent Native Win32 Process Sampler Client
 * 
 * Communicates over stdio with scripts/native_process_sampler.py.
 * Provides sub-millisecond process tree discovery and resource sampling
 * using direct Win32 APIs (CreateToolhelp32Snapshot, GetProcessTimes, GetProcessMemoryInfo)
 * via ctypes, completely bypassing PowerShell and WMI latency.
 */
export class NativeProcessSamplerClient {
  constructor(options = {}) {
    this.pythonExe = options.pythonExe || path.resolve('backend/.venv/Scripts/python.exe');
    this.scriptPath = options.scriptPath || path.resolve('scripts/native_process_sampler.py');
    this.proc = null;
    this.rl = null;
    this.isReady = false;
    this.pendingQueue = [];
    this.activeRequest = null;
  }

  async start() {
    if (this.isReady && this.proc) return this;
    return new Promise((resolve, reject) => {
      try {
        this.proc = spawn(this.pythonExe, [this.scriptPath], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });

        this.rl = readline.createInterface({ input: this.proc.stdout });

        const startTimeout = setTimeout(() => {
          reject(new Error('NativeProcessSampler timed out during startup (10s)'));
        }, 10000);

        this.proc.on('error', (err) => {
          clearTimeout(startTimeout);
          this.isReady = false;
          reject(err);
        });

        this.proc.stderr.on('data', () => {});

        this.proc.on('close', (code) => {
          this.isReady = false;
          if (this.activeRequest) {
            const req = this.activeRequest;
            this.activeRequest = null;
            req.reject(new Error(`NativeProcessSampler process closed with code ${code}`));
          }
          while (this.pendingQueue.length > 0) {
            const req = this.pendingQueue.shift();
            req.reject(new Error(`NativeProcessSampler process closed with code ${code}`));
          }
        });

        this.rl.on('line', (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          try {
            const data = JSON.parse(trimmed);
            if (data.status === 'READY') {
              clearTimeout(startTimeout);
              this.isReady = true;
              resolve(this);
            } else if (this.activeRequest) {
              const req = this.activeRequest;
              this.activeRequest = null;
              req.resolve(data);
              this._dispatchNext();
            }
          } catch (e) {
            if (this.activeRequest) {
              const req = this.activeRequest;
              this.activeRequest = null;
              req.reject(e);
              this._dispatchNext();
            }
          }
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  _dispatchNext() {
    if (this.activeRequest || this.pendingQueue.length === 0 || !this.proc) return;
    this.activeRequest = this.pendingQueue.shift();
    try {
      this.proc.stdin.write(JSON.stringify(this.activeRequest.payload) + '\n');
    } catch (err) {
      const req = this.activeRequest;
      this.activeRequest = null;
      req.reject(err);
      this._dispatchNext();
    }
  }

  send(payload) {
    if (!this.proc || !this.isReady) {
      return Promise.reject(new Error('NativeProcessSampler is not running or ready'));
    }
    return new Promise((resolve, reject) => {
      this.pendingQueue.push({ payload, resolve, reject });
      this._dispatchNext();
    });
  }

  async discover(rootPid) {
    return this.send({ action: 'discover', rootPid });
  }

  async sample(pids) {
    return this.send({ action: 'sample', pids });
  }

  async stop() {
    if (!this.proc) return;
    try {
      if (this.isReady) {
        await Promise.race([
          this.send({ action: 'stop' }),
          new Promise((r) => setTimeout(r, 800)),
        ]);
      }
    } catch {}
    try {
      this.proc.kill();
    } catch {}
    this.proc = null;
    this.rl = null;
    this.isReady = false;
  }
}

/**
 * Parses Windows process creation timestamps safely into epoch milliseconds.
 * 
 * Supports:
 * - PowerShell ConvertTo-Json CIM DateTime: "\/Date(1795085641292)\/"
 * - Standard ISO 8601 strings: "2026-11-19T10:54:01.292Z"
 * - WMI DMTF format: "20261119105401.292000+330" (with timezone offset)
 * 
 * @param {string|number} raw - Raw creation date from WMI/PowerShell
 * @returns {number|null} Timestamp in epoch milliseconds, or null if unparseable
 */
export function parseWindowsProcessCreationDate(raw) {
  if (!raw) return null;
  if (typeof raw === 'number') return raw > 0 ? raw : null;
  const str = String(raw).trim();

  // Format 1: /Date(1795085641292)/ (PowerShell ConvertTo-Json default for CIM DateTime)
  const msMatch = str.match(/\/Date\((\d+)\)\//);
  if (msMatch) {
    const epochMs = Number(msMatch[1]);
    if (!isNaN(epochMs) && epochMs > 0) return epochMs;
  }

  // Format 2: Standard ISO or RFC datetime parseable by Date.parse
  const parsed = Date.parse(str);
  if (!isNaN(parsed) && parsed > 0) return parsed;

  // Format 3: WMI DMTF datetime: YYYYMMDDHHMMSS.mmmmmm+UUU (e.g. 20261119100000.000000+330)
  const dmtfMatch = str.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})([+-]\d{3})$/);
  if (dmtfMatch) {
    const [, year, month, day, hour, min, sec, micro, offset] = dmtfMatch;
    const sign = offset[0] === '+' ? 1 : -1;
    const offsetMin = parseInt(offset.slice(1), 10);
    const utcMs = Date.UTC(
      parseInt(year, 10),
      parseInt(month, 10) - 1,
      parseInt(day, 10),
      parseInt(hour, 10),
      parseInt(min, 10),
      parseInt(sec, 10),
      Math.floor(parseInt(micro, 10) / 1000)
    ) - sign * offsetMin * 60 * 1000;
    if (!isNaN(utcMs) && utcMs > 0) return utcMs;
  }

  return null;
}

/**
 * Classifies a process into an application architectural role.
 * 
 * @param {string} name - Process name (e.g., 'electron.exe', 'python.exe')
 * @param {string} commandLine - Process CLI arguments
 * @returns {string} Human-readable architectural role
 */
export function classifyProcessRole(name, commandLine) {
  const n = (name || '').toLowerCase();
  const c = (commandLine || '').toLowerCase();
  if (n.includes('python')) return 'Python Sidecar';
  if (c.includes('--type=renderer')) return 'Electron Renderer';
  if (c.includes('--type=gpu-process')) return 'Electron GPU';
  if (c.includes('--type=utility')) return 'Electron Utility';
  if (c.includes('--type=crashpad-handler')) return 'Crashpad Handler';
  if (n.includes('electron')) return 'Electron Main';
  return 'Descendant Process';
}

function hasValidRequiredProcessRows(rows, requiredPids) {
  if (!Array.isArray(rows) || rows.length !== requiredPids.length) return false;
  return rows.every((row) => Number.isSafeInteger(row?.Id) && Number.isFinite(row.WorkingSet64) && row.WorkingSet64 >= 0 &&
    Number.isFinite(row.PrivateMemorySize64) && row.PrivateMemorySize64 >= 0 &&
    Number.isFinite(row.TotalProcessorTime?.TotalSeconds) && row.TotalProcessorTime.TotalSeconds >= 0);
}

/**
 * Executes a clean PowerShell script returning strictly valid JSON.
 * 
 * @param {string} psScript - PowerShell script body
 * @returns {Promise<{ stdout: string, stderr: string, code: number }>}
 */
export function executePowerShell(psScript) {
  return new Promise((resolve) => {
    const ps = spawn('powershell', ['-NoProfile', '-Command', psScript]);
    let stdout = '';
    let stderr = '';
    ps.stdout.on('data', (d) => { stdout += d; });
    ps.stderr.on('data', (d) => { stderr += d; });
    ps.on('close', (code) => {
      resolve({ stdout, stderr, code });
    });
  });
}

/**
 * Builds the PowerShell script to discover all descendants of rootPid and any Python sidecars.
 * 
 * @param {number} rootPid - Root process PID
 * @returns {string} PowerShell command script
 */
export function buildProcessDiscoveryScript(rootPid) {
  return `
    $ErrorActionPreference = 'Stop'
    $root = ${rootPid}
    $set = [System.Collections.Generic.HashSet[int]]::new()
    $queue = [System.Collections.Generic.Queue[int]]::new()
    [void]$queue.Enqueue($root)
    [void]$set.Add($root)

    $all = Get-CimInstance Win32_Process
    while ($queue.Count -gt 0) {
      $curr = $queue.Dequeue()
      $children = $all | Where-Object { $_.ParentProcessId -eq $curr }
      foreach ($c in $children) {
        if ($set.Add($c.ProcessId)) {
          [void]$queue.Enqueue($c.ProcessId)
        }
      }
    }
    # Deterministic Process Scoping (DEF-CPU-01):
    # Only include Python sidecars that explicitly belong to this root benchmark process
    # via ParentProcessId in $set OR explicit command line argument '--parent-pid <root>'
    $pythons = $all | Where-Object {
      $_.Name -like '*python*' -and (
        $_.ParentProcessId -in $set -or
        $_.CommandLine -like "*--parent-pid $root*" -or
        $_.CommandLine -like "*--parent-pid=$root*"
      )
    }
    foreach ($p in $pythons) {
      if ($set.Add($p.ProcessId)) {
        [void]$queue.Enqueue($p.ProcessId)
      }
    }
    while ($queue.Count -gt 0) {
      $curr = $queue.Dequeue()
      $children = $all | Where-Object { $_.ParentProcessId -eq $curr }
      foreach ($c in $children) {
        if ($set.Add($c.ProcessId)) {
          [void]$queue.Enqueue($c.ProcessId)
        }
      }
    }

    $all | Where-Object { $_.ProcessId -in $set } | Select-Object ProcessId, ParentProcessId, Name, CommandLine, CreationDate | ConvertTo-Json -Compress
  `;
}

/**
 * State tracking and metric aggregator for the application process tree.
 */
export class ProcessTreeTracker {
  constructor(logicalCores = os.cpus().length || 1) {
    this.logicalCores = logicalCores;
    this.trackedPids = new Set();
    this.pidCreationMap = new Map(); // pid -> { name, commandLine, creationDate, role, initialCpuSec, initialTimeMs, creationEpochMs }
    this.lastCpuMap = new Map();     // pid -> { totalSec, timeMs, lastWsMB, name, role }
    this.cumulativeExitedCpuSeconds = 0;
    this.peakSampledWorkingSetMB = 0;
    this.peakSampledCpuPct = 0;
    this.discoveryHealthy = true;
    this.discoveryFailureReason = null;
    this.hasEncounteredDiscoveryError = false;
    this.firstDiscoveryFailure = null;
    this.discoveryErrors = [];
    this.snapshots = [];
    this.benchmarkStartTimeMs = null;
    this.nativeSampler = null;
    this.logFn = console.log;
    this.lastSystemCounters = null;
    this.lastSystemTelemetrySampledAtMs = null;
    this.systemTelemetrySamples = 0;
    this.systemTelemetryErrors = [];
  }

  setLogger(fn) {
    this.logFn = fn || (() => {});
  }

  setNativeSampler(samplerClient) {
    this.nativeSampler = samplerClient;
  }

  setBenchmarkStartTime(startTimeMs) {
    this.benchmarkStartTimeMs = startTimeMs;
  }

  recordDiscoveryFailure(phase, reason) {
    this.discoveryHealthy = false;
    this.discoveryFailureReason = reason;
    this.hasEncounteredDiscoveryError = true;
    const errObj = { timeMs: Date.now(), phase, reason };
    if (!this.firstDiscoveryFailure) {
      this.firstDiscoveryFailure = errObj;
    }
    this.discoveryErrors.push(errObj);
    this.logFn(`[PROCESS TELEMETRY ERROR] (${phase}): ${reason}`);
  }

  replacePidIdentity(pid, row) {
    const prior = this.pidCreationMap.get(pid);
    const last = this.lastCpuMap.get(pid);
    if (prior && last) {
      this.cumulativeExitedCpuSeconds += Math.max(0, last.totalSec - (prior.initialCpuSec || 0));
    }
    this.lastCpuMap.delete(pid);
    this.pidCreationMap.set(pid, {
      name: row.Name,
      commandLine: row.CommandLine || '',
      creationDate: row.CreationDate,
      role: classifyProcessRole(row.Name, row.CommandLine),
      initialCpuSec: null,
      initialTimeMs: null,
      creationEpochMs: null,
      memoryBaselineBytes: null,
    });
  }

  reset() {
    this.trackedPids.clear();
    this.pidCreationMap.clear();
    this.lastCpuMap.clear();
    this.lastSystemCounters = null;
    this.lastSystemTelemetrySampledAtMs = null;
    this.systemTelemetrySamples = 0;
    this.systemTelemetryErrors = [];
    this.cumulativeExitedCpuSeconds = 0;
    this.peakSampledWorkingSetMB = 0;
    this.peakSampledCpuPct = 0;
    this.discoveryHealthy = true;
    this.discoveryFailureReason = null;
    this.hasEncounteredDiscoveryError = false;
    this.firstDiscoveryFailure = null;
    this.discoveryErrors = [];
    this.snapshots = [];
    this.benchmarkStartTimeMs = null;
  }

  /**
   * Discovers the recursive process tree for rootPid.
   * 
   * @param {number} rootPid - Root PID to inspect
   * @returns {Promise<boolean>} Whether discovery succeeded
   */
  async discover(rootPid) {
    if (this.nativeSampler && this.nativeSampler.isReady) {
      try {
        const resp = await this.nativeSampler.discover(rootPid);
        if (!resp || !resp.ok) {
          const reason = `Native sampler discovery failed: ${resp?.error || 'Unknown error'}`;
          this.recordDiscoveryFailure('discover_native', reason);
          return false;
        }

        if (resp.enumerationComplete !== true || !Array.isArray(resp.trackedPids) || !Array.isArray(resp.allProcessPids)) {
          this.recordDiscoveryFailure('discover_native_incomplete', 'Native process discovery did not provide a complete system PID snapshot.');
          return false;
        }

        const rows = resp.processes || [];
        const currentTrackedPids = new Set(resp.trackedPids.map(Number));
        const allProcessPids = new Set(resp.allProcessPids.map(Number));
        const rowPids = rows.map((row) => Number(row.ProcessId)).sort((a, b) => a - b);
        const declaredPids = [...currentTrackedPids].sort((a, b) => a - b);
        if (rowPids.length !== declaredPids.length || !declaredPids.every((pid, index) => pid === rowPids[index]) ||
            declaredPids.some((pid) => !allProcessPids.has(pid))) {
          this.recordDiscoveryFailure('discover_native_pid_mismatch', 'Native process metadata does not match its complete tracked PID snapshot.');
          return false;
        }
        // Explicit legitimate-exit rule: retire a previously tracked PID only when
        // a complete system process enumeration confirms that the PID no longer exists.
        // If it exists but is absent from the benchmark subtree, retain it so sampling
        // fails closed until its ownership is resolved.
        for (const pid of this.trackedPids) {
          if (!currentTrackedPids.has(pid) && !allProcessPids.has(pid)) this.trackedPids.delete(pid);
        }
        for (const r of rows) {
          if (this.pidCreationMap.has(r.ProcessId)) {
            const existing = this.pidCreationMap.get(r.ProcessId);
            if (existing.creationDate !== r.CreationDate) {
              this.logFn(`[PROCESS LIFECYCLE] PID reuse detected for PID ${r.ProcessId}. Replacing process identity and accounting state.`);
              this.replacePidIdentity(r.ProcessId, r);
            }
          }
          this.trackedPids.add(r.ProcessId);
          if (!this.pidCreationMap.has(r.ProcessId)) {
            this.replacePidIdentity(r.ProcessId, r);
          }
        }
        this.discoveryHealthy = true;
        this.discoveryFailureReason = null;
        return true;
      } catch (err) {
        const reason = `Native sampler discovery threw exception: ${err.message}`;
        this.recordDiscoveryFailure('discover_native_exception', reason);
        return false;
      }
    }

    const psScript = buildProcessDiscoveryScript(rootPid);
    const { stdout, stderr, code } = await executePowerShell(psScript);

    if (code !== 0 || (stderr.trim().length > 0 && !stdout.trim())) {
      const reason = `PowerShell discovery failed with code ${code}: ${stderr.trim()}`;
      this.recordDiscoveryFailure('discover_spawn', reason);
      return false;
    }

    const trimmed = stdout.trim();
    if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
      const reason = `Unintended stdout contamination or invalid JSON: ${trimmed.slice(0, 120)}`;
      this.recordDiscoveryFailure('discover_stdout_contamination', reason);
      return false;
    }

    try {
      let rows = JSON.parse(trimmed);
      if (!Array.isArray(rows)) rows = rows ? [rows] : [];
      const discoveredPids = rows.map((row) => Number(row.ProcessId));
      if (discoveredPids.some((pid) => !Number.isSafeInteger(pid) || pid <= 0) || new Set(discoveredPids).size !== discoveredPids.length) {
        this.recordDiscoveryFailure('discover_duplicate_or_invalid_pid', 'PowerShell process discovery returned duplicate or invalid PIDs.');
        return false;
      }
      for (const r of rows) {
        // PID reuse detection: if PID already existed but CreationDate changed, reset CPU state
        if (this.pidCreationMap.has(r.ProcessId)) {
          const existing = this.pidCreationMap.get(r.ProcessId);
          if (existing.creationDate !== r.CreationDate) {
            this.logFn(`[PROCESS LIFECYCLE] PID reuse detected for PID ${r.ProcessId}. Replacing process identity and accounting state.`);
            this.replacePidIdentity(r.ProcessId, r);
          }
        }
        this.trackedPids.add(r.ProcessId);
        if (!this.pidCreationMap.has(r.ProcessId)) {
          this.replacePidIdentity(r.ProcessId, r);
        }
      }
      this.discoveryHealthy = true;
      this.discoveryFailureReason = null;
      return true;
    } catch (parseErr) {
      const reason = `JSON parse failure: ${parseErr.message} (Payload: ${trimmed.slice(0, 80)})`;
      this.recordDiscoveryFailure('discover_json_parse', reason);
      return false;
    }
  }

  /**
   * Samples physical memory and CPU deltas for all tracked processes.
   * 
   * @param {number} [customNowMs] - Optional override timestamp for testing
   * @returns {Promise<Object>} Snapshot metrics
   */
  async sample(customNowMs = null) {
    const now = customNowMs || Date.now();
    if (!this.benchmarkStartTimeMs) {
      this.benchmarkStartTimeMs = now;
    }

    if (this.trackedPids.size === 0) {
      this.recordDiscoveryFailure('sample_no_pids', 'No PIDs are currently tracked.');
      return {
        discoveryHealthy: false,
        hasEncounteredDiscoveryError: true,
        anomaly: 'NO_PIDS_TRACKED',
        processes: [],
        totalWsMB: 0,
        totalPbMB: 0,
        totalCpuPct: 0,
        normalizedHostCpuPct: 0,
        peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
      };
    }

    let rows = null;

    if (this.nativeSampler && this.nativeSampler.isReady) {
      try {
        const resp = await this.nativeSampler.sample(Array.from(this.trackedPids));
        if (!resp || !resp.ok) {
          const reason = `Native process sample failed: ${resp?.error || 'Unknown error'}`;
          this.recordDiscoveryFailure('sample_native_failed', reason);
          return {
            discoveryHealthy: false,
            hasEncounteredDiscoveryError: true,
            anomaly: 'SAMPLE_NATIVE_FAILED',
            processes: [],
            totalWsMB: 0,
            totalPbMB: 0,
            totalCpuPct: 0,
            normalizedHostCpuPct: 0,
            peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
          };
        }
        rows = resp.samples || [];
        const required = Array.from(this.trackedPids).sort((a, b) => a - b);
        const returned = rows.map((row) => Number(row.Id)).sort((a, b) => a - b);
        const exactPidSet = required.length === returned.length && required.every((pid, i) => pid === returned[i]);
        const validRows = hasValidRequiredProcessRows(rows, required);
        if (resp.complete !== true || !exactPidSet || !validRows || (resp.missingPids || []).length > 0) {
          const reason = `Incomplete or invalid native process sample; required=[${required}], returned=[${returned}], missing=[${resp.missingPids || []}]`;
          this.recordDiscoveryFailure('sample_native_incomplete', reason);
          return {
            discoveryHealthy: false, hasEncounteredDiscoveryError: true, anomaly: 'SAMPLE_NATIVE_INCOMPLETE',
            incompleteSample: true, processes: [], totalWsMB: 0, totalPbMB: 0, totalCpuPct: 0,
            normalizedHostCpuPct: 0, peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
          };
        }
        try {
          const sampledAtMs = validateSystemTelemetrySample(
            resp.systemCounters,
            now,
            this.lastSystemTelemetrySampledAtMs,
          );
          this.lastSystemCounters = resp.systemCounters;
          this.lastSystemTelemetrySampledAtMs = sampledAtMs;
          this.systemTelemetrySamples++;
        } catch (err) {
          const reason = err.message;
          this.systemTelemetryErrors.push({ timeMs: now, reason });
          this.recordDiscoveryFailure('system_telemetry_invalid', reason);
          return {
            discoveryHealthy: false, hasEncounteredDiscoveryError: true, anomaly: 'SYSTEM_TELEMETRY_INVALID',
            incompleteSample: true, systemTelemetryError: reason, processes: [], totalWsMB: 0, totalPbMB: 0,
            totalCpuPct: 0, normalizedHostCpuPct: 0, peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
          };
        }
      } catch (err) {
        const reason = `Native process sample exception: ${err.message}`;
        this.recordDiscoveryFailure('sample_native_exception', reason);
        return {
          discoveryHealthy: false,
          hasEncounteredDiscoveryError: true,
          anomaly: 'SAMPLE_NATIVE_EXCEPTION',
          processes: [],
          totalWsMB: 0,
          totalPbMB: 0,
          totalCpuPct: 0,
          normalizedHostCpuPct: 0,
          peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
        };
      }
    } else {
      const pidList = Array.from(this.trackedPids).join(',');
      const psCmd = `Get-Process -Id ${pidList} -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, WorkingSet64, PrivateMemorySize64, TotalProcessorTime | ConvertTo-Json -Compress`;

      const { stdout, code } = await executePowerShell(psCmd);
      if (code !== 0 && !stdout.trim()) {
        this.recordDiscoveryFailure('sample_get_process_failed', `Get-Process failed with exit code ${code}.`);
        return {
          discoveryHealthy: false,
          hasEncounteredDiscoveryError: true,
          anomaly: 'GET_PROCESS_FAILED',
          processes: [],
          totalWsMB: 0,
          totalPbMB: 0,
          totalCpuPct: 0,
          normalizedHostCpuPct: 0,
          peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
        };
      }

      try {
        rows = JSON.parse(stdout.trim());
        if (!Array.isArray(rows)) rows = rows ? [rows] : [];
      } catch (err) {
        const reason = `Failed to parse WMI process sample: ${err.message}`;
        this.recordDiscoveryFailure('sample_parse_failure', reason);
        return {
          discoveryHealthy: false,
          hasEncounteredDiscoveryError: true,
          anomaly: 'SAMPLE_PARSE_FAILURE',
          processes: [],
          totalWsMB: 0,
          totalPbMB: 0,
          totalCpuPct: 0,
          normalizedHostCpuPct: 0,
          peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
        };
      }
      const required = Array.from(this.trackedPids).sort((a, b) => a - b);
      const returned = rows.map((row) => Number(row.Id)).sort((a, b) => a - b);
      if (required.length !== returned.length || !required.every((pid, i) => pid === returned[i]) ||
          !hasValidRequiredProcessRows(rows, required)) {
        const missing = required.filter((pid) => !returned.includes(pid));
        this.recordDiscoveryFailure('sample_powershell_incomplete', `Incomplete Get-Process sample; missing PIDs [${missing}]`);
        return {
          discoveryHealthy: false, hasEncounteredDiscoveryError: true, anomaly: 'SAMPLE_POWERSHELL_INCOMPLETE',
          incompleteSample: true, processes: [], totalWsMB: 0, totalPbMB: 0, totalCpuPct: 0,
          normalizedHostCpuPct: 0, peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
        };
      }
    }

    try {
      let currentWsTotal = 0;
      let currentPbTotal = 0;
      let currentTreeCpuPct = 0;
      const activeSeenPids = new Set();

      const processes = rows.map((r) => {
        activeSeenPids.add(r.Id);
        const wsMB = Number((r.WorkingSet64 / (1024 * 1024)).toFixed(2));
        const pbMB = Number((r.PrivateMemorySize64 / (1024 * 1024)).toFixed(2));
        const totalSec = r.TotalProcessorTime?.TotalSeconds || 0;
        const meta = this.pidCreationMap.get(r.Id) || {};
        const procName = r.ProcessName || meta.name || 'Unknown';

        if (meta.initialCpuSec === null || meta.initialCpuSec === undefined) {
          const creationEpochMs = parseWindowsProcessCreationDate(meta.creationDate);

          // Rev7.1 Deterministic CreationDate Classification Boundary:
          // 1. Initial baseline discovery prior to benchmark stream start: all processes are pre-existing.
          // 2. Mid-run discovery with unparseable CreationDate: boundary is ambiguous -> fail-closed latch.
          // 3. Exact boundary collision (creationEpochMs === benchmarkStartTimeMs): ambiguous -> fail-closed latch.
          // 4. Clearly created before start (creationEpochMs < benchmarkStartTimeMs): pre-existing -> baseline = totalSec.
          // 5. Clearly created after start (creationEpochMs > benchmarkStartTimeMs): mid-run child -> baseline = 0.0s.
          if (!this.benchmarkStartTimeMs) {
            meta.initialCpuSec = totalSec;
            meta.classification = 'PRE_BENCHMARK_BASELINE';
          } else if (creationEpochMs === null) {
            const reason = `Process PID ${r.Id} (${procName}) discovered mid-run has ambiguous/unparseable CreationDate: '${meta.creationDate}'. Telemetry marked invalid fail-closed.`;
            this.recordDiscoveryFailure('boundary_classification_unparseable', reason);
            meta.initialCpuSec = totalSec;
            meta.classification = 'AMBIGUOUS_UNPARSEABLE_CREATION_DATE';
          } else if (creationEpochMs === this.benchmarkStartTimeMs) {
            const reason = `Process PID ${r.Id} (${procName}) CreationDate coincides exactly with benchmarkStartTimeMs (${this.benchmarkStartTimeMs}). Boundary ambiguous, telemetry marked invalid fail-closed.`;
            this.recordDiscoveryFailure('boundary_classification_exact_collision', reason);
            meta.initialCpuSec = totalSec;
            meta.classification = 'AMBIGUOUS_BOUNDARY_COLLISION';
          } else if (creationEpochMs < this.benchmarkStartTimeMs) {
            meta.initialCpuSec = totalSec;
            meta.classification = 'PRE_EXISTING_PROCESS';
            this.logFn(`[PROCESS LIFECYCLE] PID ${r.Id} (${procName}) created before benchmark start (${new Date(creationEpochMs).toISOString()} < ${new Date(this.benchmarkStartTimeMs).toISOString()}). Baseline initialCpuSec = ${totalSec.toFixed(2)}s.`);
          } else {
            meta.initialCpuSec = 0.0;
            meta.classification = 'MID_RUN_SPAWNED_CHILD';
            this.logFn(`[PROCESS LIFECYCLE] PID ${r.Id} (${procName}) spawned after benchmark start (${new Date(creationEpochMs).toISOString()} > ${new Date(this.benchmarkStartTimeMs).toISOString()}). Initial CPU baseline: 0.0s (preserving ${totalSec.toFixed(2)}s).`);
          }

          meta.initialTimeMs = now;
          meta.creationEpochMs = creationEpochMs;
        }

        let cpuPct = 0;
        if (this.lastCpuMap.has(r.Id)) {
          const prev = this.lastCpuMap.get(r.Id);
          const deltaSec = Math.max(0, totalSec - prev.totalSec);
          const deltaT = (now - prev.timeMs) / 1000;
          if (deltaT > 0.05) {
            // Standard Windows Task Manager process CPU % (summed across cores)
            cpuPct = Number(((deltaSec / deltaT) * 100).toFixed(2));
          }
        }
        this.lastCpuMap.set(r.Id, {
          totalSec,
          timeMs: now,
          lastWsMB: wsMB,
          name: procName,
          role: meta.role || 'Unknown',
        });

        currentWsTotal += wsMB;
        currentPbTotal += pbMB;
        currentTreeCpuPct += cpuPct;

        return {
          pid: r.Id,
          identity: `${r.Id}:${meta.creationDate ?? 'UNKNOWN'}`,
          name: procName,
          role: meta.role || classifyProcessRole(procName, ''),
          workingSetMB: wsMB,
          privateBytesMB: pbMB,
          cpuPercent: cpuPct,
          cpuSeconds: totalSec,
        };
      });

      // Legitimate exit rule: only a PID removed by a successful complete discovery
      // is no longer required. If it remains tracked but is absent from this sample,
      // the exact PID-set check above fails closed. Preserve the last sampled CPU only
      // after the next complete discovery has retired that PID from trackedPids.
      // Retain cumulative CPU seconds for processes retired by complete discovery.
      for (const [pid, info] of this.lastCpuMap.entries()) {
        if (!activeSeenPids.has(pid)) {
          const meta = this.pidCreationMap.get(pid);
          const netConsumedSec = Math.max(0, info.totalSec - (meta?.initialCpuSec || 0));
          this.cumulativeExitedCpuSeconds += netConsumedSec;
          this.lastCpuMap.delete(pid);
          this.trackedPids.delete(pid);
          this.logFn(
            `[PROCESS LIFECYCLE] Process PID ${pid} (${info.name} [${info.role}]) exited; preserved ${netConsumedSec.toFixed(2)}s in cumulative CPU totals.`
          );
        }
      }

      currentWsTotal = Number(currentWsTotal.toFixed(2));
      if (currentWsTotal > this.peakSampledWorkingSetMB) {
        this.peakSampledWorkingSetMB = currentWsTotal;
      }

      currentTreeCpuPct = Number(currentTreeCpuPct.toFixed(2));
      if (currentTreeCpuPct > this.peakSampledCpuPct) {
        this.peakSampledCpuPct = currentTreeCpuPct;
      }

      const normalizedHostCpu = Number((currentTreeCpuPct / this.logicalCores).toFixed(2));

      const snapshot = {
        timeMs: now,
        elapsedSec: Number(((now - this.benchmarkStartTimeMs) / 1000).toFixed(1)),
        discoveryHealthy: this.discoveryHealthy,
        discoveryFailureReason: this.discoveryFailureReason,
        discoveredPidCount: this.trackedPids.size,
        systemCounters: this.lastSystemCounters || null,
        processes,
        totalWsMB: currentWsTotal,
        totalPbMB: Number(currentPbTotal.toFixed(2)),
        totalCpuPct: currentTreeCpuPct,
        normalizedHostCpuPct: normalizedHostCpu,
        peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
      };

      this.snapshots.push(snapshot);
      return snapshot;
    } catch (err) {
      const reason = `Failed to parse WMI process sample: ${err.message}`;
      this.recordDiscoveryFailure('sample_parse_failure', reason);
      return {
        discoveryHealthy: false,
        hasEncounteredDiscoveryError: true,
        anomaly: 'SAMPLE_PARSE_FAILURE',
        processes: [],
        totalWsMB: 0,
        totalPbMB: 0,
        totalCpuPct: 0,
        normalizedHostCpuPct: 0,
        peakSampledWorkingSetMB: this.peakSampledWorkingSetMB,
      };
    }
  }

  /**
   * Computes comprehensive CPU summary accounting for live and exited processes.
   * 
   * @param {number} [customElapsedSec] - Optional duration override in seconds
   * @returns {Object} Comprehensive CPU metrics
   */
  getCpuSummary(customElapsedSec = null) {
    const elapsedSec = customElapsedSec || (this.benchmarkStartTimeMs ? (Date.now() - this.benchmarkStartTimeMs) / 1000 : 0);
    const validSnapshots = this.snapshots.filter((s) => s.totalCpuPct !== undefined && s.totalCpuPct !== null);

    const peakSampledCpuPct = this.peakSampledCpuPct;
    const finalSampleCpuPct = validSnapshots.length > 0 ? validSnapshots[validSnapshots.length - 1].totalCpuPct : 0;
    
    // Mean across valid interval snapshots
    const meanSampledCpuPct = validSnapshots.length > 0
      ? Number((validSnapshots.reduce((acc, s) => acc + s.totalCpuPct, 0) / validSnapshots.length).toFixed(2))
      : 0;

    // Per-role CPU tracking & anti-double-counting verification
    const roleStats = {
      renderer: { netCpuSec: 0, continuousCpuPct: 0, peakIntervalCpuPct: 0, pids: [] },
      main: { netCpuSec: 0, continuousCpuPct: 0, peakIntervalCpuPct: 0, pids: [] },
      gpu: { netCpuSec: 0, continuousCpuPct: 0, peakIntervalCpuPct: 0, pids: [] },
      python: { netCpuSec: 0, continuousCpuPct: 0, peakIntervalCpuPct: 0, pids: [] },
      utility: { netCpuSec: 0, continuousCpuPct: 0, peakIntervalCpuPct: 0, pids: [] },
      crashpad: { netCpuSec: 0, continuousCpuPct: 0, peakIntervalCpuPct: 0, pids: [] },
      other: { netCpuSec: 0, continuousCpuPct: 0, peakIntervalCpuPct: 0, pids: [] },
      exited: { netCpuSec: Number(this.cumulativeExitedCpuSeconds.toFixed(3)), continuousCpuPct: 0 },
    };

    // Calculate total net CPU seconds consumed across the run by live processes
    let liveConsumedCpuSeconds = 0;
    for (const [pid, info] of this.lastCpuMap.entries()) {
      const meta = this.pidCreationMap.get(pid);
      const netSec = Math.max(0, info.totalSec - (meta?.initialCpuSec || 0));
      liveConsumedCpuSeconds += netSec;

      const role = (meta?.role || info.role || '').toLowerCase();
      let targetRole = 'other';
      if (role.includes('renderer')) targetRole = 'renderer';
      else if (role.includes('main')) targetRole = 'main';
      else if (role.includes('gpu')) targetRole = 'gpu';
      else if (role.includes('python')) targetRole = 'python';
      else if (role.includes('utility')) targetRole = 'utility';
      else if (role.includes('crashpad')) targetRole = 'crashpad';

      roleStats[targetRole].netCpuSec += netSec;
      roleStats[targetRole].pids.push(pid);
    }

    // Compute continuous CPU % for each role
    if (elapsedSec > 0.5) {
      for (const [k, v] of Object.entries(roleStats)) {
        v.netCpuSec = Number(v.netCpuSec.toFixed(3));
        v.continuousCpuPct = Number(((v.netCpuSec / elapsedSec) * 100).toFixed(2));
      }
    }

    // Compute peak interval CPU % for each role across snapshots
    for (const snap of validSnapshots) {
      for (const p of (snap.processes || [])) {
        const role = (p.role || '').toLowerCase();
        let targetRole = 'other';
        if (role.includes('renderer')) targetRole = 'renderer';
        else if (role.includes('main')) targetRole = 'main';
        else if (role.includes('gpu')) targetRole = 'gpu';
        else if (role.includes('python')) targetRole = 'python';
        else if (role.includes('utility')) targetRole = 'utility';
        else if (role.includes('crashpad')) targetRole = 'crashpad';

        if (p.cpuPercent > roleStats[targetRole].peakIntervalCpuPct) {
          roleStats[targetRole].peakIntervalCpuPct = p.cpuPercent;
        }
      }
    }

    const totalBenchmarkCpuSeconds = Number((liveConsumedCpuSeconds + this.cumulativeExitedCpuSeconds).toFixed(2));
    
    // Whole-run effective continuous CPU rate: (Total CPU Seconds Consumed / Elapsed Wall Time) * 100
    const wholeRunEffectiveCpuPct = elapsedSec > 0.5
      ? Number(((totalBenchmarkCpuSeconds / elapsedSec) * 100).toFixed(2))
      : meanSampledCpuPct;

    // Verify exactly-once accounting / anti-double-counting reconciliation
    let sumOfRolesNetCpuSec = 0;
    for (const v of Object.values(roleStats)) {
      sumOfRolesNetCpuSec += v.netCpuSec;
    }
    sumOfRolesNetCpuSec = Number(sumOfRolesNetCpuSec.toFixed(3));
    const reconciliationDeltaSec = Math.abs(totalBenchmarkCpuSeconds - sumOfRolesNetCpuSec);
    const antiDoubleCountingVerified = reconciliationDeltaSec < 0.05;

    // Normalized host metrics
    const peakNormalizedHostCpuPct = Number((peakSampledCpuPct / this.logicalCores).toFixed(2));
    const meanNormalizedHostCpuPct = Number((meanSampledCpuPct / this.logicalCores).toFixed(2));
    const wholeRunNormalizedHostCpuPct = Number((wholeRunEffectiveCpuPct / this.logicalCores).toFixed(2));

    return {
      peakSampledCpuPct,
      meanSampledCpuPct,
      finalSampleCpuPct,
      wholeRunEffectiveCpuPct,
      peakNormalizedHostCpuPct,
      meanNormalizedHostCpuPct,
      wholeRunNormalizedHostCpuPct,
      totalBenchmarkCpuSeconds,
      liveConsumedCpuSeconds: Number(liveConsumedCpuSeconds.toFixed(2)),
      cumulativeExitedCpuSeconds: Number(this.cumulativeExitedCpuSeconds.toFixed(2)),
      elapsedSeconds: Number(elapsedSec.toFixed(2)),
      logicalCores: this.logicalCores,
      byRole: roleStats,
      antiDoubleCountingVerified,
      reconciliationDeltaSec: Number(reconciliationDeltaSec.toFixed(4)),
    };
  }

  /**
   * Evaluates fail-closed acceptance gates for RAM and CPU.
   * 
   * @param {Object} [options] - Evaluation options
   * @returns {Object} Gate evaluation outcome
   */
  evaluateGates(options = {}) {
    const ramThresholdMB = options.ramThresholdMB || 1100.0;
    const cpuThresholdPct = options.cpuThresholdPct || 20.0;
    const calcLatencyThresholdMs = options.calcLatencyThresholdMs || 5.0;
    const elapsedSec = options.elapsedSeconds || null;

    const hasMultipleProcesses = this.trackedPids.size >= 2 || this.pidCreationMap.size >= 2;
    // DEF-CPU-02 & BENCH-003I-C: Sticky failure latch enforcement.
    // Once any discovery, sampling, or JSON parsing error occurs, the entire run
    // remains permanently invalid, even if subsequent snapshots recover.
    const isProcessTreeValid = !this.hasEncounteredDiscoveryError && this.discoveryHealthy && hasMultipleProcesses;

    const cpuSummary = this.getCpuSummary(elapsedSec);

    // Gated CPU metric: Evaluates the maximum of peak interval and whole-run effective CPU
    // to guarantee that neither transient interval spikes nor exited processes escape evaluation.
    const evaluatedCpuPct = Number(Math.max(cpuSummary.peakSampledCpuPct, cpuSummary.wholeRunEffectiveCpuPct).toFixed(2));

    const ramPassed = isProcessTreeValid && this.peakSampledWorkingSetMB > 0 && this.peakSampledWorkingSetMB <= ramThresholdMB;
    const cpuPassed = isProcessTreeValid && evaluatedCpuPct <= cpuThresholdPct;

    // Calculation latency evaluation (p95 <= 5.0 ms)
    const calcLatencyP95 = options.calculationLatencyP95 ?? null;
    const calcLatencyPassed = calcLatencyP95 !== null ? (calcLatencyP95 <= calcLatencyThresholdMs) : false;

    // Actual paint latency (NOT VERIFIED - Tooling Unavailable non-invasively)
    const paintP95 = options.actualPaintLatencyP95;
    const actualPaintGate = {
      value: Number.isFinite(paintP95) ? paintP95 : null,
      threshold: '<= 12.0 ms',
      pass: Number.isFinite(paintP95) && paintP95 >= 0 && paintP95 <= 12.0,
      status: !Number.isFinite(paintP95) ? 'NOT_VERIFIED' : (paintP95 >= 0 && paintP95 <= 12.0 ? 'PASS' : 'FAIL'),
      reason: Number.isFinite(paintP95) ? null : 'Actual presentation measurement is unavailable; event-to-rAF is not a substitute.',
      thresholdPreserved: true,
    };

    // Event-to-rAF latency (informational)
    const eventToRafTelemetry = {
      p95: options.eventToRafLatencyP95 ?? null,
      classification: 'INFORMATIONAL_ONLY',
      note: 'Measures event-to-animation-dispatch scheduling latency prior to layout, paint, and GPU present.',
    };

    // Virtualization state verification (observational)
    const orderBookVirtualization = {
      active: options.virtualizationVerified === true,
      totalMarketDepth: 100, // 50 bids + 50 asks
      renderedDomRows: options.renderedDomRows ?? null,
      visibleRows: options.visibleRows ?? null,
      overscan: 4,
      telemetryStatus: options.virtualizationVerified === true ? 'VERIFIED_ACTIVE' : 'NOT_VERIFIED',
    };

    // Functional scenarios passed
    const scenariosPassed = options.scenariosPassed === true;
    const antiDoubleCountingPassed = cpuSummary.antiDoubleCountingVerified === true;

    // These are resource sub-gates only; the harness applies the complete certification gate set.
    const allPassed = isProcessTreeValid && ramPassed && cpuPassed && calcLatencyPassed && scenariosPassed &&
      actualPaintGate.pass && orderBookVirtualization.active && antiDoubleCountingPassed;

    return {
      isProcessTreeValid,
      hasEncounteredDiscoveryError: this.hasEncounteredDiscoveryError,
      firstDiscoveryFailure: this.firstDiscoveryFailure,
      discoveryErrors: this.discoveryErrors,
      ramGate: {
        value: isProcessTreeValid ? this.peakSampledWorkingSetMB : null,
        rawSampledPeakWorkingSetMB: this.peakSampledWorkingSetMB,
        threshold: `<= ${ramThresholdMB.toFixed(1)} MB`,
        pass: ramPassed,
        status: isProcessTreeValid ? (ramPassed ? 'PASS' : 'FAIL') : 'FAIL_INCOMPLETE_DISCOVERY',
        telemetryIntegrity: isProcessTreeValid ? 'VERIFIED' : 'INVALID_INCOMPLETE_DISCOVERY',
      },
      cpuGate: {
        value: isProcessTreeValid ? evaluatedCpuPct : null,
        rawEvaluatedCpuPct: evaluatedCpuPct,
        peakIntervalCpuPct: cpuSummary.peakSampledCpuPct,
        wholeRunEffectiveCpuPct: cpuSummary.wholeRunEffectiveCpuPct,
        meanSampledCpuPct: cpuSummary.meanSampledCpuPct,
        finalSampleCpuPct: cpuSummary.finalSampleCpuPct,
        threshold: `<= ${cpuThresholdPct.toFixed(1)}%`,
        pass: cpuPassed,
        status: isProcessTreeValid ? (cpuPassed ? 'PASS' : 'FAIL') : 'FAIL_INCOMPLETE_DISCOVERY',
        telemetryIntegrity: isProcessTreeValid ? 'VERIFIED' : 'INVALID_INCOMPLETE_DISCOVERY',
      },
      calculationLatencyGate: {
        value: calcLatencyP95,
        threshold: `<= ${calcLatencyThresholdMs.toFixed(1)} ms`,
        pass: calcLatencyPassed,
        status: calcLatencyPassed ? 'PASS' : 'FAIL',
      },
      actualPaintGate,
      eventToRafTelemetry,
      orderBookVirtualization,
      cpuSummary,
      finalVerdict: isProcessTreeValid
        ? (allPassed ? 'RESOURCE_GATES_PASS' : 'FAIL_RESOURCE_OR_FUNCTIONAL_GATE')
        : 'FAIL_PROCESS_DISCOVERY_INCOMPLETE',
    };
  }
}
