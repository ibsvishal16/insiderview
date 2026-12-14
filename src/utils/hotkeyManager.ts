export type HotkeyCategory = 'trading' | 'orderflow' | 'window';

export type HotkeyActionId =
  | 'trade.buyMarket'
  | 'trade.sellMarket'
  | 'trade.flattenAll'
  | 'trade.cancelAllOrders'
  | 'trade.breakeven'
  | 'trade.reversePosition'
  | 'trade.toggleAtm'
  | 'chart.toggleFootprint'
  | 'chart.toggleClusterSearch'
  | 'chart.toggleDynamicLevels'
  | 'chart.toggleIcebergAbsorption'
  | 'chart.toggleVolumeProfile'
  | 'chart.toggleReplay'
  | 'ui.openHotkeys';

export interface HotkeyActionDefinition {
  id: HotkeyActionId;
  label: string;
  description: string;
  category: HotkeyCategory;
  defaultCombo: string;
}

export type HotkeyBindingMap = Record<HotkeyActionId, string>;

export const HOTKEY_ACTION_CATALOG: readonly HotkeyActionDefinition[] = [
  // Trading Execution
  {
    id: 'trade.buyMarket',
    label: 'Buy Market',
    description: 'Send Market BUY order via active account & Risk Manager',
    category: 'trading',
    defaultCombo: 'Shift+B',
  },
  {
    id: 'trade.sellMarket',
    label: 'Sell Market',
    description: 'Send Market SELL order via active account & Risk Manager',
    category: 'trading',
    defaultCombo: 'Shift+S',
  },
  {
    id: 'trade.flattenAll',
    label: 'Flatten Position & Cancel',
    description: 'Close active position at market and cancel working orders',
    category: 'trading',
    defaultCombo: 'Shift+X',
  },
  {
    id: 'trade.cancelAllOrders',
    label: 'Cancel Working Orders',
    description: 'Cancel all open limit/stop orders for active symbol',
    category: 'trading',
    defaultCombo: 'Shift+C',
  },
  {
    id: 'trade.breakeven',
    label: 'Move SL to Breakeven',
    description: 'Move active position stop-loss to entry when in profit',
    category: 'trading',
    defaultCombo: 'Shift+E',
  },
  {
    id: 'trade.reversePosition',
    label: 'Reverse Position',
    description: 'Close active position and open opposite side at market',
    category: 'trading',
    defaultCombo: 'Shift+R',
  },
  {
    id: 'trade.toggleAtm',
    label: 'Toggle Auto SL/TP ATM',
    description: 'Enable or disable automatic SL/TP/BE/Trailing ATM engine',
    category: 'trading',
    defaultCombo: 'Alt+A',
  },

  // Orderflow & Chart
  {
    id: 'chart.toggleFootprint',
    label: 'Toggle Footprint Clusters',
    description: 'Switch Footprint Bid/Ask cluster overlay ON or OFF',
    category: 'orderflow',
    defaultCombo: 'Alt+F',
  },
  {
    id: 'chart.toggleClusterSearch',
    label: 'Toggle Cluster Search',
    description: 'Toggle standalone ATAS Cluster Search markers on chart',
    category: 'orderflow',
    defaultCombo: 'Alt+C',
  },
  {
    id: 'chart.toggleDynamicLevels',
    label: 'Toggle Dynamic Levels',
    description: 'Toggle session Developing POC / VAH / VAL channel',
    category: 'orderflow',
    defaultCombo: 'Alt+D',
  },
  {
    id: 'chart.toggleIcebergAbsorption',
    label: 'Toggle Passive Absorption (ABS)',
    description: 'Toggle passive institutional limit absorption (ABS) chart markers',
    category: 'orderflow',
    defaultCombo: 'Alt+I',
  },
  {
    id: 'chart.toggleVolumeProfile',
    label: 'Toggle Volume Profile (VRVP)',
    description: 'Toggle Visible Range Volume Profile overlay',
    category: 'orderflow',
    defaultCombo: 'Alt+V',
  },
  {
    id: 'chart.toggleReplay',
    label: 'Toggle Market Replay',
    description: 'Start Replay bar selection or exit active Market Replay',
    category: 'orderflow',
    defaultCombo: 'Alt+R',
  },

  // Multi-Monitor Windows & UI
  {
    id: 'ui.openHotkeys',
    label: 'Open Hotkey Manager',
    description: 'Open or close the Institutional Hotkey Manager modal',
    category: 'window',
    defaultCombo: 'Ctrl+Shift+K',
  },
];

