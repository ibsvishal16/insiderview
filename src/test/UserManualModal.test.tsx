import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { UserManualModal } from '../components/help/UserManualModal';
import { UserProfileMenu } from '../components/layout/UserProfileMenu';
import { CommandPaletteModal } from '../components/layout/CommandPaletteModal';
import { AiAssistantModal, resetAiChatSessionCache } from '../components/ai/AiAssistantModal';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';

describe('UserManualModal — Up-to-date In-App User Manual', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetAiChatSessionCache();
    useAppStore.setState({
      isUserManualModalOpen: false,
      isCommandPaletteOpen: false,
      isAiAssistantOpen: false,
    });
  });

  it('opens from UserProfileMenu, navigates new feature chapters, filters by search, and closes with Escape', () => {
    render(
      <>
        <UserProfileMenu />
        <UserManualModal />
      </>,
    );

    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('menu-user-manual-btn'));

    expect(useAppStore.getState().isUserManualModalOpen).toBe(true);
    expect(screen.getByTestId('user-manual-modal')).toBeInTheDocument();

    // Navigate directly to newly added chapters
    fireEvent.click(screen.getByTestId('manual-nav-bigTradeBubbles'));
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent(
      'Big Trade Bubbles (Institutional Volume)',
    );
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent(
      'Trapped / Absorption Warning Halo',
    );

    fireEvent.click(screen.getByTestId('manual-nav-cotReport'));
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent(
      'Institutional COT Report (CFTC)',
    );

    fireEvent.click(screen.getByTestId('manual-nav-economicCalendar'));
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent(
      'Forex Factory-Style Full Tab',
    );

    // Search filters chapters accurately
    const searchInput = screen.getByTestId('user-manual-search-input');
    fireEvent.change(searchInput, { target: { value: 'Save to Gallery' } });
    expect(screen.getByTestId('manual-nav-mobileCloudSystem')).toBeInTheDocument();
    expect(screen.queryByTestId('manual-nav-cotReport')).not.toBeInTheDocument();
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent(
      'Mobile Save to Gallery + HiDPI Preview',
    );

    // Toggle Keyboard Shortcuts view
    fireEvent.click(screen.getByTestId('user-manual-shortcuts-btn'));
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent(
      'Hover Right Price Axis → +',
    );

    // Close via Escape
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useAppStore.getState().isUserManualModalOpen).toBe(false);
    expect(screen.queryByTestId('user-manual-modal')).not.toBeInTheDocument();
  });

  it('opens from Command Palette and Gemini AI Assistant header', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash'],
    });

    useAppStore.setState({ isCommandPaletteOpen: true, isAiAssistantOpen: true });
    render(
      <>
        <CommandPaletteModal />
        <AiAssistantModal />
        <UserManualModal />
      </>,
    );

    // Open from Command Palette
    const cmdInput = screen.getByTestId('command-palette-input');
    fireEvent.change(cmdInput, { target: { value: 'User Manual' } });
    fireEvent.click(screen.getByText('Open User Manual'));
    expect(useAppStore.getState().isUserManualModalOpen).toBe(true);

    // Close and open from AI Assistant header button
    fireEvent.click(screen.getByTestId('user-manual-close-btn'));
    expect(useAppStore.getState().isUserManualModalOpen).toBe(false);

    fireEvent.click(screen.getByTestId('ai-open-user-manual-btn'));
    expect(useAppStore.getState().isUserManualModalOpen).toBe(true);
    expect(screen.getByTestId('user-manual-modal')).toBeInTheDocument();
  });
});
