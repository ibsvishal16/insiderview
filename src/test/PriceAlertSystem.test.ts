import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from '../store/useAppStore';
import {
  ALERT_SOUND_OPTIONS,
  alertAudioManager,
  getAlertSoundLabel,
  normalizeAlertSoundType,
} from '../utils/alert-audio';

describe('Price Alert System & Background Evaluation', () => {
  beforeEach(() => {
    useAppStore.setState({
      alerts: [],
      isCreateAlertModalOpen: false,
      createAlertTarget: null,
      activeTriggeredAlertToast: null,
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
    });
  });

  it('creates an alert with condition, target price, and frequency', () => {
    const store = useAppStore.getState();
    const created = store.addPriceAlert({
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      displayName: 'BTCUSDT @ 65000',
      targetPrice: 65000,
      condition: 'crossing_up',
      triggerMode: 'once',
      playSound: true,
      showToast: true,
      soundType: 'thin',
      status: 'ACTIVE',
    });

    expect(created.id).toBeDefined();
    expect(useAppStore.getState().alerts.length).toBe(1);
    expect(useAppStore.getState().alerts[0].targetPrice).toBe(65000);
    expect(useAppStore.getState().alerts[0].status).toBe('ACTIVE');
  });

  it('triggers alert in background when price crosses target, even for another script', () => {
    const store = useAppStore.getState();
    // Add alert on ETHUSDT (while chart is on BTCUSDT)
    store.addPriceAlert({
      id: 'alert-eth-1',
      symbol: 'ETHUSDT',
      instrumentId: 'BINANCE:SPOT:ETHUSDT',
      displayName: 'ETHUSDT @ 3500',
      targetPrice: 3500,
      condition: 'crossing_up',
      triggerMode: 'once',
      playSound: true,
      showToast: true,
      status: 'ACTIVE',
      lastEvaluatedPrice: 3490,
    });

    // Simulate price moving across 3500 from 3490 to 3510 via ticker snapshot or background stream
    useAppStore.getState().evaluatePriceAlerts('BINANCE:SPOT:ETHUSDT', 3510);

    const alertsAfter = useAppStore.getState().alerts;
    expect(alertsAfter[0].status).toBe('TRIGGERED');
    expect(alertsAfter[0].triggeredAtMs).toBeDefined();

    // Verify toast notification is set
    const toast = useAppStore.getState().activeTriggeredAlertToast;
    expect(toast).not.toBeNull();
    expect(toast?.symbol).toBe('ETHUSDT');
  });

  it('supports pause/resume and deletion of alerts', () => {
    const store = useAppStore.getState();
    store.addPriceAlert({
      id: 'alert-test-toggle',
      symbol: 'SOLUSDT',
      instrumentId: 'BINANCE:SPOT:SOLUSDT',
      displayName: 'SOLUSDT @ 150',
      targetPrice: 150,
      condition: 'greater_than',
      triggerMode: 'every_time',
      playSound: true,
      showToast: true,
      status: 'ACTIVE',
    });

    // Toggle to DISABLED
    store.togglePriceAlertStatus('alert-test-toggle');
    expect(useAppStore.getState().alerts[0].status).toBe('DISABLED');

    // Toggle back to ACTIVE
    store.togglePriceAlertStatus('alert-test-toggle');
    expect(useAppStore.getState().alerts[0].status).toBe('ACTIVE');

    // Delete alert
    store.deletePriceAlert('alert-test-toggle');
    expect(useAppStore.getState().alerts.length).toBe(0);
  });

  it('exposes 4 selectable alert sounds (bell, thin, beep, radar) and persists soundType on alerts', () => {
    expect(ALERT_SOUND_OPTIONS.map((o) => o.id)).toEqual(['bell', 'thin', 'beep', 'radar']);
    expect(normalizeAlertSoundType('radar')).toBe('radar');
    expect(normalizeAlertSoundType('unknown', 'bell')).toBe('bell');
    expect(getAlertSoundLabel('radar')).toBe('Radar');
    expect(getAlertSoundLabel('thin')).toBe('Chime');
    expect(getAlertSoundLabel('beep')).toBe('Pulse');
    expect(getAlertSoundLabel('bell')).toBe('Bell');

    for (const opt of ALERT_SOUND_OPTIONS) {
      expect(() => alertAudioManager.playChime(opt.id)).not.toThrow();
    }

    const created = useAppStore.getState().addPriceAlert({
      symbol: 'NIFTY 50',
      instrumentId: 'FYERS:INDEX:NIFTY50',
      displayName: 'NIFTY 50 @ 25500',
      targetPrice: 25500,
      condition: 'crossing_up',
      triggerMode: 'once',
      playSound: true,
      showToast: true,
      soundType: 'radar',
      status: 'ACTIVE',
    });
    expect(created.soundType).toBe('radar');
    expect(useAppStore.getState().alerts[0].soundType).toBe('radar');
  });
});
