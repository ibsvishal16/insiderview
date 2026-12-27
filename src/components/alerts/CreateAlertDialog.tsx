import React, { useState } from 'react';
import {
  Bell,
  ChevronDown,
  Send,
  Volume2,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { AlertSoundType, AlertSourceKind, PriceAlertCondition, PriceAlertTriggerMode } from '../../types/market';
import { alertAudioManager, ALERT_SOUND_OPTIONS } from '../../utils/alert-audio';
import { sendTelegramAlertMessage } from '../../utils/alertEngine';

const ALERT_SOURCE_OPTIONS: ReadonlyArray<{ id: AlertSourceKind; label: string }> = [
  { id: 'price', label: 'Price Level' },
  { id: 'drawing_trendline', label: 'Drawing Trendline / Ray' },
  { id: 'indicator_rsi', label: 'RSI (Relative Strength Index)' },
  { id: 'indicator_ema', label: 'EMA Price Cross' },
  { id: 'indicator_supertrend', label: 'Supertrend Flip' },
  { id: 'indicator_vwap', label: 'Session VWAP Cross' },
  { id: 'indicator_macd', label: 'MACD Signal Crossover' },
];

export const CreateAlertDialog: React.FC = () => {
  const isCreateAlertModalOpen = useAppStore((s) => s.isCreateAlertModalOpen);
  const createAlertTarget = useAppStore((s) => s.createAlertTarget);
  const closeCreateAlertModal = useAppStore((s) => s.closeCreateAlertModal);
  const addPriceAlert = useAppStore((s) => s.addPriceAlert);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const telegramAlertConfig = useAppStore((s) => s.telegramAlertConfig);
  const updateTelegramAlertConfig = useAppStore((s) => s.updateTelegramAlertConfig);

  const [activeTab, setActiveTab] = useState<'settings' | 'notifications'>('settings');
  const [sourceKind, setSourceKind] = useState<AlertSourceKind>('price');
  const [condition, setCondition] = useState<PriceAlertCondition>('crossing');
  const [priceInput, setPriceInput] = useState<string>(() =>
    createAlertTarget?.price ? String(createAlertTarget.price) : '0',
  );
  const [indicatorPeriod, setIndicatorPeriod] = useState<string>('14');
  const [indicatorThreshold, setIndicatorThreshold] = useState<string>('70');
  const [triggerMode, setTriggerMode] = useState<PriceAlertTriggerMode>('once');
  const [showToast, setShowToast] = useState(true);
  const [playSound, setPlaySound] = useState(true);
  const [sendDesktopNotification, setSendDesktopNotification] = useState(true);
  const [sendTelegram, setSendTelegram] = useState<boolean>(() => Boolean(telegramAlertConfig.enabled));
  const [telegramTestStatus, setTelegramTestStatus] = useState<string | null>(null);
  const [soundType, setSoundType] = useState<AlertSoundType>('thin');
  const [message, setMessage] = useState('');

  // Synchronize initial target price & source kind when dialog opens
  React.useEffect(() => {
    if (createAlertTarget) {
      const nextKind: AlertSourceKind = createAlertTarget.sourceKind ?? 'price';
      setSourceKind(nextKind);
      setPriceInput(String(createAlertTarget.price));
      setSendTelegram(Boolean(useAppStore.getState().telegramAlertConfig.enabled));
      setTelegramTestStatus(null);
      const autoMsg =
        nextKind === 'drawing_trendline'
          ? `${createAlertTarget.symbol}, ${activeTimeframe} Crossing sloped trendline`
          : `${createAlertTarget.symbol}, ${activeTimeframe} Crossing horizontal line at ${createAlertTarget.price}`;
      setMessage(autoMsg);
    }
  }, [createAlertTarget, activeTimeframe]);

  if (!isCreateAlertModalOpen || !createAlertTarget) {
    return null;
  }

  const isIndicatorSource = sourceKind.startsWith('indicator_');

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedPrice = parseFloat(priceInput);
    const parsedPeriod = Math.max(2, Math.min(250, Math.round(parseFloat(indicatorPeriod) || 14)));
    const parsedThreshold = parseFloat(indicatorThreshold);

    if (!isIndicatorSource && (!Number.isFinite(parsedPrice) || parsedPrice <= 0)) return;

    const targetPrice = isIndicatorSource
      ? sourceKind === 'indicator_rsi' && Number.isFinite(parsedThreshold)
        ? parsedThreshold
        : Number.isFinite(parsedPrice) && parsedPrice > 0
          ? parsedPrice
          : createAlertTarget.price || 1
      : parsedPrice;

    const sourceLabel =
      sourceKind === 'drawing_trendline'
        ? `${createAlertTarget.symbol} Trendline`
        : sourceKind === 'indicator_rsi'
          ? `${createAlertTarget.symbol} RSI(${parsedPeriod}) @ ${Number.isFinite(parsedThreshold) ? parsedThreshold : 70}`
          : sourceKind === 'indicator_ema'
            ? `${createAlertTarget.symbol} EMA(${parsedPeriod})`
            : sourceKind === 'indicator_supertrend'
              ? `${createAlertTarget.symbol} Supertrend(${parsedPeriod})`
              : sourceKind === 'indicator_vwap'
                ? `${createAlertTarget.symbol} VWAP`
                : sourceKind === 'indicator_macd'
                  ? `${createAlertTarget.symbol} MACD Signal`
                  : `${createAlertTarget.symbol} @ ${targetPrice}`;

    addPriceAlert({
      instrumentId: createAlertTarget.instrumentId,
      symbol: createAlertTarget.symbol,
      displayName: sourceLabel,
      targetPrice,
      condition,
      triggerMode,
      message: message.trim() || undefined,
      drawingId: createAlertTarget.drawingId,
      sourceKind,
      trendlineAnchor:
        sourceKind === 'drawing_trendline' ? createAlertTarget.trendlineAnchor : undefined,
      indicatorPeriod: isIndicatorSource ? parsedPeriod : undefined,
      indicatorThreshold:
        sourceKind === 'indicator_rsi' || sourceKind === 'indicator_supertrend'
          ? Number.isFinite(parsedThreshold)
            ? parsedThreshold
            : sourceKind === 'indicator_rsi'
              ? 70
              : 3
          : undefined,
      sendDesktopNotification,
      sendTelegram,
      status: 'ACTIVE',
      playSound,
      showToast,
      soundType,
    });
  };

  return (
    <div
      className="alert-modal-backdrop"
      data-testid="create-alert-modal-backdrop"
      onClick={closeCreateAlertModal}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 9999,
        backdropFilter: 'blur(2px)',
      }}
    >
      <div
        className="alert-modal-content"
        data-testid="create-alert-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 440,
          maxWidth: '92vw',
          borderRadius: 8,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          fontSize: 13,
        }}
      >
        {/* Header */}
        <div
          className="alert-modal-header"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 15 }}>
            <Bell size={18} color="#2962ff" />
            <span>
              Create alert on {createAlertTarget.symbol}, {activeTimeframe}
            </span>
          </div>
          <button
            type="button"
            data-testid="alert-modal-close"
            onClick={closeCreateAlertModal}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--text-secondary, #787b86)',
              padding: 4,
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Tab selection */}
        <div
          className="alert-tab-bar"
          style={{
            display: 'flex',
            padding: '0 16px',
            gap: 20,
          }}
        >
          <button
            type="button"
            data-testid="alert-tab-settings"
            onClick={() => setActiveTab('settings')}
            style={{
              padding: '10px 4px',
              border: 'none',
              background: 'none',
              cursor: 'pointer',
              fontWeight: 600,
              color: activeTab === 'settings' ? '#2962ff' : 'var(--text-secondary, #787b86)',
              borderBottom: activeTab === 'settings' ? '2px solid #2962ff' : '2px solid transparent',
            }}
          >
            Settings
          </button>
          <button
            type="button"
            data-testid="alert-tab-notifications"
            onClick={() => setActiveTab('notifications')}
            style={{
              padding: '10px 4px',
              border: 'none',
              background: 'none',
              cursor: 'pointer',
              fontWeight: 600,
              color: activeTab === 'notifications' ? '#2962ff' : 'var(--text-secondary, #787b86)',
              borderBottom: activeTab === 'notifications' ? '2px solid #2962ff' : '2px solid transparent',
            }}
          >
            Notifications
          </button>
        </div>

        {/* Body Form */}
        <form onSubmit={handleCreate} style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {activeTab === 'settings' ? (
            <>
              {/* Alert Source */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, color: 'var(--text-secondary, #787b86)' }}>Alert Source</label>
                <div style={{ position: 'relative' }}>
                  <select
                    data-testid="alert-source-select"
                    className="alert-input-field"
                    value={sourceKind}
                    onChange={(e) => {
                      const next = e.target.value as AlertSourceKind;
                      setSourceKind(next);
                      if (next === 'indicator_rsi') {
                        setIndicatorPeriod('14');
                        setIndicatorThreshold('70');
                      } else if (next === 'indicator_ema') {
                        setIndicatorPeriod('20');
                      } else if (next === 'indicator_supertrend') {
                        setIndicatorPeriod('10');
                        setIndicatorThreshold('3');
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '8px 30px 8px 12px',
                      borderRadius: 4,
                      outline: 'none',
                      appearance: 'none',
                    }}
                  >
                    {ALERT_SOURCE_OPTIONS.filter(
                      (opt) => opt.id !== 'drawing_trendline' || Boolean(createAlertTarget.trendlineAnchor),
                    ).map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    size={14}
                    style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: '#787b86' }}
                  />
                </div>
              </div>

              {/* Condition */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, color: 'var(--text-secondary, #787b86)' }}>Condition</label>
                <div style={{ position: 'relative' }}>
                  <select
                    data-testid="alert-condition-select"
                    className="alert-input-field"
                    value={condition}
                    onChange={(e) => setCondition(e.target.value as PriceAlertCondition)}
                    style={{
                      width: '100%',
                      padding: '8px 30px 8px 12px',
                      borderRadius: 4,
                      outline: 'none',
                      appearance: 'none',
                    }}
                  >
                    <option value="crossing">Crossing</option>
                    <option value="crossing_up">Crossing Up</option>
                    <option value="crossing_down">Crossing Down</option>
                    <option value="greater_than">Greater Than</option>
                    <option value="less_than">Less Than</option>
                  </select>
                  <ChevronDown
                    size={14}
                    style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: '#787b86' }}
                  />
                </div>
              </div>

              {/* Target Price OR Indicator Parameters */}
              {!isIndicatorSource ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary, #787b86)' }}>
                    {sourceKind === 'drawing_trendline' ? 'Reference Anchor Price (Dynamic Slope Active)' : 'Target Price'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    data-testid="alert-price-input"
                    className="alert-input-field"
                    value={priceInput}
                    onChange={(e) => setPriceInput(e.target.value)}
                    style={{
                      padding: '8px 12px',
                      borderRadius: 4,
                      outline: 'none',
                      fontFamily: 'var(--font-ui)',
                    }}
                    required
                  />
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  {(sourceKind === 'indicator_rsi' ||
                    sourceKind === 'indicator_ema' ||
                    sourceKind === 'indicator_supertrend') && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <label style={{ fontSize: 12, color: 'var(--text-secondary, #787b86)' }}>
                        Indicator Period
                      </label>
                      <input
                        type="number"
                        min={2}
                        max={250}
                        data-testid="alert-indicator-period-input"
                        className="alert-input-field"
                        value={indicatorPeriod}
                        onChange={(e) => setIndicatorPeriod(e.target.value)}
                        style={{ padding: '7px 10px', borderRadius: 4, outline: 'none' }}
                      />
                    </div>
                  )}
                  {(sourceKind === 'indicator_rsi' || sourceKind === 'indicator_supertrend') && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <label style={{ fontSize: 12, color: 'var(--text-secondary, #787b86)' }}>
                        {sourceKind === 'indicator_rsi' ? 'RSI Threshold (e.g. 70 / 30)' : 'ATR Multiplier'}
                      </label>
                      <input
                        type="number"
                        step="any"
                        data-testid="alert-indicator-threshold-input"
                        className="alert-input-field"
                        value={indicatorThreshold}
                        onChange={(e) => setIndicatorThreshold(e.target.value)}
                        style={{ padding: '7px 10px', borderRadius: 4, outline: 'none' }}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Trigger Frequency */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, color: 'var(--text-secondary, #787b86)' }}>Trigger</label>
                <div style={{ display: 'flex', gap: 16 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="triggerMode"
                      value="once"
                      checked={triggerMode === 'once'}
                      onChange={() => setTriggerMode('once')}
                    />
                    <span>Only Once</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="triggerMode"
                      value="every_time"
                      checked={triggerMode === 'every_time'}
                      onChange={() => setTriggerMode('every_time')}
                    />
                    <span>Every Time</span>
                  </label>
                </div>
              </div>

              {/* Message */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, color: 'var(--text-secondary, #787b86)' }}>Message</label>
                <textarea
                  data-testid="alert-message-input"
                  className="alert-input-field"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={2}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 4,
                    outline: 'none',
                    resize: 'none',
                  }}
                />
              </div>
            </>
          ) : (
            <>
              {/* Notification tab items */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={showToast}
                    onChange={(e) => setShowToast(e.target.checked)}
                  />
                  <div>
                    <div style={{ fontWeight: 600 }}>Show toast notification</div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)' }}>
                      Displays an onsite notification in the app corner.
                    </div>
                  </div>
                </label>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={playSound}
                      onChange={(e) => setPlaySound(e.target.checked)}
                    />
                    <div>
                      <div style={{ fontWeight: 600 }}>Play sound</div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)' }}>
                        Plays an audio cue when your alert triggers.
                      </div>
                    </div>
                  </label>

                  {playSound && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingLeft: 24 }}>
                      <select
                        value={soundType}
                        className="alert-input-field"
                        data-testid="desktop-alert-sound-select"
                        onChange={(e) => {
                          const st = e.target.value as AlertSoundType;
                          setSoundType(st);
                          alertAudioManager.playChime(st);
                        }}
                        style={{
                          padding: '6px 12px',
                          borderRadius: 4,
                          outline: 'none',
                        }}
                      >
                        {ALERT_SOUND_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="alert-btn-cancel"
                        title="Preview sound"
                        onClick={() => alertAudioManager.playChime(soundType)}
                        style={{
                          borderRadius: 4,
                          padding: '5px 8px',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <Volume2 size={14} />
                        <span>Test</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Desktop OS Notification */}
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="alert-desktop-notify-toggle"
                    checked={sendDesktopNotification}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setSendDesktopNotification(next);
                      if (
                        next &&
                        typeof Notification !== 'undefined' &&
                        Notification.permission === 'default'
                      ) {
                        void Notification.requestPermission();
                      }
                    }}
                  />
                  <div>
                    <div style={{ fontWeight: 600 }}>Desktop OS notification</div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)' }}>
                      Triggers a native Windows/OS banner even if Insiderview is minimized.
                    </div>
                  </div>
                </label>

                {/* Telegram Bot Delivery */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: 10,
                    borderRadius: 6,
                    background: 'rgba(41, 98, 255, 0.06)',
                    border: '1px solid rgba(41, 98, 255, 0.25)',
                  }}
                >
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      data-testid="alert-telegram-toggle"
                      checked={sendTelegram}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setSendTelegram(checked);
                        // Only auto-enable global Telegram config when checking ON (never globally disable other active alerts on uncheck/cancel!)
                        if (checked && !telegramAlertConfig.enabled) {
                          updateTelegramAlertConfig({ enabled: true });
                        }
                      }}
                    />
                    <div>
                      <div style={{ fontWeight: 600 }}>Send alert to Telegram Bot</div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)' }}>
                        Instant phone push via your private Telegram Bot API.
                      </div>
                    </div>
                  </label>

                  {sendTelegram && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 22 }}>
                      <input
                        type="password"
                        data-testid="alert-telegram-token-input"
                        className="alert-input-field"
                        placeholder="Bot Token (from @BotFather)"
                        value={telegramAlertConfig.botToken}
                        onChange={(e) =>
                          updateTelegramAlertConfig({ botToken: e.target.value, enabled: true })
                        }
                        style={{ padding: '6px 10px', borderRadius: 4, fontSize: 12, outline: 'none' }}
                      />
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          type="text"
                          data-testid="alert-telegram-chatid-input"
                          className="alert-input-field"
                          placeholder="Chat ID (e.g. 123456789)"
                          value={telegramAlertConfig.chatId}
                          onChange={(e) =>
                            updateTelegramAlertConfig({ chatId: e.target.value, enabled: true })
                          }
                          style={{ flex: 1, padding: '6px 10px', borderRadius: 4, fontSize: 12, outline: 'none' }}
                        />
                        <button
                          type="button"
                          data-testid="alert-telegram-test-btn"
                          className="alert-btn-cancel"
                          onClick={async () => {
                            setTelegramTestStatus('Sending...');
                            const res = await sendTelegramAlertMessage(
                              telegramAlertConfig.botToken,
                              telegramAlertConfig.chatId,
                              `✅ Insiderview Desktop Telegram alert test succeeded for ${createAlertTarget.symbol}!`,
                            );
                            setTelegramTestStatus(res.ok ? 'Sent ✓' : res.error || 'Failed');
                          }}
                          style={{
                            borderRadius: 4,
                            padding: '5px 9px',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 11.5,
                          }}
                        >
                          <Send size={12} />
                          <span>Test</span>
                        </button>
                      </div>
                      {telegramTestStatus && (
                        <span
                          data-testid="alert-telegram-test-status"
                          style={{
                            fontSize: 11,
                            color: telegramTestStatus.includes('✓') ? '#10B981' : '#F43F5E',
                          }}
                        >
                          {telegramTestStatus}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          {/* Footer buttons */}
          <div
            className="alert-modal-footer"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 10,
              marginTop: 10,
              paddingTop: 12,
            }}
          >
            <button
              type="button"
              className="alert-btn-cancel"
              data-testid="alert-modal-cancel"
              onClick={closeCreateAlertModal}
              style={{
                padding: '7px 16px',
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="alert-modal-submit"
              style={{
                padding: '7px 18px',
                borderRadius: 4,
                border: 'none',
                background: '#2962ff',
                color: '#fff',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Create
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
