import React, { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { PanelErrorBoundary } from '../components/layout/PanelErrorBoundary';
import { StartupSplash } from '../components/startup/StartupSplash';
import { AiAssistantModal, resetAiChatSessionCache } from '../components/ai/AiAssistantModal';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';

describe('AI Panel Recovery, Lazy Retry & Anti-Black-Screen Stability', () => {
  const originalInsiderview = (window as unknown as { insiderview?: unknown }).insiderview;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    resetAiChatSessionCache();
  });

  afterEach(() => {
    cleanup();
    (window as unknown as { insiderview?: unknown }).insiderview = originalInsiderview;
    vi.restoreAllMocks();
  });

  it('lazyWithRetry automatically recovers from transient dynamic import errors without tripping ErrorBoundary', async () => {
    let attempts = 0;
    const LazyPanel = lazyWithRetry(
      async () => {
        attempts += 1;
        if (attempts < 2) {
          throw new TypeError(
            'Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/components/ai/AiAssistantModal.tsx',
          );
        }
        return {
          default: () => <div data-testid="recovered-ai-panel">AI Ready</div>,
        };
      },
      { retries: 2, retryDelayMs: 5, name: 'TestAiPanel' },
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    render(
      <PanelErrorBoundary panelName="Insiderview AI">
        <Suspense fallback={<div>Loading…</div>}>
          <LazyPanel />
        </Suspense>
      </PanelErrorBoundary>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('recovered-ai-panel')).toBeTruthy();
    });
    expect(attempts).toBe(2);
    expect(screen.queryByTestId('panel-error-fallback-insiderview-ai')).toBeNull();
    warnSpy.mockRestore();
  });

  it('PanelErrorBoundary never reloads Electron Desktop on dynamic chunk failure and recovers on Retry click', async () => {
    // Simulate native Electron Desktop preload bridge (NOT __isWebRuntime)
    (window as unknown as { insiderview?: unknown }).insiderview = {
      __isWebRuntime: false,
      system: { getStatus: vi.fn() },
    };

    const reloadSpy = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, protocol: 'http:', reload: reloadSpy },
    });

    let attempts = 0;
    const LazyPanel = lazyWithRetry(
      async () => {
        attempts += 1;
        // Fail initial attempt + 1 automatic retry (= 2 attempts), then succeed on user Retry click
        if (attempts <= 2) {
          throw new TypeError(
            'Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/components/ai/AiAssistantModal.tsx',
          );
        }
        return {
          default: () => <div data-testid="ai-panel-after-manual-retry">AI Mounted After Retry</div>,
        };
      },
      { retries: 1, retryDelayMs: 5, name: 'RetryableAiPanel' },
    );

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      render(
        <div>
          <div data-testid="live-chart-sibling">Chart Stays Alive</div>
          <PanelErrorBoundary panelName="Insiderview AI">
            <Suspense fallback={<div>Loading…</div>}>
              <LazyPanel />
            </Suspense>
          </PanelErrorBoundary>
        </div>,
      );

      await waitFor(() => {
        expect(screen.getByTestId('panel-error-fallback-insiderview-ai')).toBeTruthy();
      });

      // Critical invariant: Desktop window MUST NOT be reloaded (prevents solid #040508 black screen)
      expect(reloadSpy).not.toHaveBeenCalled();
      expect(window.sessionStorage.getItem('insiderview:chunk-reload-ts')).toBeNull();
      expect(screen.getByTestId('live-chart-sibling')).toBeTruthy();

      // Clicking Retry re-imports the lazy component cleanly in-place without reloading the app
      fireEvent.click(screen.getByTestId('panel-error-retry-insiderview-ai'));

      await waitFor(() => {
        expect(screen.getByTestId('ai-panel-after-manual-retry')).toBeTruthy();
      });
      expect(reloadSpy).not.toHaveBeenCalled();
      expect(attempts).toBe(3);
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
      errSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('StartupSplash completes reliably under React StrictMode without getting stuck', async () => {
    (window as unknown as { insiderview?: unknown }).insiderview = {
      __isWebRuntime: false,
      system: {
        getStatus: vi.fn().mockResolvedValue({ state: 'CONNECTED', errorMessage: null }),
        onStatusChanged: vi.fn(() => () => {}),
      },
      instruments: {
        list: vi.fn().mockResolvedValue({ count: 0, instruments: [] }),
      },
    };

    vi.spyOn(backendClient, 'getAuthSession').mockResolvedValue({
      authenticated: true,
      hasRegisteredUsers: true,
      user: { id: 'u1', email: 'trader@test.dev', fullName: 'Trader', role: 'USER' } as never,
    });

    const onSessionResolved = vi.fn();
    const onComplete = vi.fn();

    render(
      <React.StrictMode>
        <StartupSplash onSessionResolved={onSessionResolved} onComplete={onComplete} />
      </React.StrictMode>,
    );

    await waitFor(
      () => {
        expect(onComplete).toHaveBeenCalledTimes(1);
      },
      { timeout: 3000 },
    );
    expect(onSessionResolved).toHaveBeenCalled();
  });

  it('AiAssistantModal renders cleanly with corrupted localStorage chat history and rejected fetchAiConfig', async () => {
    const storeMap = new Map<string, string>();
    const originalLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (storeMap.has(k) ? storeMap.get(k)! : null),
        setItem: (k: string, v: string) => {
          storeMap.set(k, String(v));
        },
        removeItem: (k: string) => {
          storeMap.delete(k);
        },
        clear: () => {
          storeMap.clear();
        },
      },
    });

    try {
      // Seed corrupt persisted chat messages that would previously throw TypeError on .toFixed() or .map()
      window.localStorage.setItem(
        'insiderview_ai_chat_history_v1',
        JSON.stringify([
          { id: 'u-1', role: 'user', text: 'Create a strategy' },
          {
            id: 'a-1',
            role: 'assistant',
            text: 'Here is your strategy',
            suggestedCode: 'plot(ema(close, 9))',
            suggestedMode: 'backtest',
            followUps: 'not-an-array',
            liveBacktestSummary: {
              netProfitPct: null,
              profitFactor: undefined,
              winRatePct: 'NaN',
              maxDrawdownPct: null,
              totalTrades: null,
              symbol: 'ETHUSD',
              timeframe: '1m',
            },
            liveStrategyBuild: {
              phase: 'thinking',
              scriptName: 'Broken Persisted Build',
              statusText: 'Thinking',
              thoughts: null,
              codePreview: null,
              visibleLines: 'bad',
              elapsedSec: null,
              problemCount: null,
              compiledOk: false,
            },
          },
        ]),
      );

      vi.spyOn(backendClient, 'fetchAiConfig').mockRejectedValue(new Error('IPC ai:get-config unavailable'));
      useAppStore.getState().setAiAssistantOpen(true);

      render(
        <PanelErrorBoundary panelName="Insiderview AI">
          <AiAssistantModal dockSide="right" />
        </PanelErrorBoundary>,
      );

      await waitFor(() => {
        expect(screen.getByTestId('ai-assistant-modal')).toBeTruthy();
      });
      expect(screen.queryByTestId('panel-error-fallback-insiderview-ai')).toBeNull();
      expect(screen.getByTestId('ai-live-strategy-card')).toBeTruthy();
    } finally {
      if (originalLocalStorage) {
        Object.defineProperty(window, 'localStorage', originalLocalStorage);
      }
    }
  });
});
