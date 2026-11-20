import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Unplug,
  X,
  Key,
  ShieldCheck,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  SamcoConfigPayload,
  SamcoConfigView,
  SamcoConnectionTestResult,
} from '../../types/market';

export const SamcoSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isSamcoSettingsModalOpen);
  const setIsOpen = useAppStore((s) => s.setSamcoSettingsModalOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme === 'dark';

  const [isLoading, setIsLoading] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [testResult, setTestResult] = useState<SamcoConnectionTestResult | null>(null);

  // Form State
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [autoLogin, setAutoLogin] = useState(false);
  const [paperTrading, setPaperTrading] = useState(false);

  // Password visibility
  const [showPassword, setShowPassword] = useState(false);
  const [showTotp, setShowTotp] = useState(false);
  const [showApiSecret, setShowApiSecret] = useState(false);

  // Active status
  const [configView, setConfigView] = useState<SamcoConfigView | null>(null);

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
      const cfg = await backendClient.getSamcoConfig();
      if (cfg) {
        setConfigView(cfg);
        if (cfg.userId) setUserId(cfg.userId);
        if (cfg.hasPassword) setPassword('********');
        if (cfg.hasTotpSecret || cfg.hasYob) setTotpSecret('********');
        if (cfg.hasApiKey) setApiKey('********');
        if (cfg.hasApiSecret) setApiSecret('********');
        setAutoLogin(Boolean(cfg.autoLoginEnabled));
        setPaperTrading(Boolean(cfg.paperTradingMode));
      }
    } catch (err) {
      console.error('Failed to load SAMCO config:', err);
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen) return null;

  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const payload: Partial<SamcoConfigPayload> = {
        userId: userId.trim(),
        password: password.trim(),
        totpSecret: totpSecret.trim(),
        apiKey: apiKey.trim(),
        apiSecret: apiSecret.trim(),
        autoLoginEnabled: autoLogin,
        paperTradingMode: paperTrading,
      };
      const res = await backendClient.testSamcoConnection(payload);
      setTestResult(res);
      if (res.success || res.ok) {
        try {
          const cfg = await backendClient.getSamcoConfig();
          if (cfg) setConfigView(cfg);
        } catch {
          // ignore
        }
      }
    } catch (err) {
      setTestResult({
        success: false,
        ok: false,
        status: 'ERROR',
        message: err instanceof Error ? err.message : 'SAMCO test connection failed',
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const payload: Partial<SamcoConfigPayload> = {
        userId: userId.trim(),
        password: password.trim(),
        totpSecret: totpSecret.trim(),
        apiKey: apiKey.trim(),
        apiSecret: apiSecret.trim(),
        autoLoginEnabled: autoLogin,
        paperTradingMode: paperTrading,
      };
      const saved = await backendClient.saveSamcoConfig(payload);
      if (saved) {
        setConfigView(saved);
        setTestResult({
          success: true,
          ok: true,
          status: 'CONNECTED',
          message: 'SAMCO configuration saved and encrypted with Windows DPAPI.',
        });
      }
    } catch (err) {
      setTestResult({
        success: false,
        ok: false,
        status: 'ERROR',
        message: err instanceof Error ? err.message : 'Failed to save SAMCO configuration',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDisconnect = async () => {
    if (!confirm('Are you sure you want to disconnect SAMCO and clear encrypted credentials?')) {
      return;
    }
    setIsLoading(true);
    try {
      const res = await backendClient.disconnectSamco();
      if (res) {
        setConfigView(res);
        setPassword('');
        setTotpSecret('');
        setApiKey('');
        setApiSecret('');
        setTestResult({
          success: true,
          ok: true,
          status: 'DISCONNECTED',
          message: 'SAMCO disconnected and credentials cleared securely.',
        });
      }
    } catch (err) {
      console.error('Failed to disconnect SAMCO:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const themeColors = {
    bg: isDark ? '#1E222D' : '#FFFFFF',
    headerBg: isDark ? '#131722' : '#F8F9FD',
    text: isDark ? '#D1D4DC' : '#131722',
    subText: isDark ? '#787B86' : '#6A6D78',
    inputBg: isDark ? '#2A2E39' : '#F0F3FA',
    border: isDark ? '#2A2E39' : '#E0E3EB',
    activeBlue: '#2962FF',
    hoverBg: isDark ? '#2A2E39' : '#EBF0FA',
    success: '#089981',
    error: '#F23645',
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      data-testid="samco-settings-modal-backdrop"
      onClick={() => setIsOpen(false)}
    >
      <div
        style={{
          width: 540,
          maxHeight: '90vh',
          backgroundColor: themeColors.bg,
          border: `1px solid ${themeColors.border}`,
          borderRadius: 8,
          boxShadow: '0 12px 36px rgba(0,0,0,0.4)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        data-testid="samco-settings-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 20px',
            backgroundColor: themeColors.headerBg,
            borderBottom: `1px solid ${themeColors.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Globe size={20} color={themeColors.activeBlue} />
            <h2 style={{ fontSize: 16, fontWeight: 600, color: themeColors.text, margin: 0 }}>
              Samco Securities Integration
            </h2>
          </div>
          <button
            onClick={() => setIsOpen(false)}
            data-testid="samco-modal-close"
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              color: themeColors.subText,
              padding: 4,
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        <form
          onSubmit={handleSave}
          style={{
            padding: '20px',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            overflowY: 'auto',
          }}
        >
          {/* Status Banner */}
          <div
            style={{
              padding: '10px 14px',
              borderRadius: 6,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              backgroundColor: isDark ? 'rgba(41, 98, 255, 0.08)' : 'rgba(41, 98, 255, 0.05)',
              border: `1px solid ${isDark ? 'rgba(41, 98, 255, 0.2)' : 'rgba(41, 98, 255, 0.15)'}`,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {configView?.isLoggedIn || configView?.hasSession ? (
                <CheckCircle2 size={16} color={themeColors.success} />
              ) : (
                <AlertCircle size={16} color={themeColors.subText} />
              )}
              <span style={{ fontSize: 13, fontWeight: 500, color: themeColors.text }}>
                {configView?.isLoggedIn || configView?.hasSession ? 'Active Connection' : 'Broker Disconnected'}
              </span>
            </div>
            {(configView?.isLoggedIn || configView?.hasSession) && (
              <button
                type="button"
                onClick={handleDisconnect}
                data-testid="samco-disconnect-btn"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: themeColors.error,
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <Unplug size={12} />
                Disconnect
              </button>
            )}
          </div>

          {/* Test / Error Result Toast */}
          {testResult && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 6,
                fontSize: 12,
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                backgroundColor: testResult.success || testResult.ok
                  ? isDark
                    ? 'rgba(8, 153, 129, 0.15)'
                    : 'rgba(8, 153, 129, 0.1)'
                  : isDark
                    ? 'rgba(242, 54, 69, 0.15)'
                    : 'rgba(242, 54, 69, 0.1)',
                color: testResult.success || testResult.ok ? themeColors.success : themeColors.error,
              }}
              data-testid="samco-test-result-banner"
            >
              {testResult.success || testResult.ok ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
              <div>
                <div style={{ fontWeight: 600 }}>
                  {testResult.success || testResult.ok ? 'Connection Verified' : 'Connection Error'}
                </div>
                <div>{testResult.message || testResult.error}</div>
              </div>
            </div>
          )}

          {/* User ID */}
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: themeColors.subText, marginBottom: 6 }}>
              Client ID / User Code
            </label>
            <input
              type="text"
              data-testid="samco-user-id"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              placeholder="e.g. SA12345"
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 4,
                border: `1px solid ${themeColors.border}`,
                backgroundColor: themeColors.inputBg,
                color: themeColors.text,
                fontSize: 13,
                boxSizing: 'border-box',
              }}
              required
            />
          </div>

          {/* Password */}
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: themeColors.subText, marginBottom: 6 }}>
              Trading Password
            </label>
            <div style={{ position: 'relative' }}>
              <input
                type={showPassword ? 'text' : 'password'}
                data-testid="samco-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter trading password"
                style={{
                  width: '100%',
                  padding: '8px 36px 8px 12px',
                  borderRadius: 4,
                  border: `1px solid ${themeColors.border}`,
                  backgroundColor: themeColors.inputBg,
                  color: themeColors.text,
                  fontSize: 13,
                  boxSizing: 'border-box',
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={{
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  color: themeColors.subText,
                }}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {/* 2FA / TOTP Secret */}
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: themeColors.subText, marginBottom: 6 }}>
              TOTP Secret / Authenticator Key
            </label>
            <div style={{ position: 'relative' }}>
              <input
                type={showTotp ? 'text' : 'password'}
                data-testid="samco-totp"
                value={totpSecret}
                onChange={(e) => setTotpSecret(e.target.value)}
                placeholder="Base32 TOTP secret string"
                style={{
                  width: '100%',
                  padding: '8px 36px 8px 12px',
                  borderRadius: 4,
                  border: `1px solid ${themeColors.border}`,
                  backgroundColor: themeColors.inputBg,
                  color: themeColors.text,
                  fontSize: 13,
                  boxSizing: 'border-box',
                }}
              />
              <button
                type="button"
                onClick={() => setShowTotp(!showTotp)}
                style={{
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  color: themeColors.subText,
                }}
              >
                {showTotp ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {/* API Key */}
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: themeColors.subText, marginBottom: 6 }}>
              API Key (Developer Portal)
            </label>
            <input
              type="text"
              data-testid="samco-api-key"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Developer App API Key"
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 4,
                border: `1px solid ${themeColors.border}`,
                backgroundColor: themeColors.inputBg,
                color: themeColors.text,
                fontSize: 13,
                boxSizing: 'border-box',
              }}
            />
          </div>

          {/* API Secret */}
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: themeColors.subText, marginBottom: 6 }}>
              API Secret
            </label>
            <div style={{ position: 'relative' }}>
              <input
                type={showApiSecret ? 'text' : 'password'}
                data-testid="samco-api-secret"
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
                placeholder="Developer App API Secret"
                style={{
                  width: '100%',
                  padding: '8px 36px 8px 12px',
                  borderRadius: 4,
                  border: `1px solid ${themeColors.border}`,
                  backgroundColor: themeColors.inputBg,
                  color: themeColors.text,
                  fontSize: 13,
                  boxSizing: 'border-box',
                }}
              />
              <button
                type="button"
                onClick={() => setShowApiSecret(!showApiSecret)}
                style={{
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  color: themeColors.subText,
                }}
              >
                {showApiSecret ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {/* Options: Auto-login & Paper Trading */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: themeColors.text }}>
              <input
                type="checkbox"
                data-testid="samco-auto-login"
                checked={autoLogin}
                onChange={(e) => setAutoLogin(e.target.checked)}
              />
              Auto-login at application launch
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: themeColors.text }}>
              <input
                type="checkbox"
                data-testid="samco-paper-trading"
                checked={paperTrading}
                onChange={(e) => setPaperTrading(e.target.checked)}
              />
              Simulated / Paper Trading Mode (Zero Risk)
            </label>
          </div>

          {/* Security Notice */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 12px',
              borderRadius: 4,
              backgroundColor: isDark ? '#181B22' : '#F1F3F9',
              fontSize: 11,
              color: themeColors.subText,
            }}
          >
            <ShieldCheck size={14} color={themeColors.success} />
            <span>Encrypted with Windows DPAPI. Sensitive keys are never saved in plaintext.</span>
          </div>

          {/* Action Buttons */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
            <button
              type="button"
              data-testid="samco-test-btn"
              onClick={handleTestConnection}
              disabled={isTesting || isLoading}
              style={{
                padding: '8px 16px',
                borderRadius: 4,
                border: `1px solid ${themeColors.border}`,
                backgroundColor: 'transparent',
                color: themeColors.text,
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {isTesting ? <Loader2 size={14} className="animate-spin" /> : <Key size={14} />}
              Test Connection
            </button>
            <button
              type="submit"
              data-testid="samco-save-btn"
              disabled={isSaving || isLoading}
              style={{
                padding: '8px 20px',
                borderRadius: 4,
                border: 'none',
                backgroundColor: themeColors.activeBlue,
                color: '#FFFFFF',
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {isSaving && <Loader2 size={14} className="animate-spin" />}
              Save Credentials
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
