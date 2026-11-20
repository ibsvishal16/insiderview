import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SamcoSettingsModal } from '../components/settings/SamcoSettingsModal';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';

describe('Samco Broker Integration & DPAPI Security Modal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      isSamcoSettingsModalOpen: true,
      appTheme: 'dark',
    });
  });

  it('renders all required SAMCO credentials fields and DPAPI security badge', async () => {
    vi.spyOn(backendClient, 'getSamcoConfig').mockResolvedValue({
      enabled: true,
      configured: true,
      userId: 'SA12345',
      userIdMasked: 'SA***45',
      hasPassword: true,
      hasYob: true,
      hasApiKey: true,
      hasSession: true,
      tokenExpiresAt: null,
      isLoggedIn: true,
    });

    render(<SamcoSettingsModal />);

    expect(await screen.findByTestId('samco-settings-modal')).toBeInTheDocument();
    expect(screen.getByTestId('samco-user-id')).toBeInTheDocument();
    expect(screen.getByTestId('samco-password')).toBeInTheDocument();
    expect(screen.getByTestId('samco-totp')).toBeInTheDocument();
    expect(screen.getByTestId('samco-api-key')).toBeInTheDocument();
    expect(screen.getByTestId('samco-api-secret')).toBeInTheDocument();
    expect(screen.getByTestId('samco-auto-login')).toBeInTheDocument();
    expect(screen.getByTestId('samco-paper-trading')).toBeInTheDocument();
    expect(screen.getByText(/Windows DPAPI/i)).toBeInTheDocument();
  });

  it('handles test connection with positive response banner', async () => {
    vi.spyOn(backendClient, 'getSamcoConfig').mockResolvedValue(null);
    const testSpy = vi.spyOn(backendClient, 'testSamcoConnection').mockResolvedValue({
      success: true,
      ok: true,
      status: 'CONNECTED',
      message: 'SAMCO Bridge connected successfully',
    });

    render(<SamcoSettingsModal />);
    await screen.findByTestId('samco-settings-modal');

    // Wait until loading finishes so buttons are enabled
    await waitFor(() => {
      expect(screen.getByTestId('samco-test-btn')).not.toBeDisabled();
    });

    const userInput = screen.getByTestId('samco-user-id');
    fireEvent.change(userInput, { target: { value: 'SA99999' } });

    const testBtn = screen.getByTestId('samco-test-btn');
    fireEvent.click(testBtn);

    await waitFor(() => {
      expect(testSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'SA99999',
        }),
      );
    });

    expect(await screen.findByTestId('samco-test-result-banner')).toBeInTheDocument();
    expect(screen.getByText(/Connection Verified/i)).toBeInTheDocument();
  });

  it('handles save configuration and updates status', async () => {
    vi.spyOn(backendClient, 'getSamcoConfig').mockResolvedValue(null);
    const saveSpy = vi.spyOn(backendClient, 'saveSamcoConfig').mockResolvedValue({
      enabled: true,
      configured: true,
      userId: 'SA88888',
      userIdMasked: 'SA***88',
      hasPassword: true,
      hasYob: true,
      hasApiKey: true,
      hasSession: true,
      tokenExpiresAt: null,
    });

    render(<SamcoSettingsModal />);
    await screen.findByTestId('samco-settings-modal');

    // Wait until loading finishes so buttons are enabled
    await waitFor(() => {
      expect(screen.getByTestId('samco-save-btn')).not.toBeDisabled();
    });

    fireEvent.change(screen.getByTestId('samco-user-id'), { target: { value: 'SA88888' } });
    fireEvent.change(screen.getByTestId('samco-password'), { target: { value: 'Secret123' } });

    const saveBtn = screen.getByTestId('samco-save-btn');
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'SA88888',
          password: 'Secret123',
        }),
      );
    });
  });

  it('closes modal when close button is clicked', () => {
    vi.spyOn(backendClient, 'getSamcoConfig').mockResolvedValue(null);
    render(<SamcoSettingsModal />);

    const closeBtn = screen.getByTestId('samco-modal-close');
    fireEvent.click(closeBtn);

    expect(useAppStore.getState().isSamcoSettingsModalOpen).toBe(false);
  });
});
