import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { StatusBar } from '../components/layout/StatusBar';
import { TitleBar } from '../components/layout/TitleBar';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import { UI_STYLE_PRESETS } from '../components/layout/UserProfileMenu';
import { useAppStore, DEFAULT_WORKSPACE_LAYOUT } from '../store/useAppStore';

describe('Insiderview Aura UI — Command Palette, Focus Mode & StatusBar Telemetry', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
        isSettingsModalOpen: false,
        connectionState: 'CONNECTED',
        backendStatus: {
          state: 'CONNECTED',
          port: 65125,
          uptimeSeconds: 12,
          database: {
            connected: true,
            path: 'market.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '6',
            instrumentCount: 160,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        },
        instruments: [
          {
            id: 'EXNESS:FOREX:EURUSD',
            symbol: 'EURUSD',
            displayName: 'Euro / US Dollar',
            assetCategory: 'FOREX',
            baseCurrency: 'EUR',
            quoteCurrency: 'USD',
            dataProvider: 'EXNESS_API',
            productType: 'FOREX',
            pipSize: 0.0001,
            pricePrecision: 5,
            isActive: true,
            feedStatus: 'DISCOVERED_ACTIVE',
          },
          {
            id: 'EXNESS:FOREX:XAUUSD',
            symbol: 'XAUUSD',
            displayName: 'Gold / US Dollar',
            assetCategory: 'FOREX',
            baseCurrency: 'XAU',
            quoteCurrency: 'USD',
            dataProvider: 'EXNESS_API',
            productType: 'FOREX',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'DISCOVERED_ACTIVE',
          },
        ],
        selectedInstrumentId: 'EXNESS:FOREX:EURUSD',
        selectedSymbol: 'EURUSD',
      });
    });
  });

  it('exposes visible Settings/Camera controls and switches cleanly across all 4 structural UI layouts', () => {
    render(
      <>
        <TitleBar />
        <TopToolbar />
      </>,
    );

    // Settings and Camera are housed inside the top-right UserProfileMenu dropdown
    expect(screen.queryByTestId('toolbar-settings-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toolbar-camera-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toolbar-focus-mode-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toolbar-command-palette-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toolbar-ui-style-btn')).not.toBeInTheDocument();

    // Top-right User Profile dropdown exposes Chart Settings, Chart Snapshot, and UI Style Gallery
    const profileBtn = screen.getByTestId('titlebar-user-badge');
    expect(screen.getByTestId('top-toolbar').contains(profileBtn)).toBe(true);
    fireEvent.click(profileBtn);
    expect(screen.getByTestId('menu-chart-settings-btn')).toBeVisible();
    expect(screen.getByTestId('profile-sub-snapshot')).toBeVisible();
    fireEvent.click(screen.getByTestId('profile-sub-uistyle'));
    expect(screen.getByTestId('ui-style-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ui-style-option-cockpit'));
    expect(useAppStore.getState().uiStyle).toBe('cockpit');

    fireEvent.click(profileBtn);
    fireEvent.click(screen.getByTestId('profile-sub-uistyle'));
    fireEvent.click(screen.getByTestId('ui-style-option-zen'));
    expect(useAppStore.getState().uiStyle).toBe('zen');

    fireEvent.click(profileBtn);
    fireEvent.click(screen.getByTestId('profile-sub-uistyle'));
    fireEvent.click(screen.getByTestId('ui-style-option-studio'));
    expect(useAppStore.getState().uiStyle).toBe('studio');

    fireEvent.click(profileBtn);
    fireEvent.click(screen.getByTestId('profile-sub-uistyle'));
    fireEvent.click(screen.getByTestId('ui-style-option-command'));
    expect(useAppStore.getState().uiStyle).toBe('command');

    fireEvent.click(profileBtn);
    fireEvent.click(screen.getByTestId('profile-sub-uistyle'));
    fireEvent.click(screen.getByTestId('ui-style-option-bento'));
    expect(useAppStore.getState().uiStyle).toBe('bento');
  });

  it('renders TitleBar status dot and clean StatusBar with diagnostics popover and UTC/IST toggle', () => {
    render(
      <>
        <TitleBar />
        <StatusBar />
      </>,
    );

    expect(screen.getByTestId('app-titlebar')).toBeInTheDocument();
    expect(screen.queryByTestId('statusbar-global-session')).not.toBeInTheDocument();

    // Diagnostics details exist in statusbar for contract compatibility and open cleanly on click
    const diagBtn = screen.getByTestId('statusbar-diagnostics-btn');
    const diagPopover = screen.getByTestId('statusbar-diagnostics-popover');
    expect(diagPopover).not.toHaveClass('open');
    expect(screen.getByTestId('app-statusbar')).toHaveTextContent('127.0.0.1:65125');
    expect(screen.getByTestId('app-statusbar')).toHaveTextContent('WAL · v6');

    fireEvent.click(diagBtn);
    expect(diagPopover).toHaveClass('open');

    // Clock toggles cleanly between UTC and IST
    const clockBtn = screen.getByTestId('statusbar-utc-clock');
    expect(clockBtn).toHaveTextContent('UTC');
    fireEvent.click(clockBtn);
    expect(clockBtn).toHaveTextContent('IST');
  });

  it('omits session-cycle-pill and volume-degraded-badge from OhlcHeader', () => {
    const { container } = render(
      <OhlcHeader
        symbol="XAUUSDT"
        displayName="XAU / USDT Perpetual Futures"
        provider="COINDCX"
        timeframe="15m"
        chartType="candlestick"
        pricePrecision={2}
        volumeUnit="XAU"
        streamState="CONNECTED"
      />,
    );

    expect(container.querySelector('.session-cycle-pill')).toBeNull();
    expect(screen.queryByTestId('volume-degraded-badge')).not.toBeInTheDocument();
  });

  it('uses blue accents instead of yellow/amber across Quant Cockpit style and swatches', () => {
    const cockpitPreset = UI_STYLE_PRESETS.find((p) => p.id === 'cockpit');
    expect(cockpitPreset?.swatches[1]).toBe('#3b82f6');

    const auraCss = readFileSync(resolve(process.cwd(), 'src/styles/aura.css'), 'utf-8');
    const cockpitStart = auraCss.indexOf(".app-shell[data-ui-style='cockpit']");
    const zenStart = auraCss.indexOf(".app-shell[data-ui-style='zen']");
    expect(cockpitStart).toBeGreaterThan(-1);
    expect(zenStart).toBeGreaterThan(cockpitStart);

    const cockpitCss = auraCss.slice(cockpitStart, zenStart);
    expect(cockpitCss).toContain('#3b82f6');
    expect(cockpitCss).toContain('#2962ff');
    expect(cockpitCss).not.toMatch(/#(?:eab308|f59e0b|fbbf24|fde047|d97706|b45309|ca8a04|92400e)/i);
    expect(cockpitCss).not.toMatch(/(?:234,\s*179,\s*8|217,\s*119,\s*6|251,\s*191,\s*36)/);

    const commandStart = auraCss.indexOf(".app-shell[data-ui-style='command']");
    const bentoStart = auraCss.indexOf(".app-shell[data-ui-style='bento']");
    expect(commandStart).toBeGreaterThan(-1);
    expect(bentoStart).toBeGreaterThan(commandStart);
    const commandAndBentoCss = auraCss.slice(commandStart);
    expect(commandAndBentoCss).toContain('#2962ff');
    expect(commandAndBentoCss).not.toMatch(/#(?:eab308|f59e0b|fbbf24|fde047|d97706|b45309|ca8a04|92400e)/i);
    // Light theme in Command style must override dark titlebar and preserve Insiderview logo visibility
    expect(auraCss).toContain(".app-shell[data-ui-style='command'][data-theme='light'] .titlebar");
    expect(auraCss).toContain(".app-shell[data-ui-style='command'][data-theme='light'] .titlebar-logo-menu-btn .header-brand-name");
  });

  it('opens Zen Floating Canvas profile subflyout upward above bottom dock without clipping or bleed-through', () => {
    const auraCss = readFileSync(resolve(process.cwd(), 'src/styles/aura.css'), 'utf-8');
    expect(auraCss).toContain(".app-shell[data-ui-style='zen'] .top-toolbar .profile-popover");
    expect(auraCss).toContain(".app-shell[data-ui-style='zen'] .top-toolbar .profile-subflyout");
    expect(auraCss).toMatch(/\.app-shell\[data-ui-style='zen'\]\s+\.top-toolbar\s+\.profile-subflyout\s*\{[^}]*top:\s*auto\s*!important;[^}]*bottom:\s*-6px\s*!important;/s);
  });
});
