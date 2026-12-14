import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import {
  DEFAULT_HOTKEY_BINDINGS,
  detectHotkeyConflicts,
  formatKeyboardEventCombo,
  isAllowedHotkeyEvent,
  matchHotkeyAction,
  sanitizeHotkeyBindings,
} from '../utils/hotkeyManager';
import { multiWindowLinkBus } from '../utils/multiWindowLinkBus';
import { useAppStore } from '../store/useAppStore';
import { HotkeyManagerModal } from '../components/settings/HotkeyManagerModal';
import { PopoutPanelShell } from '../components/layout/PopoutPanelShell';

describe('ATAS Part 4: Multi-Monitor Pop-Out Windows & Institutional Hotkey Manager', () => {
  beforeEach(() => {
    useAppStore.setState({
      hotkeysEnabled: true,
      hotkeyBindings: { ...DEFAULT_HOTKEY_BINDINGS },
      isHotkeyModalOpen: false,
      windowLinkGroup: 'BLUE',
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
    });
  });

  it('normalizes key combos, ignores editable inputs, and detects conflicts accurately', () => {
    expect(formatKeyboardEventCombo({ key: 'Shift', shiftKey: true })).toBe('');
    expect(
      formatKeyboardEventCombo({ key: 'b', code: 'KeyB', shiftKey: true }),
    ).toBe('Shift+B');
    expect(
      formatKeyboardEventCombo({ key: 'd', code: 'KeyD', ctrlKey: true, shiftKey: true }),
    ).toBe('Ctrl+Shift+D');

    expect(
      matchHotkeyAction(
        { key: 'b', code: 'KeyB', shiftKey: true, target: document.body },
        DEFAULT_HOTKEY_BINDINGS,
      ),
    ).toBe('trade.buyMarket');

    // Removed mini-scalp Order Book (Ctrl+Shift+D) & Time & Sales (Ctrl+Shift+T) shortcuts must not trigger
    expect(
      matchHotkeyAction(
        { key: 'd', code: 'KeyD', ctrlKey: true, shiftKey: true, target: document.body },
        DEFAULT_HOTKEY_BINDINGS,
      ),
    ).toBeNull();
    expect(
      matchHotkeyAction(
        { key: 't', code: 'KeyT', ctrlKey: true, shiftKey: true, target: document.body },
        DEFAULT_HOTKEY_BINDINGS,
      ),
    ).toBeNull();

    const inputEl = document.createElement('input');
    expect(
      matchHotkeyAction(
        { key: 'b', code: 'KeyB', shiftKey: true, target: inputEl },
        DEFAULT_HOTKEY_BINDINGS,
      ),
    ).toBeNull();

    const conflicted = sanitizeHotkeyBindings({
      'trade.buyMarket': 'Shift+S',
      'trade.sellMarket': 'Shift+S',
    });
    const conflicts = detectHotkeyConflicts(conflicted);
    expect(conflicts.has('Shift+S')).toBe(true);
    expect(conflicts.get('Shift+S')).toEqual(['trade.buyMarket', 'trade.sellMarket']);

    // Bare unmodified keys are rejected; modifier combos & F1-F12 are allowed
    expect(isAllowedHotkeyEvent({ key: 'b', code: 'KeyB' })).toBe(false);
    expect(isAllowedHotkeyEvent({ key: 'Enter' })).toBe(false);
    expect(isAllowedHotkeyEvent({ key: 'Tab', shiftKey: true })).toBe(false);
    expect(isAllowedHotkeyEvent({ key: 'F5' })).toBe(true);
    expect(isAllowedHotkeyEvent({ key: 'b', code: 'KeyB', shiftKey: true })).toBe(true);
  });

  it('allows interactive rebinding, conflict warning, master toggle, and reset in HotkeyManagerModal', () => {
    useAppStore.setState({ isHotkeyModalOpen: true });
    render(<HotkeyManagerModal />);

    expect(screen.getByTestId('hotkey-manager-modal')).toBeInTheDocument();

    // Master toggle ON -> OFF -> ON
    const masterBtn = screen.getByTestId('hotkey-master-toggle');
    fireEvent.click(masterBtn);
    expect(useAppStore.getState().hotkeysEnabled).toBe(false);
    fireEvent.click(masterBtn);
    expect(useAppStore.getState().hotkeysEnabled).toBe(true);

    // Attempting to bind a bare unmodified key shows hint and preserves current binding
    const buyBindBtn = screen.getByTestId('hotkey-bind-trade.buyMarket');
    fireEvent.click(buyBindBtn);
    fireEvent.keyDown(window, { key: 'b', code: 'KeyB' });
    expect(screen.getByTestId('hotkey-capture-hint')).toBeInTheDocument();
    expect(useAppStore.getState().hotkeyBindings['trade.buyMarket']).toBe('Shift+B');

    // Rebind trade.buyMarket to Shift+S (same as trade.sellMarket -> triggers conflict banner)
    fireEvent.keyDown(window, { key: 'S', code: 'KeyS', shiftKey: true });

    expect(useAppStore.getState().hotkeyBindings['trade.buyMarket']).toBe('Shift+S');
    expect(screen.getByTestId('hotkey-conflict-banner')).toBeInTheDocument();

    // Reset restores default Shift+B and clears conflict
    fireEvent.click(screen.getByTestId('hotkey-reset-btn'));
    expect(useAppStore.getState().hotkeyBindings['trade.buyMarket']).toBe('Shift+B');
    expect(screen.queryByTestId('hotkey-conflict-banner')).not.toBeInTheDocument();

    // Pressing ui.openHotkeys combo (Ctrl+Shift+K) when not capturing closes the modal
    fireEvent.keyDown(window, { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true });
    expect(useAppStore.getState().isHotkeyModalOpen).toBe(false);
  });

  it('renders detached PopoutPanelShell with Link Group selector & Pin toggle, and applies remote linked symbols without echo loops', () => {
    const publishSpy = vi.spyOn(multiWindowLinkBus, 'publishSymbolChange');
    render(<PopoutPanelShell panel="tape" />);

    expect(screen.getByTestId('popout-panel-shell-tape')).toBeInTheDocument();

    // Switch color link group
    fireEvent.change(screen.getByTestId('popout-link-group-select'), {
      target: { value: 'GREEN' },
    });
    expect(useAppStore.getState().windowLinkGroup).toBe('GREEN');

    // Toggle Always-on-Top Pin button
    fireEvent.click(screen.getByTestId('popout-pin-toggle'));

    // Applying a remote linked symbol updates state WITHOUT re-broadcasting to bus and clears stale candles
    publishSpy.mockClear();
    act(() => {
      useAppStore.setState({
        candles: [
          {
            symbol: 'BTCUSDT',
            timeframe: '15m',
            openTimeMs: 1_700_000_000_000,
            open: 50_000,
            high: 50_100,
            low: 49_900,
            close: 50_050,
            volume: 10,
            isComplete: true,
            source: 'rest',
            ingestedAt: new Date(1_700_000_000_000).toISOString(),
          },
        ],
      });
      useAppStore.getState().applyRemoteLinkedSymbol('BINANCE:SPOT:ETHUSDT', 'ETHUSDT');
    });
    expect(useAppStore.getState().selectedSymbol).toBe('ETHUSDT');
    expect(useAppStore.getState().candles).toHaveLength(0);
    expect(publishSpy).not.toHaveBeenCalled();

    // Dual delivery (BroadcastChannel + Electron IPC) with same eventId is deduplicated
    const listener = vi.fn();
    const unsub = multiWindowLinkBus.subscribe(listener);
    const dupEv = {
      type: 'SYMBOL_CHANGE' as const,
      eventId: 'remote-win-42',
      senderWindowId: 'remote-win',
      linkGroup: 'GREEN' as const,
      instrumentId: 'BINANCE:SPOT:SOLUSDT',
      symbol: 'SOLUSDT',
      timestampMs: Date.now(),
    };
    multiWindowLinkBus.dispatchIncoming(dupEv);
    multiWindowLinkBus.dispatchIncoming(dupEv);
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();

    // Local user symbol change DOES broadcast on active link group
    act(() => {
      useAppStore.getState().setSelectedSymbol('SOLUSDT');
    });
    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        linkGroup: 'GREEN',
        symbol: 'SOLUSDT',
      }),
    );
    publishSpy.mockRestore();
  });
});
