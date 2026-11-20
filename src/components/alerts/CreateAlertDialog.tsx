import React, { useState } from 'react';
import {
  Bell,
  ChevronDown,
  Volume2,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { PriceAlertCondition, PriceAlertTriggerMode } from '../../types/market';
import { alertAudioManager } from '../../utils/alert-audio';

export const CreateAlertDialog: React.FC = () => {
  const isCreateAlertModalOpen = useAppStore((s) => s.isCreateAlertModalOpen);
  const createAlertTarget = useAppStore((s) => s.createAlertTarget);
  const closeCreateAlertModal = useAppStore((s) => s.closeCreateAlertModal);
  const addPriceAlert = useAppStore((s) => s.addPriceAlert);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);

  const [activeTab, setActiveTab] = useState<'settings' | 'notifications'>('settings');
  const [condition, setCondition] = useState<PriceAlertCondition>('crossing');
  const [priceInput, setPriceInput] = useState<string>(() =>
    createAlertTarget?.price ? String(createAlertTarget.price) : '0',
  );
  const [triggerMode, setTriggerMode] = useState<PriceAlertTriggerMode>('once');
  const [showToast, setShowToast] = useState(true);
  const [playSound, setPlaySound] = useState(true);
  const [soundType, setSoundType] = useState<'thin' | 'beep' | 'bell'>('thin');
  const [message, setMessage] = useState('');

  // Synchronize initial target price when dialog opens
  React.useEffect(() => {
    if (createAlertTarget) {
      setPriceInput(String(createAlertTarget.price));
      const autoMsg = `${createAlertTarget.symbol}, ${activeTimeframe} Crossing horizontal line at ${createAlertTarget.price}`;
      setMessage(autoMsg);
    }
  }, [createAlertTarget, activeTimeframe]);

  if (!isCreateAlertModalOpen || !createAlertTarget) {
    return null;
  }

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const targetPrice = parseFloat(priceInput);
    if (!Number.isFinite(targetPrice) || targetPrice <= 0) return;

    addPriceAlert({
      instrumentId: createAlertTarget.instrumentId,
      symbol: createAlertTarget.symbol,
      displayName: `${createAlertTarget.symbol} @ ${targetPrice}`,
      targetPrice,
      condition,
      triggerMode,
      message: message.trim() || undefined,
      drawingId: createAlertTarget.drawingId,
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
              fontWeight: activeTab === 'settings' ? 600 : 400,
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
              fontWeight: activeTab === 'notifications' ? 600 : 400,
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

              {/* Target Price */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, color: 'var(--text-secondary, #787b86)' }}>Target Price</label>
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
                    fontFamily: 'var(--font-mono, monospace)',
                  }}
                  required
                />
              </div>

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
                    <div style={{ fontWeight: 500 }}>Show toast notification</div>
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
                      <div style={{ fontWeight: 500 }}>Play sound</div>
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
                        onChange={(e) => {
                          const st = e.target.value as 'thin' | 'beep' | 'bell';
                          setSoundType(st);
                          alertAudioManager.playChime(st);
                        }}
                        style={{
                          padding: '6px 12px',
                          borderRadius: 4,
                          outline: 'none',
                        }}
                      >
                        <option value="thin">Thin chime</option>
                        <option value="beep">Beep tone</option>
                        <option value="bell">Resonant bell</option>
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
