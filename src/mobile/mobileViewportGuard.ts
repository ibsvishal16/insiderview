import { useEffect, useState } from 'react';

const KEYBOARD_HEIGHT_THRESHOLD_PX = 140;

function isTextInputElement(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit' && type !== 'range';
  }
  return el.isContentEditable;
}

/**
 * Tracks Android / iOS soft keyboard visibility via `window.visualViewport` and
 * automatically scrolls focused inputs cleanly above the keyboard so neither the
 * bottom tab bar nor the soft keyboard obscures text/lot/alert inputs on mobile.
 */
export function useMobileKeyboardVisible(enabled: boolean): boolean {
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      setKeyboardOpen(false);
      return;
    }

    let baselineHeight = window.innerHeight || 0;
    let lastIsLandscape = (window.innerWidth || 0) > (window.innerHeight || 0);
    let scrollTimer: ReturnType<typeof setTimeout> | null = null;

    const evaluateViewport = () => {
      const vv = window.visualViewport;
      const activeIsInput = isTextInputElement(document.activeElement);
      const currentH = vv ? vv.height : window.innerHeight;
      if (!activeIsInput && currentH > baselineHeight) {
        baselineHeight = currentH;
      }
      const heightDrop = baselineHeight - currentH;
      setKeyboardOpen(activeIsInput && heightDrop >= KEYBOARD_HEIGHT_THRESHOLD_PX);
    };

    const handleFocusIn = (ev: FocusEvent) => {
      const target = ev.target as Element | null;
      if (!isTextInputElement(target)) {
        setKeyboardOpen(false);
        return;
      }
      evaluateViewport();
      if (scrollTimer !== null) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        evaluateViewport();
        try {
          if (typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
        } catch {
          // Ignore unsupported smooth scroll options on older WebViews
        }
      }, 130);
    };

    const handleFocusOut = () => {
      if (scrollTimer !== null) {
        clearTimeout(scrollTimer);
        scrollTimer = null;
      }
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        evaluateViewport();
      }, 90);
    };

    const handleOrientationOrResize = () => {
      const currentW = window.innerWidth || 0;
      const currentH = window.innerHeight || 0;
      const nowIsLandscape = currentW > currentH;
      // Always reset baseline on portrait <-> landscape flip so focused inputs never lock keyboardOpen in landscape
      if (nowIsLandscape !== lastIsLandscape && currentH > 0) {
        lastIsLandscape = nowIsLandscape;
        baselineHeight = currentH;
      } else if (!isTextInputElement(document.activeElement) && currentH > 0) {
        baselineHeight = currentH;
      }
      evaluateViewport();
    };

    const vv = window.visualViewport;
    vv?.addEventListener('resize', evaluateViewport, { passive: true });
    window.addEventListener('resize', handleOrientationOrResize, { passive: true });
    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('focusout', handleFocusOut, true);

    return () => {
      if (scrollTimer !== null) clearTimeout(scrollTimer);
      vv?.removeEventListener('resize', evaluateViewport);
      window.removeEventListener('resize', handleOrientationOrResize);
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('focusout', handleFocusOut, true);
    };
  }, [enabled]);

  return keyboardOpen;
}

/**
 * Bounds long-lived quote/price lookup records across 30-min+ live mobile sessions
 * while guaranteeing protected keys (active symbol, favorites, open positions, pending orders)
 * are never evicted.
 */
export function pruneRecordWithPriorityKeys<T>(
  record: Record<string, T>,
  maxEntries: number,
  protectedKeys: Iterable<string>,
): Record<string, T> {
  const keys = Object.keys(record);
  if (keys.length <= maxEntries) return record;
  const protectedSet = new Set(protectedKeys);
  const next: Record<string, T> = {};
  let count = 0;

  for (const k of protectedSet) {
    if (Object.prototype.hasOwnProperty.call(record, k)) {
      next[k] = record[k];
      count += 1;
    }
  }
  // Keep most recently appended entries up to maxEntries
  for (let i = keys.length - 1; i >= 0 && count < maxEntries; i -= 1) {
    const k = keys[i];
    if (protectedSet.has(k)) continue;
    next[k] = record[k];
    count += 1;
  }
  return next;
}