export const DEFAULT_HOTKEY_BINDINGS: HotkeyBindingMap = HOTKEY_ACTION_CATALOG.reduce(
  (acc, item) => {
    acc[item.id] = item.defaultCombo;
    return acc;
  },
  {} as HotkeyBindingMap,
);

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);
const DISALLOWED_BARE_KEYS = new Set([
  'Enter',
  'Tab',
  'Space',
  ' ',
  'Escape',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

/**
 * Prevents accidental binding of bare unmodified keys (e.g., `B`, `1`, `Enter`, `Tab`, `Space`).
 * Allows either a modifier combo (`Ctrl` / `Alt` / `Shift` / `Meta` + key) or Function keys (`F1`–`F12`).
 */
export function isAllowedHotkeyEvent(e: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): boolean {
  if (!e.key || MODIFIER_KEYS.has(e.key)) return false;
  const hasModifier = Boolean(e.ctrlKey || e.altKey || e.shiftKey || e.metaKey);
  if (!hasModifier) {
    if (DISALLOWED_BARE_KEYS.has(e.key)) return false;
    return /^F([1-9]|1[0-2])$/i.test(e.key);
  }
  // Even with Shift alone, block Shift+Tab / Shift+Enter / Shift+Space
  if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && DISALLOWED_BARE_KEYS.has(e.key)) {
    return false;
  }
  return true;
}

export function normalizeComboString(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const parts = raw
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let mainKey = '';

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') ctrl = true;
    else if (lower === 'alt' || lower === 'option') alt = true;
    else if (lower === 'shift') shift = true;
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command') meta = true;
    else mainKey = part.length === 1 ? part.toUpperCase() : part;
  }

  if (!mainKey) return '';
  const ordered: string[] = [];
  if (ctrl) ordered.push('Ctrl');
  if (alt) ordered.push('Alt');
  if (shift) ordered.push('Shift');
  if (meta) ordered.push('Meta');
  ordered.push(mainKey);
  return ordered.join('+');
}

export function formatKeyboardEventCombo(e: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): string {
  if (!e.key || MODIFIER_KEYS.has(e.key)) return '';

  // Normalize key from physical code for letter/digit keys (avoids Alt/Shift mangling on macOS/international layouts)
  let mainKey = e.key;
  if (e.code && /^Key[A-Z]$/.test(e.code)) {
    mainKey = e.code.slice(3);
  } else if (e.code && /^Digit[0-9]$/.test(e.code)) {
    mainKey = e.code.slice(5);
  } else if (mainKey === ' ') {
    mainKey = 'Space';
  } else if (mainKey.length === 1) {
    mainKey = mainKey.toUpperCase();
  }

  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  parts.push(mainKey);
  return parts.join('+');
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const el = target as HTMLElement;
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

export function matchHotkeyAction(
  e: {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
    target?: EventTarget | null;
  },
  bindings: HotkeyBindingMap,
): HotkeyActionId | null {
  if (isEditableEventTarget(e.target ?? null)) return null;
  const combo = formatKeyboardEventCombo(e);
  if (!combo) return null;

  for (const def of HOTKEY_ACTION_CATALOG) {
    const bound = normalizeComboString(bindings[def.id]);
    if (bound && bound === combo) {
      return def.id;
    }
  }
  return null;
}

export function detectHotkeyConflicts(bindings: HotkeyBindingMap): Map<string, HotkeyActionId[]> {
  const byCombo = new Map<string, HotkeyActionId[]>();
  for (const def of HOTKEY_ACTION_CATALOG) {
    const combo = normalizeComboString(bindings[def.id]);
    if (!combo) continue;
    const arr = byCombo.get(combo) ?? [];
    arr.push(def.id);
    byCombo.set(combo, arr);
  }
  const conflicts = new Map<string, HotkeyActionId[]>();
  byCombo.forEach((ids, combo) => {
    if (ids.length > 1) {
      conflicts.set(combo, ids);
    }
  });
  return conflicts;
}

export function sanitizeHotkeyBindings(raw: unknown): HotkeyBindingMap {
  const merged: HotkeyBindingMap = { ...DEFAULT_HOTKEY_BINDINGS };
  if (!raw || typeof raw !== 'object') return merged;
  const obj = raw as Record<string, unknown>;
  for (const def of HOTKEY_ACTION_CATALOG) {
    if (typeof obj[def.id] === 'string') {
      merged[def.id] = obj[def.id] === '' ? '' : normalizeComboString(obj[def.id] as string);
    }
  }
  return merged;
}
