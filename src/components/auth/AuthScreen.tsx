import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  HelpCircle,
  Lock,
  Mail,
  Shield,
  User,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import { TitleBar } from '../layout/TitleBar';

type AuthMode = 'login' | 'register';

const EMAIL_PATTERN = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/;

function evaluatePasswordStrength(password: string): {
  valid: boolean;
  score: number;
  label: string;
  checks: Array<{ ok: boolean; text: string }>;
} {
  const checks = [
    { ok: password.length >= 8, text: 'At least 8 characters' },
    { ok: /[A-Z]/.test(password), text: 'One uppercase letter' },
    { ok: /[a-z]/.test(password), text: 'One lowercase letter' },
    { ok: /[0-9]/.test(password), text: 'One number' },
    { ok: /[^A-Za-z0-9]/.test(password), text: 'One special symbol' },
  ];
  const score = checks.filter((c) => c.ok).length;
  const label =
    score <= 2 ? 'Weak' : score <= 4 ? 'Moderate' : 'Strong';
  return { valid: score === checks.length, score, label, checks };
}

export const AuthScreen: React.FC<{ initialMode?: AuthMode }> = ({
  initialMode = 'login',
}) => {
  const connectionState = useAppStore((s) => s.connectionState);
  const backendStatus = useAppStore((s) => s.backendStatus);
  const setBackendStatus = useAppStore((s) => s.setBackendStatus);
  const setAuthenticatedSession = useAppStore((s) => s.setAuthenticatedSession);

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const strength = useMemo(() => evaluatePasswordStrength(password), [password]);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setErrorMessage(null);
    setShowForgotHelp(false);
  };

  const waitForBackendReady = async (): Promise<string | null> => {
    if (useAppStore.getState().connectionState === 'CONNECTED') {
      return null;
    }
    const sys = window.insiderview?.system;
    if (!sys?.getStatus) {
      return (
        backendStatus?.errorMessage ||
        'Local security backend is still initializing. Please wait a moment.'
      );
    }
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      try {
        const status = await sys.getStatus();
        setBackendStatus(status);
        if (status.state === 'CONNECTED') {
          return null;
        }
        if (status.state === 'ERROR') {
          return (
            status.errorMessage ||
            'Local security backend failed to start. Please restart the app.'
          );
        }
      } catch {
        // Ignore transient poll errors while backend initializes
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const latest = useAppStore.getState();
    return (
      latest.backendStatus?.errorMessage ||
      'Local security backend is still initializing. Please wait a moment and try again.'
    );
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (connectionState !== 'CONNECTED') {
        const backendErr = await waitForBackendReady();
        if (backendErr) {
          setErrorMessage(backendErr);
          return;
        }
      }
      const resp = await backendClient.loginUser({
        email: cleanEmail,
        password,
        rememberMe,
      });
      if (!resp.authenticated || !resp.user) {
        setErrorMessage(resp.error || 'Invalid email address or password.');
        return;
      }
      setAuthenticatedSession(resp);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanName = fullName.trim().replace(/\s+/g, ' ');
    const cleanEmail = email.trim().toLowerCase();
    if (cleanName.length < 2) {
      setErrorMessage('Full name must be at least 2 characters.');
      return;
    }
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!strength.valid) {
      setErrorMessage(
        'Password must be 8+ characters and include uppercase, lowercase, numeric, and special characters.',
      );
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }
    if (!acceptTerms) {
      setErrorMessage('Please accept the Terms of Use to create your account.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (connectionState !== 'CONNECTED') {
        const backendErr = await waitForBackendReady();
        if (backendErr) {
          setErrorMessage(backendErr);
          return;
        }
      }
      const resp = await backendClient.registerUser({
        fullName: cleanName,
        email: cleanEmail,
        password,
        confirmPassword,
        acceptTerms,
        rememberMe,
      });
      if (!resp.authenticated || !resp.user) {
        setErrorMessage(resp.error || 'Could not create account.');
        return;
      }
      setAuthenticatedSession(resp);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="auth-shell" data-testid="auth-screen">
      <TitleBar showTabs={false} />
      <main className="auth-stage">
        <div className="auth-card" role="region" aria-label="Insiderview Account Authentication">
          <div className="auth-brand-header">
            <div className="auth-logo-mark">
              <Activity size={24} color="#FFFFFF" />
            </div>
            <div>
              <h1 className="auth-title">Insiderview Desktop</h1>
              <p className="auth-subtitle">
                Personal Trading Workspace · Local Argon2id Vault
              </p>
            </div>
          </div>

          <div className="auth-mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              data-testid="auth-tab-login"
              className={`auth-mode-tab ${mode === 'login' ? 'active' : ''}`}
              onClick={() => switchMode('login')}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              data-testid="auth-tab-register"
              className={`auth-mode-tab ${mode === 'register' ? 'active' : ''}`}
              onClick={() => switchMode('register')}
            >
              Create Account
            </button>
          </div>

          {(errorMessage ||
            (connectionState === 'ERROR' && backendStatus?.errorMessage)) && (
            <div className="auth-error-banner" role="alert" data-testid="auth-error-banner">
              <AlertCircle size={15} />
              <span>{errorMessage || backendStatus?.errorMessage}</span>
            </div>
          )}

          {mode === 'login' ? (
            <form className="auth-form" onSubmit={(e) => void handleLoginSubmit(e)} noValidate>
              <label className="auth-field">
                <span className="auth-label">Email Address</span>
                <div className="auth-input-wrap">
                  <Mail size={14} color="#868993" />
                  <input
                    type="email"
                    autoComplete="email"
                    placeholder="trader@domain.com"
                    data-testid="login-email-input"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
              </label>

              <label className="auth-field">
                <span className="auth-label">Password</span>
                <div className="auth-input-wrap">
                  <Lock size={14} color="#868993" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    data-testid="login-password-input"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="auth-eye-btn"
                    data-testid="login-password-toggle"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </label>

              <div className="auth-row-between">
                <label className="auth-checkbox-label">
                  <input
                    type="checkbox"
                    data-testid="login-remember-checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                  />
                  <span>Remember me on this device</span>
                </label>

                <button
                  type="button"
                  className="auth-link-btn"
                  data-testid="login-forgot-password-btn"
                  onClick={() => setShowForgotHelp((v) => !v)}
                >
                  Forgot password?
                </button>
              </div>

              {showForgotHelp && (
                <div className="auth-info-box" data-testid="forgot-password-notice">
                  <HelpCircle size={14} color="#5B8DEF" />
                  <div>
                    <strong>Local Offline Accounts:</strong> Insiderview Desktop currently uses
                    local Argon2id credentials stored inside your Windows user profile with no
                    online password-reset email server configured. If you forgot a local password,
                    please create a new local account to start a fresh personal workspace.
                  </div>
                </div>
              )}

              <button
                type="submit"
                className="auth-submit-btn"
                data-testid="login-submit-btn"
                disabled={isSubmitting}
              >
                {isSubmitting ? 'Signing In...' : 'Sign In to Workspace'}
              </button>

              <div className="auth-footer-switch">
                <span>New to Insiderview Desktop?</span>
                <button
                  type="button"
                  className="auth-link-btn"
                  data-testid="switch-to-register-btn"
                  onClick={() => switchMode('register')}
                >
                  Create Account
                </button>
              </div>
            </form>
          ) : (
            <form className="auth-form" onSubmit={(e) => void handleRegisterSubmit(e)} noValidate>
              <label className="auth-field">
                <span className="auth-label">Full Name</span>
                <div className="auth-input-wrap">
                  <User size={14} color="#868993" />
                  <input
                    type="text"
                    autoComplete="name"
                    placeholder="Alex Morgan"
                    data-testid="register-name-input"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </div>
              </label>

              <label className="auth-field">
                <span className="auth-label">Email Address</span>
                <div className="auth-input-wrap">
                  <Mail size={14} color="#868993" />
                  <input
                    type="email"
                    autoComplete="email"
                    placeholder="trader@domain.com"
                    data-testid="register-email-input"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
              </label>

              <label className="auth-field">
                <span className="auth-label">Password</span>
                <div className="auth-input-wrap">
                  <Lock size={14} color="#868993" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="Minimum 8 chars, upper, lower, digit, symbol"
                    data-testid="register-password-input"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="auth-eye-btn"
                    data-testid="register-password-toggle"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </label>

              {password.length > 0 && (
                <div className="auth-strength-box" data-testid="password-strength-meter">
                  <div className="auth-strength-bar">
                    <div
                      className={`auth-strength-fill score-${strength.score}`}
                      style={{ width: `${(strength.score / 5) * 100}%` }}
                    />
                  </div>
                  <div className="auth-strength-meta">
                    <span>Strength: {strength.label}</span>
                  </div>
                  <div className="auth-strength-checks">
                    {strength.checks.map((c) => (
                      <span key={c.text} className={c.ok ? 'ok' : 'missing'}>
                        {c.ok ? '✓' : '•'} {c.text}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <label className="auth-field">
                <span className="auth-label">Confirm Password</span>
                <div className="auth-input-wrap">
                  <Lock size={14} color="#868993" />
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="Re-enter password"
                    data-testid="register-confirm-input"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="auth-eye-btn"
                    data-testid="register-confirm-toggle"
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    onClick={() => setShowConfirmPassword((v) => !v)}
                  >
                    {showConfirmPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </label>

              <label className="auth-checkbox-label">
                <input
                  type="checkbox"
                  data-testid="register-terms-checkbox"
                  checked={acceptTerms}
                  onChange={(e) => setAcceptTerms(e.target.checked)}
                />
                <span>
                  I accept the Insiderview Desktop Local Workspace Terms &amp; Data Notice
                </span>
              </label>

              <label className="auth-checkbox-label">
                <input
                  type="checkbox"
                  data-testid="register-remember-checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                />
                <span>Keep me signed in on this device</span>
              </label>

              <button
                type="submit"
                className="auth-submit-btn"
                data-testid="register-submit-btn"
                disabled={isSubmitting}
              >
                {isSubmitting ? 'Creating Account...' : 'Create Personal Account'}
              </button>

              <div className="auth-footer-switch">
                <span>Already have an account?</span>
                <button
                  type="button"
                  className="auth-link-btn"
                  data-testid="switch-to-login-btn"
                  onClick={() => switchMode('login')}
                >
                  Sign In
                </button>
              </div>
            </form>
          )}

          <div className="auth-security-footer">
            <Shield size={13} color="#089981" />
            <span>
              Local SQLite Auth (Argon2id + DPAPI Remember Me) · Cloud Sync Ready (Not Connected)
            </span>
            {connectionState === 'CONNECTED' && <CheckCircle2 size={13} color="#089981" />}
          </div>
        </div>
      </main>
    </div>
  );
};
