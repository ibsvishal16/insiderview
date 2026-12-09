"""Native Windows Process Tree Discovery & Telemetry Sampler.

Implements lightweight, non-blocking process tree discovery and resource sampling
using direct Win32 APIs (CreateToolhelp32Snapshot, GetProcessTimes, GetProcessMemoryInfo)
via ctypes. Runs as a persistent stdio worker to eliminate process-spawning overhead
and WMI latency during benchmark streaming.

Zero PowerShell. Zero WMI. Sub-millisecond sampling latency.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import json
import math
import os
import sys
import time
from typing import Any
from b05_source_validation import calculate_host_cpu_percent, validate_process_samples, validate_process_snapshot

kernel32 = ctypes.windll.kernel32
psapi = ctypes.windll.psapi
ntdll = ctypes.windll.ntdll
pdh = ctypes.windll.pdh

TH32CS_SNAPPROCESS = 0x00000002
ERROR_NO_MORE_FILES = 18
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_QUERY_INFORMATION = 0x0400
PROCESS_VM_READ = 0x0010

class SYSTEM_POWER_STATUS(ctypes.Structure):
    _fields_ = [
        ("ACLineStatus", wintypes.BYTE),
        ("BatteryFlag", wintypes.BYTE),
        ("BatteryLifePercent", wintypes.BYTE),
        ("SystemStatusFlag", wintypes.BYTE),
        ("BatteryLifeTime", wintypes.DWORD),
        ("BatteryFullLifeTime", wintypes.DWORD),
    ]

class PDH_FMT_COUNTERVALUE(ctypes.Structure):
    _fields_ = [
        ("CStatus", wintypes.DWORD),
        ("doubleValue", ctypes.c_double),
    ]

class SystemTelemetrySampler:
    """Samples Win32 power status, host system-wide CPU times, and PDH processor performance counters."""

    def __init__(self):
        self.h_query = wintypes.HANDLE()
        self.h_perf = wintypes.HANDLE()
        self.h_limit = wintypes.HANDLE()
        self.initialized = False
        self.pdh_error = "PDH initialization did not complete"
        try:
            open_status = pdh.PdhOpenQueryW(None, 0, ctypes.byref(self.h_query))
            if open_status != 0:
                self.pdh_error = f"PdhOpenQueryW failed with status {open_status}"
            else:
                ret1 = pdh.PdhAddEnglishCounterW(
                    self.h_query, r"\Processor Information(_Total)\% Processor Performance", 0, ctypes.byref(self.h_perf)
                )
                ret2 = pdh.PdhAddEnglishCounterW(
                    self.h_query, r"\Processor Information(_Total)\% Performance Limit", 0, ctypes.byref(self.h_limit)
                )
                if ret1 != 0 or ret2 != 0:
                    self.pdh_error = f"PDH counter initialization failed (performance={ret1}, limit={ret2})"
                else:
                    collect_status = pdh.PdhCollectQueryData(self.h_query)
                    if collect_status != 0:
                        self.pdh_error = f"PdhCollectQueryData initialization failed with status {collect_status}"
                    else:
                        self.pdh_error = None
                        self.initialized = True
        except Exception as exc:
            self.initialized = False
            self.pdh_error = f"PDH initialization exception: {exc}"

        self.prev_idle = wintypes.FILETIME()
        self.prev_kernel = wintypes.FILETIME()
        self.prev_user = wintypes.FILETIME()
        self.has_prev_system_times = bool(
            kernel32.GetSystemTimes(
                ctypes.byref(self.prev_idle),
                ctypes.byref(self.prev_kernel),
                ctypes.byref(self.prev_user),
            )
        )

    def sample(self) -> dict[str, Any]:
        sps = SYSTEM_POWER_STATUS()
        power_available = bool(kernel32.GetSystemPowerStatus(ctypes.byref(sps)))
        power_error = None
        ac_line = None
        batt_pct = None
        if power_available:
            ac_line = int(sps.ACLineStatus)
            batt_pct = int(sps.BatteryLifePercent)
            if ac_line not in (0, 1):
                power_available = False
                power_error = f"ACLineStatus is unknown ({ac_line})"
                ac_line = None
            if batt_pct > 100:
                power_available = False
                power_error = f"BatteryLifePercent is unknown ({batt_pct})"
                batt_pct = None
        else:
            power_error = "GetSystemPowerStatus call failed"

        perf_pct = None
        limit_pct = None
        performance_available = False
        performance_error = self.pdh_error
        if self.initialized:
            try:
                collect_status = pdh.PdhCollectQueryData(self.h_query)
                val_perf = PDH_FMT_COUNTERVALUE()
                val_limit = PDH_FMT_COUNTERVALUE()
                status_perf = pdh.PdhGetFormattedCounterValue(self.h_perf, 0x00000200, None, ctypes.byref(val_perf))
                status_limit = pdh.PdhGetFormattedCounterValue(self.h_limit, 0x00000200, None, ctypes.byref(val_limit))
                if collect_status != 0 or status_perf != 0 or status_limit != 0:
                    performance_error = f"PDH sample failed (collect={collect_status}, performance={status_perf}, limit={status_limit})"
                elif val_perf.CStatus not in (0, 1) or val_limit.CStatus not in (0, 1):
                    performance_error = f"PDH counter data invalid (performance={val_perf.CStatus}, limit={val_limit.CStatus})"
                elif not all(math.isfinite(n) for n in (val_perf.doubleValue, val_limit.doubleValue)):
                    performance_error = "PDH returned non-finite counter values"
                elif val_perf.doubleValue < 0 or not 0 <= val_limit.doubleValue <= 100:
                    performance_error = "PDH returned out-of-range counter values"
                else:
                    perf_pct = round(val_perf.doubleValue, 2)
                    limit_pct = round(val_limit.doubleValue, 2)
                    performance_available = True
                    performance_error = None
            except Exception as exc:
                performance_error = f"PDH sample exception: {exc}"

        curr_idle = wintypes.FILETIME()
        curr_kernel = wintypes.FILETIME()
        curr_user = wintypes.FILETIME()
        total_host_cpu_pct = None
        host_times_available = False
        host_times_error = None

        if kernel32.GetSystemTimes(
            ctypes.byref(curr_idle),
            ctypes.byref(curr_kernel),
            ctypes.byref(curr_user),
        ):
            if self.has_prev_system_times:
                def _ft_to_int(ft: wintypes.FILETIME) -> int:
                    return (ft.dwHighDateTime << 32) | ft.dwLowDateTime

                previous = tuple(_ft_to_int(ft) for ft in (self.prev_idle, self.prev_kernel, self.prev_user))
                current = tuple(_ft_to_int(ft) for ft in (curr_idle, curr_kernel, curr_user))
                try:
                    total_host_cpu_pct = calculate_host_cpu_percent(previous, current)
                    host_times_available = True
                except ValueError as exc:
                    host_times_error = str(exc)
            else:
                host_times_error = "No prior GetSystemTimes baseline is available"
            self.prev_idle = curr_idle
            self.prev_kernel = curr_kernel
            self.prev_user = curr_user
            self.has_prev_system_times = True
        else:
            host_times_error = "GetSystemTimes call failed"

        return {
            "sampledAtMs": round(time.time() * 1000),
            "acLineStatus": ac_line,
            "batteryLifePercent": batt_pct,
            "powerTelemetryAvailable": power_available,
            "powerTelemetryError": power_error,
            "processorPerformancePct": perf_pct,
            "performanceLimitPct": limit_pct,
            "performanceTelemetryAvailable": performance_available,
            "performanceTelemetryError": performance_error,
            "totalHostCpuPct": total_host_cpu_pct,
            "hostTimesAvailable": host_times_available,
            "hostTimesError": host_times_error,
        }

system_sampler = SystemTelemetrySampler()

class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", wintypes.DWORD),
        ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD),
        ("pcPriClassBase", wintypes.LONG),
        ("dwFlags", wintypes.DWORD),
        ("szExeFile", wintypes.WCHAR * 260),
    ]

class PROCESS_MEMORY_COUNTERS_EX(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
        ("PrivateUsage", ctypes.c_size_t),
    ]

class PROCESS_BASIC_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("ExitStatus", ctypes.c_ulonglong),
        ("PebBaseAddress", ctypes.c_void_p),
        ("AffinityMask", ctypes.c_ulonglong),
        ("BasePriority", ctypes.c_ulonglong),
        ("UniqueProcessId", ctypes.c_ulonglong),
        ("InheritedFromUniqueProcessId", ctypes.c_ulonglong),
    ]

class UNICODE_STRING(ctypes.Structure):
    _fields_ = [
        ("Length", wintypes.USHORT),
        ("MaximumLength", wintypes.USHORT),
        ("Buffer", ctypes.c_wchar_p),
    ]


def filetime_to_unix_epoch_ms(ft: wintypes.FILETIME) -> int:
    """Convert Windows 100-ns FILETIME since 1601-01-01 to Unix epoch ms."""
    val = (ft.dwHighDateTime << 32) + ft.dwLowDateTime
    # 116444736000000000 = 100-ns intervals between 1601-01-01 and 1970-01-01
    epoch_100ns = val - 116444736000000000
    return max(0, epoch_100ns // 10000)


def filetime_to_seconds(ft: wintypes.FILETIME) -> float:
    """Convert Windows 100-ns FILETIME to float seconds."""
    val = (ft.dwHighDateTime << 32) + ft.dwLowDateTime
    return val / 10_000_000.0


def read_process_command_line(h_proc: wintypes.HANDLE, peb_base: int) -> str:
    """Read command line string from process PEB."""
    if not peb_base:
        return ""
    try:
        # Read ProcessParameters pointer at PEB + 0x20
        params_ptr = ctypes.c_void_p()
        read_bytes = ctypes.c_size_t()
        if not kernel32.ReadProcessMemory(
            h_proc, ctypes.c_void_p(peb_base + 0x20), ctypes.byref(params_ptr), ctypes.sizeof(params_ptr), ctypes.byref(read_bytes)
        ) or not params_ptr.value:
            return ""

        # CommandLine UNICODE_STRING is at ProcessParameters + 0x70 on x64
        # Struct layout: Length (USHORT), MaximumLength (USHORT), Buffer (PWSTR at +8)
        cmd_len = wintypes.USHORT()
        kernel32.ReadProcessMemory(
            h_proc, ctypes.c_void_p(params_ptr.value + 0x70), ctypes.byref(cmd_len), ctypes.sizeof(cmd_len), ctypes.byref(read_bytes)
        )
        cmd_buf_ptr = ctypes.c_void_p()
        kernel32.ReadProcessMemory(
            h_proc, ctypes.c_void_p(params_ptr.value + 0x78), ctypes.byref(cmd_buf_ptr), ctypes.sizeof(cmd_buf_ptr), ctypes.byref(read_bytes)
        )
        if not cmd_buf_ptr.value or cmd_len.value <= 0:
            return ""

        char_count = min(cmd_len.value // 2, 4096)
        buf = (ctypes.c_wchar * char_count)()
        if kernel32.ReadProcessMemory(
            h_proc, cmd_buf_ptr, ctypes.byref(buf), ctypes.sizeof(buf), ctypes.byref(read_bytes)
        ):
            return buf.value
    except Exception:
        pass
    return ""


def get_all_processes_snapshot() -> dict[str, Any]:
    """Capture snapshot of all running processes via CreateToolhelp32Snapshot."""
    h_snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if h_snap == wintypes.HANDLE(-1).value or not h_snap:
        return {"ok": False, "complete": False, "error": "CreateToolhelp32Snapshot failed"}

    entries = []
    pe = PROCESSENTRY32W()
    pe.dwSize = ctypes.sizeof(PROCESSENTRY32W)
    complete = False
    error = None
    try:
        kernel32.SetLastError(0)
        if kernel32.Process32FirstW(h_snap, ctypes.byref(pe)):
            while True:
                entries.append({
                    "pid": int(pe.th32ProcessID),
                    "parentPid": int(pe.th32ParentProcessID),
                    "name": str(pe.szExeFile),
                })
                kernel32.SetLastError(0)
                if not kernel32.Process32NextW(h_snap, ctypes.byref(pe)):
                    last_error = int(kernel32.GetLastError())
                    complete = last_error == ERROR_NO_MORE_FILES
                    if not complete:
                        error = f"Process32NextW failed with Win32 error {last_error}"
                    break
        else:
            last_error = int(kernel32.GetLastError())
            complete = last_error == ERROR_NO_MORE_FILES
            if not complete:
                error = f"Process32FirstW failed with Win32 error {last_error}"
    finally:
        if not kernel32.CloseHandle(h_snap):
            complete = False
            error = error or f"CloseHandle failed with Win32 error {int(kernel32.GetLastError())}"

    return {"ok": complete, "complete": complete, "entries": entries, "error": error}


def discover_process_tree(root_pid: int) -> dict[str, Any]:
    """Recursively discover all legitimate descendants of root_pid and verified sidecars.
    
    Strictly excludes unrelated processes:
    - Traverses ParentProcessId recursively starting from root_pid.
    - Inspects Python processes to check if command line explicitly carries --parent-pid <root_pid>.
    - Rejects any process not verifiably linked to root_pid.
    """
    snapshot = get_all_processes_snapshot()
    if not snapshot.get("ok") or not snapshot.get("complete"):
        return {"ok": False, "error": snapshot.get("error") or "Process snapshot enumeration was incomplete"}
    all_procs = snapshot.get("entries", [])
    try:
        snapshot_pids = set(validate_process_snapshot(all_procs, True, root_pid))
    except (KeyError, TypeError, ValueError) as exc:
        return {"ok": False, "error": str(exc)}

    # Map parent -> children
    children_map: dict[int, list[dict[str, Any]]] = {}
    proc_by_pid: dict[int, dict[str, Any]] = {}
    for p in all_procs:
        proc_by_pid[p["pid"]] = p
        children_map.setdefault(p["parentPid"], []).append(p)

    if root_pid not in snapshot_pids:
        return {"ok": False, "error": f"Root PID {root_pid} is absent from the complete process snapshot"}

    # 1. Deterministic recursive descendant discovery
    discovered_pids = set()
    queue = [root_pid]
    discovered_pids.add(root_pid)

    while queue:
        curr = queue.pop(0)
        for child in children_map.get(curr, []):
            c_pid = child["pid"]
            if c_pid not in discovered_pids:
                discovered_pids.add(c_pid)
                queue.append(c_pid)

    # 2. Check any Python processes for explicit `--parent-pid <root_pid>` proof
    # (handles case where python launcher spawned detached or intermediate process)
    root_pid_flag = f"--parent-pid {root_pid}"
    for p in all_procs:
        p_name = p["name"].lower()
        if "python" in p_name and p["pid"] not in discovered_pids:
            h_proc = kernel32.OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, False, p["pid"])
            if h_proc:
                pbi = PROCESS_BASIC_INFORMATION()
                ret_len = ctypes.c_ulong()
                status = ntdll.NtQueryInformationProcess(h_proc, 0, ctypes.byref(pbi), ctypes.sizeof(pbi), ctypes.byref(ret_len))
                if status == 0 and pbi.PebBaseAddress:
                    cmdline = read_process_command_line(h_proc, pbi.PebBaseAddress)
                    if root_pid_flag in cmdline:
                        discovered_pids.add(p["pid"])
                        # Also add any children of this verified sidecar
                        sub_q = [p["pid"]]
                        while sub_q:
                            scurr = sub_q.pop(0)
                            for subchild in children_map.get(scurr, []):
                                if subchild["pid"] not in discovered_pids:
                                    discovered_pids.add(subchild["pid"])
                                    sub_q.append(subchild["pid"])
                kernel32.CloseHandle(h_proc)

    # 3. Read metadata (Name, CommandLine, CreationDate) for all discovered PIDs
    metadata_list = []
    for pid in sorted(discovered_pids):
        p_entry = proc_by_pid.get(pid, {"name": "unknown", "parentPid": 0})
        name = p_entry["name"]
        cmdline = ""
        creation_epoch_ms = 0

        h_proc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, False, pid)
        if h_proc:
            ft_create = wintypes.FILETIME()
            ft_exit = wintypes.FILETIME()
            ft_kernel = wintypes.FILETIME()
            ft_user = wintypes.FILETIME()
            if kernel32.GetProcessTimes(h_proc, ctypes.byref(ft_create), ctypes.byref(ft_exit), ctypes.byref(ft_kernel), ctypes.byref(ft_user)):
                creation_epoch_ms = filetime_to_unix_epoch_ms(ft_create)

            # Try to read command line for role classification
            pbi = PROCESS_BASIC_INFORMATION()
            ret_len = ctypes.c_ulong()
            if ntdll.NtQueryInformationProcess(h_proc, 0, ctypes.byref(pbi), ctypes.sizeof(pbi), ctypes.byref(ret_len)) == 0:
                cmdline = read_process_command_line(h_proc, pbi.PebBaseAddress)
            kernel32.CloseHandle(h_proc)

        # Format creation date compatible with existing parseWindowsProcessCreationDate parser
        # "/Date(1795088955235)/" or direct epoch ms
        creation_date_str = f"/Date({creation_epoch_ms})/" if creation_epoch_ms > 0 else ""

        metadata_list.append({
            "ProcessId": pid,
            "ParentProcessId": p_entry["parentPid"],
            "Name": name,
            "CommandLine": cmdline,
            "CreationDate": creation_date_str,
            "CreationEpochMs": creation_epoch_ms,
        })

    return {
        "ok": True,
        "enumerationComplete": True,
        "enumeratedProcessCount": len(all_procs),
        "allProcessPids": sorted(p["pid"] for p in all_procs),
        "allElectronPids": sorted(p["pid"] for p in all_procs if p["name"].lower() == "electron.exe"),
        "rootPid": root_pid,
        "trackedPids": sorted(discovered_pids),
        "processes": metadata_list,
    }


def sample_processes(pids: list[int]) -> dict[str, Any]:
    """Sample WorkingSet64, PrivateMemorySize64, and TotalProcessorTime for given PIDs.
    
    Sub-millisecond execution via direct Win32 GetProcessTimes and GetProcessMemoryInfo.
    """
    samples = []
    pmc = PROCESS_MEMORY_COUNTERS_EX()
    pmc.cb = ctypes.sizeof(pmc)
    ft_create = wintypes.FILETIME()
    ft_exit = wintypes.FILETIME()
    ft_kernel = wintypes.FILETIME()
    ft_user = wintypes.FILETIME()

    errors = []
    for pid in pids:
        h_proc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, False, pid)
        if not h_proc:
            errors.append({"pid": pid, "error": "OpenProcess failed; required PID is missing (exits are not exempted)"})
            continue

        try:
            got_times = kernel32.GetProcessTimes(
                h_proc, ctypes.byref(ft_create), ctypes.byref(ft_exit), ctypes.byref(ft_kernel), ctypes.byref(ft_user)
            )
            got_mem = psapi.GetProcessMemoryInfo(h_proc, ctypes.byref(pmc), ctypes.sizeof(pmc))

            if got_times and got_mem:
                kernel_sec = filetime_to_seconds(ft_kernel)
                user_sec = filetime_to_seconds(ft_user)
                total_sec = round(kernel_sec + user_sec, 6)

                samples.append({
                    "Id": pid,
                    "WorkingSet64": int(pmc.WorkingSetSize),
                    "PrivateMemorySize64": int(pmc.PrivateUsage),
                    "TotalProcessorTime": {
                        "TotalSeconds": total_sec,
                    },
                })
            else:
                errors.append({"pid": pid, "error": f"GetProcessTimes={bool(got_times)}, GetProcessMemoryInfo={bool(got_mem)}"})
        finally:
            kernel32.CloseHandle(h_proc)

    system_counters = system_sampler.sample()
    try:
        samples = validate_process_samples(pids, samples)
    except (KeyError, TypeError, ValueError) as exc:
        errors.append({"error": str(exc)})
    complete = not errors and len(samples) == len(set(pids))
    return {
        "ok": complete,
        "complete": complete,
        "requestedPids": sorted(set(pids)),
        "sampledPids": sorted(row["Id"] for row in samples),
        "missingPids": sorted(set(pids) - {row["Id"] for row in samples}),
        "errors": errors,
        "error": None if complete else "Process sample incomplete",
        "samples": samples,
        "systemCounters": system_counters,
    }


def run_stdio_worker():
    """Main stdio loop for persistent non-blocking sampler process."""
    # Ensure stdout/stdin are unbuffered
    sys.stdout.reconfigure(line_buffering=True)
    sys.stderr.reconfigure(line_buffering=True)

    # Signal ready
    ready_msg = json.dumps({"status": "READY", "pid": os.getpid()})
    sys.stdout.write(ready_msg + "\n")
    sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            action = req.get("action")
            if action == "ping":
                resp = {"ok": True, "pong": time.time()}
            elif action == "system":
                resp = {"ok": True, "systemCounters": system_sampler.sample()}
            elif action == "discover":
                root_pid = int(req.get("rootPid", 0))
                resp = discover_process_tree(root_pid)
            elif action == "sample":
                pids = [int(p) for p in req.get("pids", [])]
                resp = sample_processes(pids)
            elif action == "stop":
                resp = {"ok": True, "status": "STOPPING"}
                sys.stdout.write(json.dumps(resp) + "\n")
                sys.stdout.flush()
                break
            else:
                resp = {"error": f"Unknown action: {action}"}
        except Exception as exc:
            resp = {"error": f"Sampler exception: {str(exc)}"}

        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    run_stdio_worker()
