import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PanelErrorBoundary } from '../components/layout/PanelErrorBoundary';
import { backendClient } from '../services/backend-client';

const ThrowingChild: React.FC<{ shouldThrow: boolean }> = ({ shouldThrow }) => {
  if (shouldThrow) {
    throw new Error('Simulated modal undefined.length error');
  }
  return <div data-testid="healthy-child">Modal Healthy</div>;
};

describe('Permanent Crash-Proofing: PanelErrorBoundary & Local IPC Contract Normalization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as { insiderview?: unknown }).insiderview;
  });

  it('isolates modal crashes inside PanelErrorBoundary without unmounting sibling chart UI and recovers on Close/Retry', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onDismiss = vi.fn();
    let shouldThrow = true;

    const DynamicChild: React.FC = () => <ThrowingChild shouldThrow={shouldThrow} />;

    render(
      <div>
        <div data-testid="live-chart-sibling">Live Chart Running</div>
        <PanelErrorBoundary
          panelName="Python Studio"
          variant="modal"
          onDismiss={() => {
            shouldThrow = false;
            onDismiss();
          }}
        >
          <DynamicChild />
        </PanelErrorBoundary>
      </div>,
    );

    // Chart sibling stays 100% live while only the crashing modal shows recovery card
    expect(screen.getByTestId('live-chart-sibling')).toBeInTheDocument();
    expect(screen.getByTestId('panel-error-fallback-python-studio')).toBeInTheDocument();
    expect(screen.getByText('Simulated modal undefined.length error')).toBeInTheDocument();

    // Closing / recovering invokes onDismiss and restores healthy render cleanly
    fireEvent.click(screen.getByTestId('panel-error-close-python-studio'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('healthy-child')).toBeInTheDocument();
    errSpy.mockRestore();
  });

  it('isolates bottom strip crashes cleanly with inline Retry', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <PanelErrorBoundary panelName="Bottom Trading Panel" variant="strip">
        <ThrowingChild shouldThrow={true} />
      </PanelErrorBoundary>,
    );

    expect(screen.getByTestId('panel-error-fallback-bottom-trading-panel')).toBeInTheDocument();
    expect(screen.getByTestId('panel-error-retry-bottom-trading-panel')).toBeInTheDocument();
    errSpy.mockRestore();
  });

  it('normalizes partial/minimal standalone IPC responses in BackendClient so arrays are never undefined', async () => {
    (window as unknown as { insiderview: Record<string, unknown> }).insiderview = {
      scripts: {
        list: async () => ({ status: 'OK' }),
        save: async () => ({ status: 'OK' }),
        remove: async () => ({ status: 'OK' }),
        run: async () => ({ status: 'UNAVAILABLE', error: 'Disabled in local mode' }),
      },
      ai: {
        getConfig: async () => ({ provider: 'LOCAL' }),
        saveConfig: async () => ({ status: 'OK' }),
        chat: async () => ({ status: 'STANDALONE', reply: 'Offline help ready' }),
      },
    };

    const listRes = await backendClient.fetchPythonScripts();
    expect(Array.isArray(listRes.templates)).toBe(true);
    expect(Array.isArray(listRes.scripts)).toBe(true);

    const saveRes = await backendClient.savePythonScript({
      name: 'My Script',
      mode: 'indicator',
      code: 'plot(close)',
    });
    expect(saveRes.ok).toBe(true);
    expect(Array.isArray(saveRes.scripts)).toBe(true);

    const runRes = await backendClient.runPythonScript({
      code: 'plot(close)',
      candles: [],
    });
    expect(runRes.ok).toBe(false);
    expect(Array.isArray(runRes.plots)).toBe(true);
    expect(Array.isArray(runRes.markers)).toBe(true);
    expect(Array.isArray(runRes.logs)).toBe(true);

    const aiCfg = await backendClient.fetchAiConfig();
    expect(aiCfg.hasApiKey).toBe(false);
    expect(Array.isArray(aiCfg.supportedModels)).toBe(true);
    expect(aiCfg.supportedModels!.length).toBeGreaterThan(0);

    const aiChat = await backendClient.sendAiChat({ message: 'hello' });
    expect(aiChat.ok).toBe(true);
    expect(aiChat.reply).toBe('Offline help ready');
    expect(aiChat.modeUsed).toBe('normal');
  });
});
