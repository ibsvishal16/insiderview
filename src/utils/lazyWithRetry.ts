import React, { createContext, lazy, useContext, type ComponentType, type LazyExoticComponent } from 'react';

export interface LazyWithRetryOptions {
  /** Number of automatic retry attempts before failing to ErrorBoundary (default: 2) */
  retries?: number;
  /** Base delay in ms between retries (default: 220ms, scales linearly) */
  retryDelayMs?: number;
  /** Optional friendly name for diagnostic logging */
  name?: string;
}

/**
 * Context incremented by PanelErrorBoundary whenever the user clicks Retry
 * (or resetKey changes). Allows lazyWithRetry to cache one lazy attempt per
 * retry epoch — avoiding React 19 uncommitted-Suspense retry storms while
 * guaranteeing a fresh dynamic import on explicit manual Retry.
 */
export const PanelRetryEpochContext = createContext<number>(0);

const isTestEnvironment = (): boolean =>
  typeof process !== 'undefined' &&
  (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');

export function isChunkLoadError(error: unknown): boolean {
  const msg = (
    error instanceof Error ? error.message : typeof error === 'string' ? error : String(error ?? '')
  ).toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('loading chunk') ||
    msg.includes('chunkloaderror') ||
    msg.includes('outdated optimize dep') ||
    msg.includes('failed to load module script')
  );
}

/**
 * Wraps React.lazy with automatic transient retry on dynamic chunk/module load failures
 * (e.g. Vite HMR dep re-optimization, temporary local dev hiccups, or stale edge cache).
 *
 * Keyed by PanelRetryEpochContext so:
 * 1. If all automatic retries fail in epoch N, React 19's internal render retry reuses
 *    the same rejected lazy reference and bubbles cleanly to PanelErrorBoundary once.
 * 2. When the user clicks "Retry" in PanelErrorBoundary, retryCount increments to N+1,
 *    creating a fresh lazy import that cleanly recovers without reloading Electron.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  options: LazyWithRetryOptions = {},
): LazyExoticComponent<T> {
  const maxRetries = Math.max(0, options.retries ?? 2);
  const baseDelayMs = isTestEnvironment() ? 5 : Math.max(50, options.retryDelayMs ?? 220);

  let cachedComponent: T | null = null;
  const epochLazyMap = new Map<number, LazyExoticComponent<T>>();

  const loadWithRetries = async (): Promise<{ default: T }> => {
    if (cachedComponent) {
      return { default: cachedComponent };
    }
    let lastError: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const mod = await importer();
        cachedComponent = mod.default;
        epochLazyMap.clear();
        return mod;
      } catch (err) {
        lastError = err;
        const canRetry = attempt < maxRetries && isChunkLoadError(err);
        if (!canRetry) {
          throw err;
        }
        if (options.name) {
          console.warn(
            `[lazyWithRetry:${options.name}] Dynamic import failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying...`,
            err,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * (attempt + 1)));
      }
    }
    throw lastError;
  };

  // Keyed by PanelErrorBoundary's monotonic epoch ID so:
  // 1. React 19 uncommitted-Suspense internal re-renders reuse the exact same lazy reference.
  // 2. Clicking Retry OR unmounting ("Back to Chart") & reopening allocates a brand-new epoch ID.
  // 3. Two concurrently mounted boundaries never collide on shared state.
  const getTargetForEpoch = (epoch: number): ComponentType<any> => {
    if (cachedComponent) {
      return cachedComponent;
    }
    let existing = epochLazyMap.get(epoch);
    if (!existing) {
      if (epochLazyMap.size >= 8) {
        const oldestKey = epochLazyMap.keys().next().value;
        if (oldestKey !== undefined) epochLazyMap.delete(oldestKey);
      }
      existing = lazy(() => loadWithRetries());
      epochLazyMap.set(epoch, existing);
    }
    return existing;
  };

  const RetryableLazyComponent = React.forwardRef<unknown, React.ComponentProps<T>>((props, ref) => {
    const retryEpoch = useContext(PanelRetryEpochContext);
    const Target = getTargetForEpoch(retryEpoch);
    return React.createElement(Target, { ...props, ref });
  });
  RetryableLazyComponent.displayName = options.name
    ? `RetryableLazy(${options.name})`
    : 'RetryableLazy';

  return RetryableLazyComponent as unknown as LazyExoticComponent<T>;
}
