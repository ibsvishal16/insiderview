import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  TRADINGVIEW_NEBULA_THEME,
  resolveEffectiveThemeCandleColors,
} from '../chart-engine';
import { sanitizeUserWorkspacePreferences } from '../store/sanitizers';
import { syncMobileStatusBarTheme } from '../mobile/mobileNativeBridge';
import { UserProfileMenu } from '../components/layout/UserProfileMenu';
import { useAppStore } from '../store/useAppStore';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';

describe('Nebula Theme (Deep Cosmic Indigo + Mint-Teal / Electric-Violet Candles)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({ appTheme: 'dark' });
  });

  it('auto-applies Mint-Teal bullish, Electric-Violet bearish, and Coral-Rose price pill on Nebula when candle colors are default', () => {
    const nebulaColors = resolveEffectiveThemeCandleColors(DEFAULT_CHART_SETTINGS, 'nebula');
    expect(nebulaColors.bullishColor).toBe('#36D6B8');
    expect(nebulaColors.bullishWickColor).toBe('#4AE5C7');
    expect(nebulaColors.bearishColor).toBe('#7C5CFF');
    expect(nebulaColors.bearishWickColor).toBe('#9075FF');
    expect(nebulaColors.pricePillColor).toBe('#F87185');
    expect(nebulaColors.pricePillTextColor).toBe('#0B0F1E');

    // Switching back to Dark restores standard green/red defaults without mutating settings
    const darkColors = resolveEffectiveThemeCandleColors(DEFAULT_CHART_SETTINGS, 'dark');
    expect(darkColors.bullishColor).toBe(DEFAULT_CHART_SETTINGS.bullishColor);
    expect(darkColors.bearishColor).toBe(DEFAULT_CHART_SETTINGS.bearishColor);
    expect(darkColors.pricePillColor).toBeNull();
  });

  it('respects user custom candle colors even when Nebula theme is active', () => {
    const customSettings = {
      ...DEFAULT_CHART_SETTINGS,
      bullishColor: '#FACC15',
      bearishColor: '#EC4899',
    };
    const resolved = resolveEffectiveThemeCandleColors(customSettings, 'nebula');
    expect(resolved.bullishColor).toBe('#FACC15');
    expect(resolved.bearishColor).toBe('#EC4899');
    expect(resolved.pricePillColor).toBeNull();
  });

  it('preserves nebula theme through workspace preference sanitization and mobile status bar sync', () => {
    const prefs = sanitizeUserWorkspacePreferences({ theme: 'nebula' });
    expect(prefs.theme).toBe('nebula');

    syncMobileStatusBarTheme('nebula');
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    expect(meta?.content).toBe('#060917');
  });

  it('exposes Nebula Theme in UserProfileMenu and updates appTheme state on click', async () => {
    render(<UserProfileMenu />);
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('profile-sub-theme'));

    const nebulaBtn = await screen.findByTestId('theme-option-nebula');
    expect(nebulaBtn).toHaveTextContent('Nebula Theme');

    fireEvent.click(nebulaBtn);
    expect(useAppStore.getState().appTheme).toBe('nebula');
  });

  it('defines Nebula CSS custom properties and chart canvas palette in tokens.css & globals.css', () => {
    const tokensCss = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    const globalsCss = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/globals.css'), 'utf8');
    expect(tokensCss).toContain(".app-shell[data-theme='nebula']");
    expect(tokensCss).toContain('--bg-canvas: #060917');
    expect(tokensCss).toContain('--color-bullish: #36d6b8');
    expect(tokensCss).toContain('--color-bearish: #7c5cff');
    expect(globalsCss).toContain(".app-shell[data-theme='nebula']");
    expect(TRADINGVIEW_NEBULA_THEME.backgroundColor).toBe('#060917');
  });
});
