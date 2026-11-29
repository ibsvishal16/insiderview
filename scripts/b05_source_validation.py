"""Pure validation helpers shared by B05 telemetry and isolated unit tests."""

from __future__ import annotations

import math
from typing import Any


def validate_process_snapshot(entries: list[dict[str, Any]], complete: bool, root_pid: int) -> list[int]:
    if not complete:
        raise ValueError("Process snapshot enumeration was incomplete")
    if not entries:
        raise ValueError("Process snapshot was empty")
    pids = [int(entry["pid"]) for entry in entries]
    if len(pids) != len(set(pids)):
        raise ValueError("Process snapshot contains duplicate PIDs")
    if root_pid not in pids:
        raise ValueError(f"Root PID {root_pid} is absent from the complete process snapshot")
    return pids


def calculate_host_cpu_percent(previous: tuple[int, int, int], current: tuple[int, int, int]) -> float:
    """Calculate host CPU percent from (idle, kernel, user) FILETIME units."""
    deltas = tuple(now - before for before, now in zip(previous, current))
    d_idle, d_kernel, d_user = deltas
    if min(deltas) < 0:
        raise ValueError("Non-monotonic GetSystemTimes counter delta")
    total_system = d_kernel + d_user
    busy_system = total_system - d_idle
    if total_system <= 0:
        raise ValueError("GetSystemTimes total delta is zero or negative")
    if busy_system < 0:
        raise ValueError("GetSystemTimes busy delta is negative")
    if busy_system > total_system:
        raise ValueError("GetSystemTimes busy delta exceeds total delta")
    return round((busy_system / total_system) * 100.0, 2)


def validate_process_samples(required_pids: list[int], samples: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Require one valid sample per requested PID; process exits fail this sample explicitly."""
    expected = {int(pid) for pid in required_pids}
    found: dict[int, dict[str, Any]] = {}
    for sample in samples:
        pid = int(sample["Id"])
        if pid in found:
            raise ValueError(f"Duplicate process sample for PID {pid}")
        if pid not in expected:
            raise ValueError(f"Unexpected process sample for PID {pid}")
        cpu = sample["TotalProcessorTime"]["TotalSeconds"]
        ws = sample["WorkingSet64"]
        private = sample["PrivateMemorySize64"]
        if (isinstance(cpu, bool) or not isinstance(cpu, (int, float)) or not math.isfinite(cpu) or cpu < 0 or
                isinstance(ws, bool) or not isinstance(ws, int) or ws < 0 or
                isinstance(private, bool) or not isinstance(private, int) or private < 0):
            raise ValueError(f"Invalid process sample values for PID {pid}")
        found[pid] = sample
    missing = sorted(expected - found.keys())
    if missing:
        raise ValueError(f"Missing required process samples for PIDs {missing}")
    return [found[pid] for pid in sorted(expected)]


def validate_telemetry_value(value: Any, low: float, high: float | None = None) -> float:
    """Validate a required numeric measurement without inventing a fallback."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("Required telemetry measurement is unavailable or invalid")
    if value < low or (high is not None and value > high):
        raise ValueError("Required telemetry measurement is outside its valid range")
    return float(value)
