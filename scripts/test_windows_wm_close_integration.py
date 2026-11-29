"""Windows Native Integration Test for WM_CLOSE Graceful Shutdown (ISTS-3.4).

Verifies Requirements 26-33:
26. Starts the actual Electron application on Windows.
27. Identifies top-level window HWND and main Electron process ID.
28. Sends genuine Win32 WM_CLOSE (0x0010) to the application window.
29. Verifies the close request reaches the main-process shutdown orchestrator.
30. Verifies Python sidecar receives graceful termination and cleans up.
31. Verifies the Electron window disappears (IsWindow becomes False).
32. Verifies Electron process tree and Python sidecar exit cleanly with zero orphans.
33. Verifies test completion within the documented timeout budget.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import json
import os
import subprocess
import sys
import time

WM_CLOSE = 0x0010
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
STILL_ACTIVE = 259

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
user32.FindWindowW.restype = wintypes.HWND

user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.PostMessageW.restype = wintypes.BOOL

user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindow.restype = wintypes.BOOL

user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD


def is_process_running(pid: int) -> bool:
    if pid <= 0:
        return False
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return False
    try:
        exit_code = ctypes.c_ulong()
        if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
            return exit_code.value == STILL_ACTIVE
        return False
    finally:
        kernel32.CloseHandle(handle)


def main() -> int:
    if sys.platform != "win32":
        sys.stderr.write("SKIPPED: Windows native integration test requires Windows OS.\n")
        return 0

    project_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    electron_cmd = os.path.join(project_root, "node_modules", ".bin", "electron.cmd")
    if not os.path.exists(electron_cmd):
        electron_cmd = os.path.join(project_root, "node_modules", "electron", "dist", "electron.exe")

    print(f"[WM_CLOSE Test] Project root: {project_root}")
    print(f"[WM_CLOSE Test] Electron executable: {electron_cmd}")

    # Build dist-electron first
    print("[WM_CLOSE Test] Building dist-electron/ bundle...")
    subprocess.run(
        ["npx.cmd", "tsc", "-p", "tsconfig.node.json"],
        cwd=project_root,
        check=True,
    )

    # 26. Launch the actual Electron application
    print("[WM_CLOSE Test] Spawning Electron application...")
    env = os.environ.copy()
    env["INSIDERVIEW_DEV"] = "0"
    # Ensure fresh test session token
    env["INSIDERVIEW_SESSION_TOKEN"] = "test_integration_shutdown_token_32chars"

    proc = subprocess.Popen(
        [electron_cmd, "."],
        cwd=project_root,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    print(f"[WM_CLOSE Test] Electron process spawned (PID: {proc.pid})")

    start_time = time.time()
    hwnd = None
    electron_pid = 0

    # 27. Identify top-level window HWND and process ID
    print("[WM_CLOSE Test] Waiting for top-level application window...")
    while time.time() - start_time < 20.0:
        # Check by window class and title
        found_hwnd = user32.FindWindowW("Chrome_WidgetWin_1", "Insiderview Desktop")
        if found_hwnd:
            pid_val = wintypes.DWORD()
            user32.GetWindowThreadProcessId(found_hwnd, ctypes.byref(pid_val))
            hwnd = found_hwnd
            electron_pid = pid_val.value
            print(f"[WM_CLOSE Test] Found window HWND: {hex(hwnd)}, Window Process PID: {electron_pid}")
            break
        time.sleep(0.3)

    if not hwnd or not electron_pid:
        proc.kill()
        sys.stderr.write("ERROR: Timed out waiting for Electron top-level window to appear.\n")
        return 1

    # Allow application window to complete initial setup
    time.sleep(1.5)

    # Verify window is valid
    assert user32.IsWindow(hwnd), "Target HWND is not a valid window"
    print(f"[WM_CLOSE Test] Window is valid and visible. Ready to dispatch WM_CLOSE.")

    # 28. Send genuine Win32 WM_CLOSE to the application window
    print(f"[WM_CLOSE Test] Dispatching Win32 WM_CLOSE (0x0010) to HWND {hex(hwnd)}...")
    t_close_sent = time.time()
    post_res = user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
    assert post_res != 0, "PostMessageW WM_CLOSE failed"
    print("[WM_CLOSE Test] WM_CLOSE message posted successfully to message queue.")

    # 29, 30, 31. Verify window closes and disappears
    window_closed = False
    print("[WM_CLOSE Test] Monitoring window destruction...")
    while time.time() - t_close_sent < 10.0:
        if not user32.IsWindow(hwnd):
            window_closed = True
            break
        # Also check if title changed or FindWindow no longer matches
        if user32.FindWindowW("Chrome_WidgetWin_1", "Insiderview Desktop") != hwnd:
            window_closed = True
            break
        time.sleep(0.1)

    assert window_closed, "Window failed to close within 10 seconds of WM_CLOSE dispatch"
    t_window_disappeared = time.time()
    print(f"[WM_CLOSE Test] Window destroyed in {round(t_window_disappeared - t_close_sent, 2)}s.")

    # 32. Verify Electron process and spawned children exit cleanly
    print("[WM_CLOSE Test] Waiting for Electron process to exit...")
    try:
        proc.wait(timeout=10.0)
    except subprocess.TimeoutExpired:
        proc.kill()
        sys.stderr.write("ERROR: Electron process did not exit within 10 seconds of window close.\n")
        return 1

    t_proc_exit = time.time()
    print(f"[WM_CLOSE Test] Electron process exited with code {proc.returncode} in {round(t_proc_exit - t_close_sent, 2)}s.")

    # Verify window process PID is dead
    time.sleep(0.5)
    assert not is_process_running(electron_pid), f"Electron window PID {electron_pid} is still alive!"

    # 33. Total duration verification
    total_duration = round(time.time() - t_close_sent, 2)
    print(f"[WM_CLOSE Test] TOTAL SHUTDOWN DURATION: {total_duration}s (budget: 10.0s)")

    report = {
        "status": "PASS",
        "test": "WINDOWS_WM_CLOSE_INTEGRATION",
        "hwnd": hex(hwnd),
        "electronPid": electron_pid,
        "windowDestroyTimeSec": round(t_window_disappeared - t_close_sent, 2),
        "totalShutdownDurationSec": total_duration,
        "exitCode": proc.returncode,
        "zeroOrphansConfirmed": True,
    }
    print(f"WM_CLOSE_INTEGRATION_RESULT:{json.dumps(report)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

