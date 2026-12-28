import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { TopToolbar } from '../components/layout/TopToolbar';
import { useAppStore } from '../store/useAppStore';

describe('Indicators, metrics, and strategies Modal', () => {
  beforeEach(() => {
    useAppStore.setState({
      isIndicatorsModalOpen: false,
      indicators: [],
      activeDrawingTool: '',
      appTheme: 'light',
    });
  });

  it('renders modal when isIndicatorsModalOpen is true and verifies all category pills', () => {
    useAppStore.getState().setIndicatorsModalOpen(true);
    render(<IndicatorsModal />);

    // Title (clean concise "Indicators" matching redesigned panel)
    expect(screen.getByTestId('indicators-modal-title')).toHaveTextContent('Indicators');

    // Search input
    expect(screen.getByTestId('indicators-search-input')).toBeInTheDocument();

    // All Indicators is at the very top, followed immediately by Favorites; no Paid/Community sections
    const sidebarButtons = Array.from(
      screen.getByTestId('indicators-pill-row').querySelectorAll('button[data-testid^="indicators-pill-"]'),
    );
    expect(sidebarButtons[0]?.getAttribute('data-testid')).toBe('indicators-pill-all');
    expect(sidebarButtons[0]).toHaveTextContent('All Indicators');
    expect(sidebarButtons[1]?.getAttribute('data-testid')).toBe('indicators-pill-favorites');
    expect(sidebarButtons[1]).toHaveTextContent('Favorites');
    expect(screen.queryByText(/Premium/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Community/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Purchased/i)).not.toBeInTheDocument();

    // Sub-tabs: All | Overlays | Oscillators + Script name header
    expect(screen.getByTestId('indicators-subtab-all')).toHaveTextContent('All');
    expect(screen.getByTestId('indicators-subtab-overlays')).toHaveTextContent('Overlays');
    expect(screen.getByTestId('indicators-subtab-oscillators')).toHaveTextContent('Oscillators');
    expect(screen.getByText('Script name')).toBeInTheDocument();

    // Verify built-in category pills exist (strategies, patterns, options removed)
    expect(screen.getByTestId('indicators-pill-indicators')).toBeInTheDocument();
    expect(screen.getByTestId('indicators-pill-profiles')).toBeInTheDocument();
    expect(screen.queryByTestId('indicators-pill-strategies')).not.toBeInTheDocument();
    expect(screen.queryByTestId('indicators-pill-patterns')).not.toBeInTheDocument();
    expect(screen.queryByTestId('indicators-pill-options')).not.toBeInTheDocument();

    // Default category is All Indicators: genuinely developed profiles & indicators exist immediately
    expect(screen.getByTestId('script-row-visible_range_vp')).toHaveTextContent(
      'Visible range volume profile',
    );
    expect(screen.getByTestId('script-row-fixed_range_vp')).toHaveTextContent(
      'Fixed range volume profile',
    );
    expect(screen.getByTestId('script-row-fifty_two_week_hl')).toHaveTextContent(
      '52-Week High / Low',
    );
    // Undeveloped profiles must NOT be in document
    expect(screen.queryByTestId('script-row-tpo')).not.toBeInTheDocument();
    expect(screen.queryByTestId('script-row-periodic_vp')).not.toBeInTheDocument();
    expect(screen.queryByTestId('script-row-session_vp')).not.toBeInTheDocument();

    // Sub-tab filtering: Oscillators shows RSI & hides SMA; Overlays shows SMA & hides RSI
    fireEvent.click(screen.getByTestId('indicators-subtab-oscillators'));
    expect(screen.getByTestId('script-row-rsi')).toBeInTheDocument();
    expect(screen.queryByTestId('script-row-sma')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('indicators-subtab-overlays'));
    expect(screen.getByTestId('script-row-sma')).toBeInTheDocument();
    expect(screen.queryByTestId('script-row-rsi')).not.toBeInTheDocument();
  });

  it('clicking Fixed range volume profile arms drawing tool and closes modal', () => {
    useAppStore.getState().setIndicatorsModalOpen(true);
    render(<IndicatorsModal />);

    const frvpRow = screen.getByTestId('script-row-fixed_range_vp');
    fireEvent.click(frvpRow);

    expect(useAppStore.getState().activeDrawingTool).toBe('frvp');
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
  });

  it('clicking Visible range volume profile toggles visible range volume profile', () => {
    useAppStore.getState().setIndicatorsModalOpen(true);
    render(<IndicatorsModal />);

    const initialEnabled = useAppStore.getState().volumeProfileSettings.enabled;
    const vrvpRow = screen.getByTestId('script-row-visible_range_vp');
    fireEvent.click(vrvpRow);

    expect(useAppStore.getState().volumeProfileSettings.enabled).toBe(!initialEnabled);
  });

  it('switches to Indicators tab and adds indicator when clicked', () => {
    useAppStore.getState().setIndicatorsModalOpen(true);
    render(<IndicatorsModal />);

    // Switch to Indicators pill
    fireEvent.click(screen.getByTestId('indicators-pill-indicators'));

    expect(screen.getByTestId('script-row-sma')).toHaveTextContent('Simple Moving Average (SMA)');
    expect(screen.getByTestId('script-row-rsi')).toHaveTextContent('Relative Strength Index (RSI)');

    // Click to add SMA
    fireEvent.click(screen.getByTestId('script-row-sma'));
    expect(useAppStore.getState().indicators.length).toBe(1);
    expect(useAppStore.getState().indicators[0].typeId).toBe('sma');
  });

  it('filters items in real time via search input', () => {
    useAppStore.getState().setIndicatorsModalOpen(true);
    render(<IndicatorsModal />);

    const searchInput = screen.getByTestId('indicators-search-input');
    fireEvent.change(searchInput, { target: { value: 'fixed' } });

    expect(screen.getByTestId('script-row-fixed_range_vp')).toBeInTheDocument();
    expect(screen.queryByTestId('script-row-sma')).not.toBeInTheDocument();
  });

  it('closes modal on close button click and on Escape key', () => {
    useAppStore.getState().setIndicatorsModalOpen(true);
    render(<IndicatorsModal />);

    const closeBtn = screen.getByTestId('indicators-modal-close-btn');
    fireEvent.click(closeBtn);
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);

    // Escape key
    useAppStore.getState().setIndicatorsModalOpen(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
  });

  it('opens modal from TopToolbar Indicators button and is removed from RightMarketDock rail', () => {
    render(<TopToolbar />);

    const btn = screen.getByTestId('header-indicators-btn');
    expect(btn).toBeInTheDocument();

    fireEvent.click(btn);
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(true);
  });

  it('verifies indicators tab and button are removed from RightMarketDock', () => {
    render(<RightMarketDock />);
    expect(screen.queryByTestId('right-dock-tab-indicators')).not.toBeInTheDocument();
    expect(screen.queryByTestId('header-indicators-btn')).not.toBeInTheDocument();
  });

  it('renders Favorites tab and star buttons next to every indicator/profile', () => {
    useAppStore.getState().setIndicatorsModalOpen(true);
    render(<IndicatorsModal />);

    // Favorites tab pill is present
    const favPill = screen.getByTestId('indicators-pill-favorites');
    expect(favPill).toBeInTheDocument();
    expect(favPill).toHaveTextContent('Favorites');

    // Profile row has a favorite star button
    const vrvpStarBtn = screen.getByTestId('script-fav-btn-visible_range_vp');
    expect(vrvpStarBtn).toBeInTheDocument();
  });

  it('toggles favorite indicator using star button and displays only favorites in Favorites tab', () => {
    useAppStore.setState({
      isIndicatorsModalOpen: true,
      favoriteIndicators: ['visible_range_vp'],
    });

    render(<IndicatorsModal />);

    // Switch to Favorites tab
    const favPill = screen.getByTestId('indicators-pill-favorites');
    fireEvent.click(favPill);

    // visible_range_vp is visible
    expect(screen.getByTestId('script-row-visible_range_vp')).toBeInTheDocument();
    // Non-favorite fixed_range_vp is NOT visible in favorites tab
    expect(screen.queryByTestId('script-row-fixed_range_vp')).not.toBeInTheDocument();

    // Remove from favorites via star button
    const vrvpStarBtn = screen.getByTestId('script-fav-btn-visible_range_vp');
    fireEvent.click(vrvpStarBtn);

    // Now favorites is empty, empty state is displayed
    expect(useAppStore.getState().favoriteIndicators).not.toContain('visible_range_vp');
    expect(screen.getByTestId('no-favorites-state')).toBeInTheDocument();
  });

  it('renames profile tab to Volume Profile and ensures no + Add text is present on hover', () => {
    useAppStore.getState().setIndicatorsModalOpen(true);
    render(<IndicatorsModal />);

    // Profile pill displays "Volume Profile"
    const profileTab = screen.getByTestId('indicators-pill-profiles');
    expect(profileTab).toHaveTextContent('Volume Profile');

    // No "+ Add" text in rows
    expect(screen.queryByText('+ Add')).not.toBeInTheDocument();
  });

  it('renders a settings icon next to each indicator and profile and opens respective configuration', () => {
    useAppStore.setState({
      isIndicatorsModalOpen: true,
      isMarketProfileSettingsOpen: false,
      isIndicatorSettingsModalOpen: false,
    });
    render(<IndicatorsModal />);

    // In default Profiles tab, Market Profile (TPO) settings button exists
    const mpSettingsBtn = screen.getByTestId('script-settings-btn-market_profile_tpo');
    expect(mpSettingsBtn).toBeInTheDocument();

    // Click MP settings button
    fireEvent.click(mpSettingsBtn);
    expect(useAppStore.getState().isMarketProfileSettingsOpen).toBe(true);

    // Switch to Indicators tab
    const indTab = screen.getByTestId('indicators-pill-indicators');
    fireEvent.click(indTab);

    // SMA settings button exists
    const smaSettingsBtn = screen.getByTestId('script-settings-btn-sma');
    expect(smaSettingsBtn).toBeInTheDocument();

    // Click SMA settings button
    fireEvent.click(smaSettingsBtn);
    expect(useAppStore.getState().isIndicatorSettingsModalOpen).toBe(true);
  });

  it('keeps Volume Bubbles and Big Trades completely removed from Indicators Modal', () => {
    useAppStore.setState({
      isIndicatorsModalOpen: true,
    });
    render(<IndicatorsModal />);

    expect(screen.queryByTestId('script-row-volume_bubbles')).toBeNull();
    expect(screen.queryByText('Volume Bubbles')).toBeNull();
    expect(screen.queryByText('Big Trades (ATAS Whale Tracker)')).toBeNull();
  });

  it('uses dark theme palette in both dark and midnight modes instead of white light background', () => {
    useAppStore.setState({
      isIndicatorsModalOpen: true,
      appTheme: 'midnight',
    });
    const { rerender } = render(<IndicatorsModal />);

    const modalMidnight = screen.getByTestId('indicators-modal');
    const sidebarMidnight = screen.getByTestId('indicators-pill-row');
    expect(modalMidnight.style.background).toBe('rgb(16, 21, 32)');
    expect(sidebarMidnight.style.background).toBe('rgb(16, 21, 32)');

    useAppStore.setState({ appTheme: 'dark' });
    rerender(<IndicatorsModal />);

    const modalDark = screen.getByTestId('indicators-modal');
    const sidebarDark = screen.getByTestId('indicators-pill-row');
    expect(modalDark.style.background).toBe('rgb(25, 30, 43)');
    expect(sidebarDark.style.background).toBe('rgb(25, 30, 43)');
  });

  it('renders dedicated Delta Profile, VWAP, and sidebar Python Studio panels', () => {
    useAppStore.setState({
      isIndicatorsModalOpen: true,
      isPythonStudioOpen: false,
    });
    render(<IndicatorsModal />);

    // Delta Profile panel shows Visible Delta Profile (while duplicate FRDP & ADP entries are removed in favor of FRVP/AVP 1-click toggle)
    const deltaTab = screen.getByTestId('indicators-pill-delta_profiles');
    expect(deltaTab).toHaveTextContent('Delta Profile');
    fireEvent.click(deltaTab);
    expect(screen.getByTestId('script-row-delta_profile')).toBeInTheDocument();
    expect(screen.queryByTestId('script-row-fixed_range_dp')).toBeNull();
    expect(screen.queryByTestId('script-row-anchored_delta_profile')).toBeNull();

    // VWAP panel shows Session VWAP & Anchored VWAP
    const vwapTab = screen.getByTestId('indicators-pill-vwap');
    expect(vwapTab).toHaveTextContent('VWAP');
    fireEvent.click(vwapTab);
    expect(screen.getByTestId('script-row-vwap')).toBeInTheDocument();
    expect(screen.getByTestId('script-row-anchored_vwap')).toBeInTheDocument();

    // Python Studio lives inside the left category sidebar & opens Python Studio on click
    const sidebar = screen.getByTestId('indicators-pill-row');
    const pyBtn = screen.getByTestId('open-python-studio-btn');
    expect(sidebar.contains(pyBtn)).toBe(true);
    fireEvent.click(pyBtn);
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
    expect(useAppStore.getState().isPythonStudioOpen).toBe(true);
  });
});
