import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { StatusBar } from '../components/layout/StatusBar';
import { TitleBar } from '../components/layout/TitleBar';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import { UI_STYLE_PRESETS } from '../components/layout/UserProfileMenu';
import { CommandPaletteModal } from '../components/layout/CommandPaletteModal';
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
    expect(UI_STYLE_PRESETS.map((p) => p.id)).toEqual(['aura', 'bento']);

    fireEvent.click(screen.getByTestId('ui-style-option-bento'));
    expect(useAppStore.getState().uiStyle).toBe('bento');

    fireEvent.click(profileBtn);
    fireEvent.click(screen.getByTestId('profile-sub-uistyle'));
    fireEvent.click(screen.getByTestId('ui-style-option-aura'));
    expect(useAppStore.getState().uiStyle).toBe('aura');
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

    // Clock opens TradingView-style timezone picker and syncs chart timezone cleanly
    const clockBtn = screen.getByTestId('statusbar-utc-clock');
    expect(clockBtn).toHaveTextContent('UTC');
    fireEvent.click(clockBtn);
    expect(screen.getByTestId('statusbar-timezone-popover')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('tz-option-Asia/Kolkata'));
    expect(clockBtn).toHaveTextContent('IST');
    expect(useAppStore.getState().chartSettings.timezone).toBe('Asia/Kolkata');
  });

  it('omits session-cycle-pill and volume-degraded-badge from OhlcHeader', () => {
    const { container } = render(
      <OhlcHeader
        symbol="XAUUSDT"
        displayName="XAU / USDT Perpetual Futures"
        provider="BINANCE"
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

  it('uses blue/indigo accents across Aura Bento and Bento Matrix OS styles without legacy yellow/amber', () => {
    const auraPreset = UI_STYLE_PRESETS.find((p) => p.id === 'aura');
    const bentoPreset = UI_STYLE_PRESETS.find((p) => p.id === 'bento');
    expect(auraPreset?.swatches[1]).toBe('#6366f1');
    expect(bentoPreset?.swatches[1]).toBe('#2962ff');

    const auraCss = readFileSync(resolve(process.cwd(), 'src/styles/aura.css'), 'utf-8');
    expect(auraCss).not.toContain("data-ui-style='cockpit'");
    expect(auraCss).not.toContain("data-ui-style='zen'");
    expect(auraCss).not.toContain("data-ui-style='studio'");
    expect(auraCss).not.toContain("data-ui-style='command'");

    const bentoStart = auraCss.indexOf(".app-shell[data-ui-style='bento']");
    expect(bentoStart).toBeGreaterThan(-1);
    const nextSectionStart = auraCss.indexOf('/* ==========================================================================', bentoStart);
    const bentoCss = nextSectionStart > bentoStart ? auraCss.slice(bentoStart, nextSectionStart) : auraCss.slice(bentoStart);
    expect(bentoCss).toContain('#2962ff');
    expect(bentoCss).not.toMatch(/#(?:eab308|f59e0b|fbbf24|fde047|d97706|b45309|ca8a04|92400e)/i);
  });

  it('opens Quick Command Palette from StatusBar, filters commands & symbols, and toggles Zen Focus Mode', () => {
    act(() => {
      useAppStore.setState({ isCommandPaletteOpen: false, isZenMode: false });
    });

    render(
      <>
        <StatusBar />
        <CommandPaletteModal />
      </>,
    );

    expect(screen.queryByTestId('statusbar-db-size')).not.toBeInTheDocument();
    expect(screen.queryByTestId('command-palette-modal')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('statusbar-command-palette-btn'));
    expect(screen.getByTestId('command-palette-modal')).toBeInTheDocument();

    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: 'XAUUSD' } });
    fireEvent.click(screen.getByTestId('command-palette-item-inst-EXNESS:FOREX:XAUUSD'));
    expect(useAppStore.getState().selectedSymbol).toBe('XAUUSD');
    expect(screen.queryByTestId('command-palette-modal')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('statusbar-zen-mode-btn'));
    expect(useAppStore.getState().isZenMode).toBe(true);
    fireEvent.click(screen.getByTestId('statusbar-zen-mode-btn'));
    expect(useAppStore.getState().isZenMode).toBe(false);
  });
});
