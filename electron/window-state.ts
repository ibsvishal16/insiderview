/**
 * Persistent Electron BrowserWindow Bounds & Maximize/Fullscreen Manager.
 *
 * Saves window position (x, y), normal dimensions (width, height), and maximized/fullscreen
 * flags atomically into `<userData>/window-state.json` and clamps restored coordinates
 * against currently connected displays so unplugged external monitors never strand the window.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, Display } from 'electron';

export interface PersistedWindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized: boolean;
  isFullScreen: boolean;
}

const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 900;
const MIN_WIDTH = 1024;
const MIN_HEIGHT = 680;
const WINDOW_STATE_FILENAME = 'window-state.json';

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.round(Math.max(min, Math.min(max, val)));
}

function findMatchingDisplayWorkArea(
  rect: { x: number; y: number; width: number; height: number },
  displays: ReadonlyArray<Pick<Display, 'workArea'>>,
): Display['workArea'] | null {
  if (!displays || displays.length === 0) return null;
  const minVisibleW = Math.min(120, rect.width);
  const minVisibleH = Math.min(80, rect.height);
  for (const d of displays) {
    const wa = d.workArea;
    if (!wa) continue;
    const overlapX = Math.min(rect.x + rect.width, wa.x + wa.width) - Math.max(rect.x, wa.x);
    const overlapY = Math.min(rect.y + rect.height, wa.y + wa.height) - Math.max(rect.y, wa.y);
    // Ensure titlebar drag strip stays reachable on the display as well
    const titlebarVisible = rect.y >= wa.y - 8 && rect.y + 40 <= wa.y + wa.height;
    if (overlapX >= minVisibleW && overlapY >= minVisibleH && titlebarVisible) {
      return wa;
    }
  }
  return null;
}

export function isWindowRectVisibleOnDisplays(
  rect: { x: number; y: number; width: number; height: number },
  displays: ReadonlyArray<Pick<Display, 'workArea'>>,
): boolean {
  if (!displays || displays.length === 0) return true;
  if (rect.x <= -30_000 || rect.y <= -30_000) return false;
  return findMatchingDisplayWorkArea(rect, displays) !== null;
}

export function loadPersistedWindowState(
  userDataPath: string,
  displays: ReadonlyArray<Pick<Display, 'workArea'>> = [],
): PersistedWindowState {
  const defaults: PersistedWindowState = {
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    isMaximized: false,
    isFullScreen: false,
  };
  try {
    const filePath = path.join(userDataPath, WINDOW_STATE_FILENAME);
    if (!fs.existsSync(filePath)) return defaults;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PersistedWindowState> | null;
    if (!parsed || typeof parsed !== 'object') return defaults;

    let width = clampNumber(parsed.width, MIN_WIDTH, 7680, DEFAULT_WIDTH);
    let height = clampNumber(parsed.height, MIN_HEIGHT, 4320, DEFAULT_HEIGHT);
    const hasCoords =
      typeof parsed.x === 'number' &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === 'number' &&
      Number.isFinite(parsed.y) &&
      parsed.x > -30_000 &&
      parsed.y > -30_000;

    const state: PersistedWindowState = {
      width,
      height,
      isMaximized: Boolean(parsed.isMaximized),
      isFullScreen: Boolean(parsed.isFullScreen),
    };

    if (hasCoords) {
      const candidate = { x: Math.round(parsed.x!), y: Math.round(parsed.y!), width, height };
      if (displays.length === 0) {
        state.x = candidate.x;
        state.y = candidate.y;
      } else {
        const matchedWa = findMatchingDisplayWorkArea(candidate, displays);
        if (matchedWa) {
          width = Math.max(MIN_WIDTH, Math.min(width, Math.max(MIN_WIDTH, matchedWa.width)));
          height = Math.max(MIN_HEIGHT, Math.min(height, Math.max(MIN_HEIGHT, matchedWa.height)));
          state.width = width;
          state.height = height;
          const maxSafeX = matchedWa.x + Math.max(0, matchedWa.width - width);
          const maxSafeY = matchedWa.y + Math.max(0, matchedWa.height - 80);
          state.x = Math.max(matchedWa.x, Math.min(maxSafeX, candidate.x));
          state.y = Math.max(matchedWa.y, Math.min(maxSafeY, candidate.y));
        }
      }
    }

    return state;
  } catch {
    return defaults;
  }
}

export function savePersistedWindowState(
  userDataPath: string,
  state: PersistedWindowState,
): void {
  const filePath = path.join(userDataPath, WINDOW_STATE_FILENAME);
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.mkdirSync(userDataPath, { recursive: true });
    const serialized = JSON.stringify(state, null, 2);
    fs.writeFileSync(tmpPath, serialized, 'utf-8');
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Windows NTFS AV/indexer transient EPERM/EBUSY fallback
      fs.writeFileSync(filePath, serialized, 'utf-8');
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore temp cleanup failure
      }
    }
  } catch {
    // Non-fatal: window state persistence should never block or crash app lifecycle
  }
}

export function attachWindowStatePersistence(
  win: BrowserWindow,
  userDataPath: string,
): () => void {
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const captureState = (): PersistedWindowState | null => {
    if (win.isDestroyed()) return null;
    // Never overwrite persisted bounds with Windows minimized sentinel coords (-32000, -32000)
    if (typeof win.isMinimized === 'function' && win.isMinimized()) return null;
    const isMaximized = win.isMaximized();
    const isFullScreen = win.isFullScreen();
    // Preserve normal (unmaximized) bounds so unmaximizing restores the user's exact size
    const bounds = isMaximized || isFullScreen ? win.getNormalBounds() : win.getBounds();
    if (!bounds || bounds.x <= -30_000 || bounds.y <= -30_000 || bounds.width < 100 || bounds.height < 100) {
      return null;
    }
    return {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(MIN_WIDTH, Math.round(bounds.width)),
      height: Math.max(MIN_HEIGHT, Math.round(bounds.height)),
      isMaximized,
      isFullScreen,
    };
  };

  const flushNow = () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const snapshot = captureState();
    if (snapshot) {
      savePersistedWindowState(userDataPath, snapshot);
    }
  };

  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const snapshot = captureState();
      if (snapshot) {
        savePersistedWindowState(userDataPath, snapshot);
      }
    }, 250);
    if (typeof (saveTimer as { unref?: () => void }).unref === 'function') {
      (saveTimer as { unref: () => void }).unref();
    }
  };

  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('maximize', scheduleSave);
  win.on('unmaximize', scheduleSave);
  win.on('enter-full-screen', scheduleSave);
  win.on('leave-full-screen', scheduleSave);
  win.on('close', flushNow);

  const dispose = () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!win.isDestroyed()) {
      win.removeListener('resize', scheduleSave);
      win.removeListener('move', scheduleSave);
      win.removeListener('maximize', scheduleSave);
      win.removeListener('unmaximize', scheduleSave);
      win.removeListener('enter-full-screen', scheduleSave);
      win.removeListener('leave-full-screen', scheduleSave);
      win.removeListener('close', flushNow);
    }
  };

  (dispose as (() => void) & { flushNow?: () => void }).flushNow = flushNow;
  return dispose;
}
