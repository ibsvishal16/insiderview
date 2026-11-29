import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { UserProfileMenu } from '../components/layout/UserProfileMenu';
import { UserManualModal } from '../components/help/UserManualModal';
import { useAppStore } from '../store/useAppStore';

describe('UserManualModal & User Name Menu Integration', () => {
  beforeEach(() => {
    useAppStore.setState({
      isUserManualModalOpen: false,
      isPythonStudioOpen: false,
      isAiAssistantOpen: false,
      appTheme: 'dark',
      currentUser: {
        id: 'u-1',
        fullName: 'Vishal',
        email: 'vishal@example.com',
        createdAt: new Date().toISOString(),
      } as any,
    });
  });

  it('opens User Manual & Guide from the User Name dropdown menu', () => {
    render(
      <>
        <UserProfileMenu />
        <UserManualModal />
      </>,
    );

    expect(screen.queryByTestId('user-manual-modal')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    const manualBtn = screen.getByTestId('menu-user-manual-btn');
    expect(manualBtn).toHaveTextContent('User Manual & Guide');

    fireEvent.click(manualBtn);
    expect(screen.getByTestId('user-manual-modal')).toBeInTheDocument();
    expect(screen.getByTestId('manual-image-overview')).toBeInTheDocument();
    expect(screen.queryByTestId('user-profile-dropdown')).not.toBeInTheDocument();
  });

  it('navigates between chapters, displays images, searches sections, and closes cleanly', () => {
    useAppStore.getState().setUserManualModalOpen(true);
    render(<UserManualModal />);

    expect(screen.getByTestId('user-manual-modal')).toBeInTheDocument();

    // Switch to Orderflow chapter
    fireEvent.click(screen.getByTestId('manual-nav-orderflow'));
    expect(screen.getByTestId('manual-image-orderflow')).toBeInTheDocument();
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent('Footprint, Heatmap & Volume Profiles');

    // Switch to Setup & Shortcuts chapter
    fireEvent.click(screen.getByTestId('manual-nav-setup'));
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent('Keyboard & Mouse Shortcuts');
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent('Ctrl / Cmd + Alt + S');

    // Filter via search box
    fireEvent.change(screen.getByTestId('user-manual-search'), { target: { value: 'Heatmap' } });
    expect(screen.getByTestId('manual-nav-orderflow')).toBeInTheDocument();

    // Close via close button
    fireEvent.click(screen.getByTestId('user-manual-close-btn'));
    expect(screen.queryByTestId('user-manual-modal')).not.toBeInTheDocument();
  });

  it('includes Python Strategy Tester, Custom Indicators, and Gemini AI Assistant chapters with launch actions', async () => {
    useAppStore.getState().setUserManualModalOpen(true);
    render(<UserManualModal />);

    // Switch to Python Strategy Tester & Custom Indicators chapter
    fireEvent.click(screen.getByTestId('manual-nav-pythonStudio'));
    expect(screen.getByTestId('manual-image-pythonStudio')).toBeInTheDocument();
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent('Python Strategy Tester & Custom Indicators');
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent('Delta Bars');
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent('Days / Months / Years');

    // Launch Python Studio directly from manual
    fireEvent.click(screen.getByTestId('manual-launch-python-studio-btn'));
    expect(useAppStore.getState().isUserManualModalOpen).toBe(false);
    expect(useAppStore.getState().isPythonStudioOpen).toBe(true);

    // Re-open manual and verify Gemini AI Assistant chapter
    await act(async () => {
      useAppStore.getState().setUserManualModalOpen(true);
    });
    const searchInput = await screen.findByTestId('user-manual-search');
    fireEvent.change(searchInput, { target: { value: 'Gemini' } });
    fireEvent.click(screen.getByTestId('manual-nav-aiAssistant'));
    expect(screen.getByTestId('manual-image-aiAssistant')).toBeInTheDocument();
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent('Gemini AI Assistant (API + Normal Mode)');
    expect(screen.getByTestId('user-manual-content')).toHaveTextContent('Load in Python Studio');

    // Launch Gemini AI directly from manual
    fireEvent.click(screen.getByTestId('manual-launch-ai-assistant-btn'));
    expect(useAppStore.getState().isUserManualModalOpen).toBe(false);
    expect(useAppStore.getState().isAiAssistantOpen).toBe(true);
  });
});
