import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AboutModal } from '../components/help/AboutModal';
import { UserProfileMenu } from '../components/layout/UserProfileMenu';
import { useAppStore } from '../store/useAppStore';

describe('AboutModal (VS Code-style About Insiderview Dialog)', () => {
  beforeEach(() => {
    useAppStore.setState({
      isAboutModalOpen: false,
      appTheme: 'dark',
    });
  });

  it('opens from UserProfileMenu, loads Electron runtime info, copies plain text, and closes on OK', async () => {
    const mockGetAboutInfo = vi.fn().mockResolvedValue({
      appName: 'Insiderview Desktop',
      version: '0.2.0-beta.4',
      setupType: 'user setup',
      commit: '568254cd2a1947887c891ed05d1908c1e655f55d',
      date: '2026-12-10T12:50:52+05:30',
      electron: '35.0.0',
      electronBuildId: '16141353',
      chromium: '134.0.6998.88',
      node: '22.13.0',
      v8: '13.4.114-electron.0',
      chartEngine: '0.2.0-beta.4',
      duckdb: '2.0.1-r.1',
      os: 'Windows_NT x64 10.0.26300',
    });

    const prevBridge = (window as unknown as { insiderview?: unknown }).insiderview;
    (window as unknown as { insiderview?: unknown }).insiderview = {
      system: {
        getAboutInfo: mockGetAboutInfo,
      },
    };

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      render(
        <>
          <UserProfileMenu />
          <AboutModal />
        </>,
      );

      // Open Account menu -> click About Insiderview
      fireEvent.click(screen.getByTestId('titlebar-user-badge'));
      fireEvent.click(screen.getByTestId('menu-about-insiderview-btn'));

      expect(useAppStore.getState().isAboutModalOpen).toBe(true);
      await waitFor(() => {
        expect(mockGetAboutInfo).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('about-modal-details').textContent).toContain(
          'Version: 0.2.0-beta.4 (user setup)',
        );
      });

      const detailsText = screen.getByTestId('about-modal-details').textContent || '';
      expect(detailsText).toContain('Commit: 568254cd2a1947887c891ed05d1908c1e655f55d');
      expect(detailsText).toContain('Electron: 35.0.0');
      expect(detailsText).toContain('ElectronBuildId: 16141353');
      expect(detailsText).toContain('Chromium: 134.0.6998.88');
      expect(detailsText).toContain('Node.js: 22.13.0');
      expect(detailsText).toContain('V8: 13.4.114-electron.0');
      expect(detailsText).toContain('@insiderview/chart-engine: 0.2.0-beta.4');
      expect(detailsText).toContain('@duckdb/node-api: 2.0.1-r.1');
      expect(detailsText).toContain('OS: Windows_NT x64 10.0.26300');

      // Copy button copies exact plain-text metadata
      fireEvent.click(screen.getByTestId('about-modal-copy-btn'));
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledTimes(1);
        expect(writeText.mock.calls[0][0]).toContain('Version: 0.2.0-beta.4 (user setup)');
        expect(writeText.mock.calls[0][0]).toContain('OS: Windows_NT x64 10.0.26300');
      });
      expect(screen.getByTestId('about-modal-copy-btn').textContent).toContain('Copied');

      // OK button closes dialog
      fireEvent.click(screen.getByTestId('about-modal-ok-btn'));
      expect(useAppStore.getState().isAboutModalOpen).toBe(false);
    } finally {
      (window as unknown as { insiderview?: unknown }).insiderview = prevBridge;
    }
  });
});
