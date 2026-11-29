"""Hardware-Aware Backend Performance Profiles & Execution Parameters (ISTS-4.4).

Provides hardware-adaptive performance tuning profiles:
- 'low-resource': Minimized memory footprint, smaller database batches, and frequent
  event-loop cooperative yields to guarantee responsiveness on entry-level host CPUs.
- 'balanced': Standard production configuration balancing throughput and latency.
- 'high-performance': Maximized burst ingestion throughput, larger database batches,
  and extended memory caching for multi-core / high-spec workstations.

Integrates with the 3-tier frontend profiles established in ISTS-4.3.
"""

from __future__ import annotations

from dataclasses import dataclass
import os
import sys
from typing import Literal

BackendPerformanceProfileType = Literal["low-resource", "balanced", "high-performance"]


@dataclass(frozen=True)
class BackendPerformanceConfig:
    """Immutable tuning parameters for a backend execution profile."""

    profile_type: BackendPerformanceProfileType
    consumer_drain_batch_size: int
    yield_delay_seconds: float
    persistence_batch_size: int
    max_buffer_events: int
    max_buffer_bytes: int
    event_loop_lag_target_ms: float
    orderbook_cache_ttl_ms: int


# Pre-defined configuration profiles matching hardware capabilities
LOW_RESOURCE_CONFIG = BackendPerformanceConfig(
    profile_type="low-resource",
    consumer_drain_batch_size=8,
    yield_delay_seconds=0.001,
    persistence_batch_size=25,
    max_buffer_events=500,
    max_buffer_bytes=512 * 1024,  # 512 KiB
    event_loop_lag_target_ms=20.0,
    orderbook_cache_ttl_ms=250,
)

BALANCED_CONFIG = BackendPerformanceConfig(
    profile_type="balanced",
    consumer_drain_batch_size=16,
    yield_delay_seconds=0.0,
    persistence_batch_size=100,
    max_buffer_events=1000,
    max_buffer_bytes=1024 * 1024,  # 1 MiB
    event_loop_lag_target_ms=15.0,
    orderbook_cache_ttl_ms=250,
)

HIGH_PERFORMANCE_CONFIG = BackendPerformanceConfig(
    profile_type="high-performance",
    consumer_drain_batch_size=32,
    yield_delay_seconds=0.0,
    persistence_batch_size=250,
    max_buffer_events=2000,
    max_buffer_bytes=2 * 1024 * 1024,  # 2 MiB
    event_loop_lag_target_ms=10.0,
    orderbook_cache_ttl_ms=250,
)

PROFILES: dict[BackendPerformanceProfileType, BackendPerformanceConfig] = {
    "low-resource": LOW_RESOURCE_CONFIG,
    "balanced": BALANCED_CONFIG,
    "high-performance": HIGH_PERFORMANCE_CONFIG,
}


def detect_optimal_hardware_profile() -> BackendPerformanceProfileType:
    """Detect host CPU and RAM to automatically select the optimal profile."""
    # Check explicit environment override first
    env_profile = os.environ.get("INSIDERVIEW_PERFORMANCE_PROFILE", "").lower().strip()
    if env_profile in PROFILES:
        return env_profile  # type: ignore

    cpu_cores = os.cpu_count() or 4
    total_ram_gb = 8.0
    if sys.platform == "win32":
        try:
            import ctypes
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("sullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat))
            total_ram_gb = stat.ullTotalPhys / (1024 ** 3)
        except Exception:
            total_ram_gb = 8.0

    if cpu_cores <= 2 or total_ram_gb < 6.0:
        return "low-resource"
    elif cpu_cores >= 8 and total_ram_gb >= 14.0:
        return "high-performance"
    else:
        return "balanced"


# Module-level active profile tracking
_ACTIVE_PROFILE_NAME: BackendPerformanceProfileType = detect_optimal_hardware_profile()


def get_active_performance_config() -> BackendPerformanceConfig:
    """Return the active configuration parameters."""
    return PROFILES.get(_ACTIVE_PROFILE_NAME, BALANCED_CONFIG)


def get_active_profile_name() -> BackendPerformanceProfileType:
    """Return the active profile identifier."""
    return _ACTIVE_PROFILE_NAME


def set_active_performance_profile(profile_name: BackendPerformanceProfileType) -> BackendPerformanceConfig:
    """Set the active execution profile."""
    global _ACTIVE_PROFILE_NAME
    if profile_name not in PROFILES:
        raise ValueError(f"Unknown performance profile: {profile_name!r}. Expected one of {list(PROFILES.keys())}")
    _ACTIVE_PROFILE_NAME = profile_name
    return PROFILES[profile_name]
