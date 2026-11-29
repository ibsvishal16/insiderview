import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  RefreshCw,
  Shield,
  Unplug,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  ExnessConfigPayload,
  ExnessConfigView,
  ExnessConnectionTestResult,
} from '../../types/market';

export const ExnessSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isExnessSettingsModalOpen);
  const setIsOpen = useAppStore((s) => s.setExnessSettingsModalOpen);

  const [isLoading, setIsLoading] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [testResult, setTestResult] = useState<ExnessConnectionTestResult | null>(null);

  // Form State
  const [environment, setEnvironment] = useState<'real' | 'demo'>('real');
  const [accountId, setAccountId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [restBaseUrl, setRestBaseUrl] = useState('');
  const [wsUrl, setWsUrl] = useState('');
  const [symbolSuffix, setSymbolSuffix] = useState('');

  // Password visibility
  const [showApiKey, setShowApiKey] = useState(false);
  const [showApiSecret, setShowApiSecret] = useState(false);

  // Active status
  const [configView, setConfigView] = useState<ExnessConfigView | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setTestResult(null);
      return;
    }
    loadConfig();
  }, [isOpen]);

  const loadConfig = async () => {
    setIsLoading(true);
    try {
      const cfg = await backendClient.getExnessConfig();
      if (cfg) {
        setConfigView(cfg);
        setEnvironment(cfg.environment || 'real');
        setAccountId(cfg.accountId || '');
        setApiKey(cfg.maskedApiKey || '');
        setApiSecret(cfg.maskedApiSecret || '');
        setRestBaseUrl(cfg.restBaseUrl || '');
        setWsUrl(cfg.wsUrl || '');
        setSymbolSuffix(cfg.symbolSuffix || '');
      }
    } catch (err) {
      console.error('Failed to load Exness config:', err);
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen) return null;

  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const payload: Partial<ExnessConfigPayload> = {
        environment,
        accountId: accountId.trim(),
        apiKey: apiKey.trim(),
        apiSecret: apiSecret.trim(),
        restBaseUrl: restBaseUrl.trim() || undefined,
        wsUrl: wsUrl.trim() || undefined,
        symbolSuffix: symbolSuffix.trim(),
      };
      const res = await backendClient.testExnessConnection(payload);
      setTestResult(res);
      if (res.resolvedRestUrl && !restBaseUrl.trim()) {
        setRestBaseUrl(res.resolvedRestUrl);
      }
      if (res.resolvedWsUrl && !wsUrl.trim()) {
        setWsUrl(res.resolvedWsUrl);
      }
    } catch (err) {
      setTestResult({
        success: false,
        state: 'ERROR',
        message: err instanceof Error ? err.message : 'Unknown test failure',
        error: String(err),
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSaveAndConnect = async () => {
    setIsSaving(true);
    setTestResult(null);
    try {
      const payload: Partial<ExnessConfigPayload> = {
        environment,
        accountId: accountId.trim(),
        apiKey: apiKey.trim(),
        apiSecret: apiSecret.trim(),
        restBaseUrl: restBaseUrl.trim() || undefined,
        wsUrl: wsUrl.trim() || undefined,
        symbolSuffix: symbolSuffix.trim(),
        enabled: true,
      };

      // Perform real signed authentication / discovery test first
      const testRes = await backendClient.testExnessConnection(payload);
      if (!testRes.success) {
        setTestResult(testRes);
        return;
      }

      // Auto-apply resolved endpoints if discovered via gateway
      if (testRes.resolvedRestUrl && !payload.restBaseUrl) {
        payload.restBaseUrl = testRes.resolvedRestUrl;
        setRestBaseUrl(testRes.resolvedRestUrl);
      }
      if (testRes.resolvedWsUrl && !payload.wsUrl) {
        payload.wsUrl = testRes.resolvedWsUrl;
        setWsUrl(testRes.resolvedWsUrl);
      }

      const updated = await backendClient.saveExnessConfig(payload);
      if (updated) {
        setConfigView(updated);
        setTestResult(testRes);
        try {
          await backendClient.refreshInstruments();
        } catch (refreshErr) {
          console.warn('Non-critical catalog refresh warning during Exness save:', refreshErr);
        }
        // Automatically close modal upon successful save & connection
        setTimeout(() => {
          setIsOpen(false);
        }, 300);
      }
    } catch (err) {
      setTestResult({
        success: false,
        state: 'SAVE_FAILED',
        message: err instanceof Error ? err.message : 'Failed to save configuration',
        error: String(err),
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDisconnect = async () => {
    setIsSaving(true);
    try {
      const cleared = await backendClient.disconnectExness();
      if (cleared) {
        setConfigView(cleared);
        setApiKey('');
        setApiSecret('');
        setTestResult({
          success: false,
          state: 'DISCONNECTED',
          message: 'Exness API connection cleared and disconnected.',
        });
      }
    } catch (err) {
      console.error('Failed to disconnect Exness:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const isConnected =
    configView?.status?.auth &&
    typeof configView.status.auth === 'object' &&
    (configView.status.auth as Record<string, unknown>).state === 'AUTHENTICATED';

  return (
    <div
      className="tv-settings-backdrop"
      data-testid="exness-settings-modal"
      onClick={() => setIsOpen(false)}
    >
      <div
        className="tv-settings-modal"
        style={{
          maxWidth: '580px',
          height: 'auto',
          maxHeight: 'min(680px, calc(100vh - 40px))',
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="tv-settings-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 32,
                height: 32,
                borderRadius: 6,
                background: 'rgba(41, 98, 255, 0.12)',
                color: '#2962ff',
              }}
            >
              <Globe size={18} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h3 className="tv-settings-title" style={{ fontSize: 15 }}>
                  Exness API Settings
                </h3>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '2px 8px',
                    borderRadius: 12,
                    background: isConnected
                      ? 'rgba(16, 185, 129, 0.15)'
                      : configView?.isReady
                      ? 'rgba(245, 158, 11, 0.15)'
                      : 'rgba(113, 113, 122, 0.2)',
                    color: isConnected ? '#10B981' : configView?.isReady ? '#F59E0B' : '#A1A1AA',
                    border: `1px solid ${
                      isConnected
                        ? 'rgba(16, 185, 129, 0.3)'
                        : configView?.isReady
                        ? 'rgba(245, 158, 11, 0.3)'
                        : 'rgba(113, 113, 122, 0.3)'
                    }`,
                  }}
                >
                  {isConnected ? 'CONNECTED' : configView?.isReady ? 'CONFIGURED' : 'DISCONNECTED'}
                </span>
              </div>
              <div style={{ fontSize: 11, color: '#787b86', marginTop: 2 }}>
                Direct market data connection for Forex, US Stocks, and Benchmark Indices
              </div>
            </div>
          </div>
          <button
            type="button"
            className="tv-settings-close-btn"
            onClick={() => setIsOpen(false)}
            title="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Content Body */}
        <div
          style={{
            padding: '16px 20px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            flex: 1,
          }}
        >
          {isLoading ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '40px 0', gap: 10, color: '#787b86' }}>
              <Loader2 className="spin-icon" size={26} color="#2962ff" />
              <span style={{ fontSize: 12 }}>Loading Exness configuration...</span>
            </div>
          ) : (
            <>
              {/* Informational Guidance Banner */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  padding: '10px 12px',
                  background: 'rgba(41, 98, 255, 0.08)',
                  border: '1px solid rgba(41, 98, 255, 0.25)',
                  borderRadius: 6,
                  fontSize: 11.5,
                  color: '#d1d4dc',
                  lineHeight: '1.45',
                }}
              >
                <Shield size={16} color="#2962ff" style={{ flexShrink: 0, marginTop: 1 }} />
                <div>
                  Apne Exness Personal Area (PA) me jakar <strong style={{ color: '#fff' }}>Settings &rarr; API Management</strong> se API Key aur Secret generate karein. Credentials ko SQLite database me safely encrypt karke rakha jata hai.
                </div>
              </div>

              {/* Form Grid */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {/* Environment & Account ID Row */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                      Account Environment
                    </label>
                    <select
                      value={environment}
                      onChange={(e) => setEnvironment(e.target.value as 'real' | 'demo')}
                      className="tv-setting-select"
                      style={{ width: '100%', height: 32, fontSize: 12 }}
                    >
                      <option value="real">Real Account (Live)</option>
                      <option value="demo">Demo Account (Trial)</option>
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                      Account ID / Number
                    </label>
                    <input
                      type="text"
                      value={accountId}
                      onChange={(e) => setAccountId(e.target.value)}
                      placeholder="e.g. 12345678"
                      className="tv-setting-input"
                      style={{ width: '100%', height: 32, fontSize: 12 }}
                    />
                  </div>
                </div>

                {/* API Key */}
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                    API Key
                  </label>
                  <div style={{ position: 'relative', width: '100%' }}>
                    <input
                      type={showApiKey ? 'text' : 'password'}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="Exness API Key"
                      className="tv-setting-input"
                      style={{ width: '100%', height: 32, fontSize: 12, paddingRight: 32 }}
                    />
                    <button
                      type="button"
                      style={{
                        position: 'absolute',
                        right: 8,
                        top: 7,
                        background: 'transparent',
                        border: 'none',
                        color: '#787b86',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                      onClick={() => setShowApiKey(!showApiKey)}
                    >
                      {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>

                {/* API Secret */}
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                    API Secret
                  </label>
                  <div style={{ position: 'relative', width: '100%' }}>
                    <input
                      type={showApiSecret ? 'text' : 'password'}
                      value={apiSecret}
                      onChange={(e) => setApiSecret(e.target.value)}
                      placeholder="Exness API Secret Key"
                      className="tv-setting-input"
                      style={{ width: '100%', height: 32, fontSize: 12, paddingRight: 32 }}
                    />
                    <button
                      type="button"
                      style={{
                        position: 'absolute',
                        right: 8,
                        top: 7,
                        background: 'transparent',
                        border: 'none',
                        color: '#787b86',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                      onClick={() => setShowApiSecret(!showApiSecret)}
                    >
                      {showApiSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>

                {/* REST Base URL - Auto-Discovered & Read-Only */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <label style={{ fontSize: 11, fontWeight: 600, color: '#787b86' }}>
                      REST API Base URL
                    </label>
                    <span style={{ fontSize: 10, color: '#2962ff', fontWeight: 600 }}>
                      Auto-Discovered
                    </span>
                  </div>
                  <input
                    type="text"
                    value={restBaseUrl}
                    readOnly
                    placeholder="Auto-resolved via Key Management Gateway (/v1/trading/access-point)"
                    className="tv-setting-input"
                    style={{ width: '100%', height: 32, fontSize: 11.5, background: '#191d26', color: '#9db2c8', cursor: 'default' }}
                  />
                  <div style={{ fontSize: 10, color: '#5d606b', marginTop: 3 }}>
                    Signed Gateway discovery se dynamically resolve hota hai (e.g. https://api.exness.com)
                  </div>
                </div>

                {/* WebSocket URL - Auto-Discovered & Read-Only */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <label style={{ fontSize: 11, fontWeight: 600, color: '#787b86' }}>
                      WebSocket Stream URL
                    </label>
                    <span style={{ fontSize: 10, color: '#2962ff', fontWeight: 600 }}>
                      Auto-Discovered
                    </span>
                  </div>
                  <input
                    type="text"
                    value={wsUrl}
                    readOnly
                    placeholder="Auto-derived: wss://{access_point}/v1/server-events/accounts/{account_id}/ws/ticks"
                    className="tv-setting-input"
                    style={{ width: '100%', height: 32, fontSize: 11.5, background: '#191d26', color: '#9db2c8', cursor: 'default' }}
                  />
                  <div style={{ fontSize: 10, color: '#5d606b', marginTop: 3 }}>
                    Ed25519-signed live ticks stream path: /v1/server-events/accounts/{accountId || '{id}'}/ws/ticks
                  </div>
                </div>

                {/* Symbol Suffix */}
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#787b86', marginBottom: 4 }}>
                    Symbol Suffix <span style={{ color: '#5d606b' }}>(Optional)</span>
                  </label>
                  <input
                    type="text"
                    value={symbolSuffix}
                    onChange={(e) => setSymbolSuffix(e.target.value)}
                    placeholder="e.g. m (for Standard Mini) or .pro (for Pro account)"
                    className="tv-setting-input"
                    style={{ width: '100%', height: 32, fontSize: 12 }}
                  />
                </div>
              </div>

              {/* Test Connection Banner */}
              {testResult && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 6,
                    fontSize: 11.5,
                    background: testResult.success ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
                    border: `1px solid ${testResult.success ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)'}`,
                    color: testResult.success ? '#10B981' : '#EF4444',
                  }}
                >
                  {testResult.success ? (
                    <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                  ) : (
                    <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                  )}
                  <div>
                    <div style={{ fontWeight: 600 }}>{testResult.message}</div>
                    {testResult.authenticatedAt && (
                      <div style={{ fontSize: 10.5, opacity: 0.85, marginTop: 2 }}>
                        Authenticated at: {new Date(testResult.authenticatedAt).toLocaleTimeString()}
                      </div>
                    )}
                    {testResult.error && (
                      <div style={{ fontSize: 10.5, opacity: 0.85, marginTop: 2, fontFamily: 'var(--font-ui)' }}>
                        Error: {testResult.error}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          className="tv-settings-footer"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 20px',
            borderTop: '1px solid #2a2e39',
            background: '#171B26',
          }}
        >
          <div>
            {configView?.hasApiKey && (
              <button
                type="button"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  background: 'transparent',
                  border: 'none',
                  color: '#EF4444',
                  fontSize: 11.5,
                  cursor: 'pointer',
                  padding: 0,
                }}
                onClick={handleDisconnect}
                disabled={isSaving}
              >
                <Unplug size={14} />
                Disconnect & Clear
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="tv-btn-cancel"
              onClick={() => setIsOpen(false)}
            >
              Cancel
            </button>

            <button
              type="button"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 12px',
                height: 32,
                borderRadius: 4,
                background: '#2A2E39',
                border: '1px solid #363A45',
                color: '#fff',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
              onClick={handleTestConnection}
              disabled={isTesting || isSaving}
            >
              {isTesting ? (
                <>
                  <Loader2 size={13} className="spin-icon" />
                  Testing...
                </>
              ) : (
                <>
                  <RefreshCw size={13} />
                  Test Connection
                </>
              )}
            </button>

            <button
              type="button"
              className="tv-btn-ok"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 16px',
                height: 32,
                borderRadius: 4,
                fontSize: 12,
                fontWeight: 600,
                opacity: testResult?.success ? 1 : 0.5,
                cursor: testResult?.success ? 'pointer' : 'not-allowed',
              }}
              onClick={handleSaveAndConnect}
              disabled={isSaving || isTesting || !testResult?.success}
              title={testResult?.success ? 'Save & Connect to Exness' : 'Test Connection successfully first before saving'}
            >
              {isSaving ? (
                <>
                  <Loader2 size={13} className="spin-icon" />
                  Saving...
                </>
              ) : (
                'Save & Connect'
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
