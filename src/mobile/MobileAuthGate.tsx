import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from '../services/cloudSyncClient';
import { APP_VERSION } from '../utils/appVersion';
import { runMobileGoogleOAuthFlow } from './mobileNativeBridge';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const MOBILE_TERMS_SECTIONS: ReadonlyArray<{ title: string; body: string }> = [
  {
    title: '1. Beta Software Notice',
    body: `Insiderview Web & Mobile is currently in Beta (v${APP_VERSION}). Real-time market feeds, cloud synchronization, indicators, drawings, and alert engines are actively evolving. Please verify critical trade levels independently before executing live orders.`,
  },
  {
    title: '2. Market Data & No Financial Advice',
    body: 'All charts, OHLC candles, quotes, volume metrics, and indicators displayed inside Insiderview are provided strictly for analytical and educational purposes. Insiderview does not provide investment, legal, or tax advice.',
  },
  {
    title: '3. Account Security & Cloud Synchronization',
    body: 'Your drawings, indicators, alerts, and watchlists synchronize securely across Insiderview Desktop and Web/Mobile through Cloudflare Edge + D1 using encrypted HTTPS transport and PBKDF2 / JWT authentication. You are responsible for keeping your password and OTP codes confidential.',
  },
  {
    title: '4. Data Privacy & Zero Broker Credential Upload',
    body: 'Insiderview Cloud Sync stores only your chart workspace entities (drawings, indicators, alerts, watchlists, preferences). Local broker API keys, trading passwords, and Telegram tokens are never uploaded to Cloud Sync servers.',
  },
  {
    title: '5. Acceptable Use & Availability',
    body: 'You agree not to abuse, scrape, or overload upstream market data proxies or authentication endpoints. Service uptime depends on third-party exchange feeds and Cloudflare Edge availability.',
  },
];

export function isMobileJwtExpired(token: string | null): boolean {
  if (!token) return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = JSON.parse(atob(padded)) as { exp?: number };
    if (typeof json.exp === 'number' && Number.isFinite(json.exp)) {
      return json.exp * 1000 <= Date.now() + 5_000;
    }
    return false;
  } catch {
    return true;
  }
}

interface MobileAuthGateProps {
  onAuthenticated: () => void;
}

export const MobileAuthGate: React.FC<MobileAuthGateProps> = ({ onAuthenticated }) => {
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [loginMethod, setLoginMethod] = useState<'password' | 'otp' | 'reset'>('password');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [rememberMe, setRememberMe] = useState(true);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [hasAcceptedTermsInModal, setHasAcceptedTermsInModal] = useState(false);
  const [termsModalOpen, setTermsModalOpen] = useState(false);
  const [termsReachedBottom, setTermsReachedBottom] = useState(false);
  const [termsScrollPct, setTermsScrollPct] = useState(0);
  const [busy, setBusy] = useState(false);
  const [googlePending, setGooglePending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const googleAbortRef = useRef(false);
  const termsBodyRef = useRef<HTMLDivElement | null>(null);

  // Pre-fill ?email= when opened via Desktop QR code & pre-warm Worker TLS
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        const params = new URLSearchParams(window.location.search);
        const qrEmail = (params.get('email') || '').trim().toLowerCase();
        if (qrEmail && EMAIL_PATTERN.test(qrEmail)) {
          setEmail(qrEmail);
          params.delete('email');
          const rest = params.toString();
          window.history.replaceState(
            null,
            '',
            `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`,
          );
        }
      } catch {
        // Ignore
      }
      const url = sharedCloudSyncClient.getState().serverUrl;
      if (url.startsWith('https://')) {
        void fetch(`${url}/api/health`).catch(() => {});
      }
    }
    return () => {
      googleAbortRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setCooldownSec((c) => (c <= 1 ? 0 : c - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownSec]);

  const handleTermsScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (maxScroll <= 4) {
      setTermsScrollPct(100);
      setTermsReachedBottom(true);
      return;
    }
    const pct = Math.min(100, Math.max(0, Math.round((el.scrollTop / maxScroll) * 100)));
    setTermsScrollPct(pct);
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 16) {
      setTermsReachedBottom(true);
      setTermsScrollPct(100);
    }
  };

  const handleGoogleSignIn = async () => {
    if (googlePending) {
      googleAbortRef.current = true;
      setGooglePending(false);
      setInfoMsg(null);
      return;
    }
    setErrorMsg(null);
    setInfoMsg(null);
    googleAbortRef.current = false;
    setGooglePending(true);
    sharedCloudSyncClient.setRememberSession(rememberMe);
    try {
      await runMobileGoogleOAuthFlow({
        cloudClient: sharedCloudSyncClient,
        abortRef: googleAbortRef,
        onInfo: (m) => setInfoMsg(m),
        onError: (m) => setErrorMsg(m),
        onAuthenticated,
      });
    } finally {
      setGooglePending(false);
    }
  };

  const handleRequestOtp = async (purpose: 'login' | 'reset') => {
    setErrorMsg(null);
    setInfoMsg(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }
    setBusy(true);
    try {
      const res = await sharedCloudSyncClient.requestEmailOtp(cleanEmail, purpose);
      setOtpSent(true);
      setCooldownSec(res.cooldownSec || 30);
      setInfoMsg(
        res.devPreviewCode
          ? `6-digit code sent (Dev: ${res.devPreviewCode})`
          : `6-digit ${purpose === 'reset' ? 'reset' : 'sign-in'} code sent to ${res.email}. Check your inbox.`,
      );
    } catch (err) {
      const typed = err as Error & { retryAfterSec?: number };
      if (typed.retryAfterSec) setCooldownSec(typed.retryAfterSec);
      setErrorMsg(err instanceof Error ? err.message : 'Could not send verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }
    sharedCloudSyncClient.setRememberSession(rememberMe);

    if (tab === 'register') {
      if (fullName.trim().length < 2) {
        setErrorMsg('Please enter your full name.');
        return;
      }
      if (password.length < 8) {
        setErrorMsg('Password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match.');
        return;
      }
      if (!acceptTerms || !hasAcceptedTermsInModal) {
        setErrorMsg('Please read and accept the Terms & Conditions first.');
        setTermsReachedBottom(false);
        setTermsScrollPct(0);
        setTermsModalOpen(true);
        return;
      }
      setBusy(true);
      try {
        await sharedCloudSyncClient.register(cleanEmail, password, fullName.trim());
        onAuthenticated();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Registration failed.');
      } finally {
        setBusy(false);
      }
      return;
    }

    // Login tab
    if (loginMethod === 'otp') {
      const digits = otpCode.replace(/\D/g, '');
      if (!otpSent || digits.length !== 6) {
        await handleRequestOtp('login');
        return;
      }
      setBusy(true);
      try {
        await sharedCloudSyncClient.verifyEmailOtp(cleanEmail, digits);
        onAuthenticated();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Invalid verification code.');
      } finally {
        setBusy(false);
      }
      return;
    }

    if (loginMethod === 'reset') {
      const digits = otpCode.replace(/\D/g, '');
      if (!otpSent || digits.length !== 6) {
        await handleRequestOtp('reset');
        return;
      }
      if (password.length < 8) {
        setErrorMsg('New password must be at least 8 characters.');
        return;
      }
      setBusy(true);
      try {
        await sharedCloudSyncClient.resetPasswordWithOtp(cleanEmail, digits, password);
        onAuthenticated();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Password reset failed.');
      } finally {
        setBusy(false);
      }
      return;
    }

    // Email + Password sign-in
    if (password.length < 6) {
      setErrorMsg('Please enter your password.');
      return;
    }
    setBusy(true);
    try {
      await sharedCloudSyncClient.login(cleanEmail, password);
      onAuthenticated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid email or password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="mobile-auth-screen"
      style={{
        minHeight: '100dvh',
        width: '100%',
        background:
          'radial-gradient(circle at 20% 0%, rgba(41, 98, 255, 0.22) 0%, #070B14 48%, #050810 100%)',
        color: '#E5E7EB',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'calc(20px + env(safe-area-inset-top, 0px)) 16px calc(20px + env(safe-area-inset-bottom, 0px))',
        boxSizing: 'border-box',
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        overflowY: 'auto',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 420,
          background: 'linear-gradient(180deg, rgba(18, 26, 44, 0.96) 0%, rgba(11, 17, 30, 0.98) 100%)',
          border: '1px solid rgba(71, 85, 105, 0.65)',
          borderRadius: 18,
          padding: '24px 20px',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.68), inset 0 1px 0 rgba(255, 255, 255, 0.06)',
          display: 'flex',
          flexDirection: 'column',
          gap: 15,
        }}
      >
        {/* Brand Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                background: 'linear-gradient(135deg, #2962FF 0%, #38BDF8 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#FFFFFF',
                boxShadow: '0 6px 18px rgba(41, 98, 255, 0.35)',
              }}
            >
              <Activity size={20} strokeWidth={2.5} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span style={{ fontSize: 17, fontWeight: 800, color: '#FFFFFF', letterSpacing: '-0.02em' }}>
                  Insiderview
                </span>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    backgroundColor: 'rgba(245, 158, 11, 0.16)',
                    border: '1px solid rgba(245, 158, 11, 0.45)',
                    color: '#FBBF24',
                    letterSpacing: '0.05em',
                  }}
                >
                  BETA VERSION
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: '#94A3B8', marginTop: 1 }}>
                Institutional Charting · Synced Everywhere
              </div>
            </div>
          </div>
        </div>

        {/* Sign In / Create Account Switcher */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 4,
            padding: 3,
            borderRadius: 10,
            backgroundColor: '#0A0F1C',
            border: '1px solid #1E293B',
          }}
        >
          <button
            type="button"
            data-testid="mobile-auth-tab-login"
            onClick={() => {
              setTab('login');
              setErrorMsg(null);
              setInfoMsg(null);
            }}
            style={{
              minHeight: 40,
              padding: '9px 0',
              borderRadius: 8,
              border: 'none',
              backgroundColor: tab === 'login' ? '#2962FF' : 'transparent',
              color: tab === 'login' ? '#FFFFFF' : '#94A3B8',
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            data-testid="mobile-auth-tab-register"
            onClick={() => {
              setTab('register');
              setErrorMsg(null);
              setInfoMsg(null);
            }}
            style={{
              minHeight: 40,
              padding: '9px 0',
              borderRadius: 8,
              border: 'none',
              backgroundColor: tab === 'register' ? '#2962FF' : 'transparent',
              color: tab === 'register' ? '#FFFFFF' : '#94A3B8',
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Create Account
          </button>
        </div>

        {/* Direct Google OAuth */}
        <button
          type="button"
          data-testid="mobile-auth-google-btn"
          onClick={() => void handleGoogleSignIn()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            width: '100%',
            minHeight: 46,
            padding: '12px 14px',
            borderRadius: 11,
            border: '1px solid #334155',
            backgroundColor: '#131B2E',
            color: '#F8FAFC',
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.3 14.7 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z" />
          </svg>
          <span>
            {googlePending
              ? 'Cancel Google Sign-In...'
              : tab === 'register'
                ? 'Sign up with Google'
                : 'Continue with Google'}
          </span>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11, color: '#64748B' }}>
          <div style={{ flex: 1, height: 1, backgroundColor: '#1E293B' }} />
          <span>or continue with email</span>
          <div style={{ flex: 1, height: 1, backgroundColor: '#1E293B' }} />
        </div>

        {/* Sign In Sub-method Selector (Password vs 6-Digit Email OTP) */}
        {tab === 'login' && (
          <div style={{ display: 'flex', gap: 6 }}>
            {(
              [
                { id: 'password', label: 'Password' },
                { id: 'otp', label: '6-Digit Email Code' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setLoginMethod(opt.id);
                  setOtpSent(false);
                  setErrorMsg(null);
                  setInfoMsg(null);
                }}
                style={{
                  flex: 1,
                  padding: '6px 8px',
                  borderRadius: 7,
                  border: `1px solid ${loginMethod === opt.id ? '#3B82F6' : '#1E293B'}`,
                  backgroundColor: loginMethod === opt.id ? 'rgba(59, 130, 246, 0.16)' : '#0B101D',
                  color: loginMethod === opt.id ? '#93C5FD' : '#94A3B8',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}

        {/* Error / Info Feedback */}
        {errorMsg && (
          <div
            data-testid="mobile-auth-error"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: '9px 11px',
              borderRadius: 8,
              backgroundColor: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.4)',
              color: '#FCA5A5',
              fontSize: 12,
              lineHeight: 1.45,
            }}
          >
            <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{errorMsg}</span>
          </div>
        )}
        {infoMsg && (
          <div
            data-testid="mobile-auth-info"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: '9px 11px',
              borderRadius: 8,
              backgroundColor: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.38)',
              color: '#6EE7B7',
              fontSize: 12,
              lineHeight: 1.45,
            }}
          >
            <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{infoMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          {tab === 'register' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: '#CBD5E1' }}>Full Name</span>
              <div style={{ position: 'relative' }}>
                <User
                  size={14}
                  color="#64748B"
                  style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
                />
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your Name"
                  style={{
                    width: '100%',
                    minHeight: 44,
                    boxSizing: 'border-box',
                    backgroundColor: '#0A0F1C',
                    border: '1px solid #334155',
                    borderRadius: 10,
                    padding: '11px 12px 11px 36px',
                    color: '#F8FAFC',
                    fontSize: 14,
                  }}
                />
              </div>
            </label>
          )}

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: '#CBD5E1' }}>Email Address</span>
            <div style={{ position: 'relative' }}>
              <Mail
                size={14}
                color="#64748B"
                style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
              />
              <input
                type="email"
                required
                data-testid="mobile-auth-email-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="trader@domain.com"
                autoComplete="email"
                style={{
                  width: '100%',
                  minHeight: 44,
                  boxSizing: 'border-box',
                  backgroundColor: '#0A0F1C',
                  border: '1px solid #334155',
                  borderRadius: 10,
                  padding: '11px 12px 11px 36px',
                  color: '#F8FAFC',
                  fontSize: 14,
                }}
              />
            </div>
          </label>

          {/* OTP Input when Login via OTP or Password Reset */}
          {tab === 'login' && (loginMethod === 'otp' || loginMethod === 'reset') && otpSent && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: '#CBD5E1' }}>
                6-Digit Verification Code
              </span>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                data-testid="mobile-auth-otp-input"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                style={{
                  width: '100%',
                  minHeight: 46,
                  boxSizing: 'border-box',
                  backgroundColor: '#0A0F1C',
                  border: '1px solid #38BDF8',
                  borderRadius: 10,
                  padding: '11px 12px',
                  color: '#38BDF8',
                  fontSize: 18,
                  fontWeight: 800,
                  letterSpacing: 8,
                  textAlign: 'center',
                }}
              />
            </label>
          )}

          {/* Password Field (Password Login, Create Account, or Reset Password after OTP sent) */}
          {(tab === 'register' ||
            loginMethod === 'password' ||
            (loginMethod === 'reset' && otpSent)) && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: '#CBD5E1' }}>
                  {loginMethod === 'reset' && tab === 'login' ? 'New Password' : 'Password'}
                </span>
                {tab === 'login' && loginMethod === 'password' && (
                  <button
                    type="button"
                    onClick={() => {
                      setLoginMethod('reset');
                      setOtpSent(false);
                      setOtpCode('');
                      setPassword('');
                      setErrorMsg(null);
                      setInfoMsg('Enter your email to receive a 6-digit password reset code.');
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#60A5FA',
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div style={{ position: 'relative' }}>
                <Lock
                  size={14}
                  color="#64748B"
                  style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
                />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  data-testid="mobile-auth-password-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 8 characters"
                  autoComplete={tab === 'register' ? 'new-password' : 'current-password'}
                  style={{
                    width: '100%',
                    minHeight: 44,
                    boxSizing: 'border-box',
                    backgroundColor: '#0A0F1C',
                    border: '1px solid #334155',
                    borderRadius: 10,
                    padding: '11px 42px 11px 36px',
                    color: '#F8FAFC',
                    fontSize: 14,
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  style={{
                    position: 'absolute',
                    right: 6,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    width: 34,
                    height: 34,
                    display: 'grid',
                    placeItems: 'center',
                    background: 'none',
                    border: 'none',
                    color: '#94A3B8',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </label>
          )}

          {tab === 'register' && (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: '#CBD5E1' }}>Confirm Password</span>
                <div style={{ position: 'relative' }}>
                  <KeyRound
                    size={14}
                    color="#64748B"
                    style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
                  />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    autoComplete="new-password"
                    style={{
                      width: '100%',
                      minHeight: 44,
                      boxSizing: 'border-box',
                      backgroundColor: '#0A0F1C',
                      border: '1px solid #334155',
                      borderRadius: 10,
                      padding: '11px 12px 11px 36px',
                      color: '#F8FAFC',
                      fontSize: 14,
                    }}
                  />
                </div>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12,
                  color: '#CBD5E1',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={acceptTerms}
                  onChange={(e) => {
                    if (e.target.checked && !hasAcceptedTermsInModal) {
                      setTermsReachedBottom(false);
                      setTermsScrollPct(0);
                      setTermsModalOpen(true);
                    } else {
                      setAcceptTerms(e.target.checked);
                    }
                  }}
                />
                <span>
                  I accept the{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setTermsReachedBottom(false);
                      setTermsScrollPct(0);
                      setTermsModalOpen(true);
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#60A5FA',
                      textDecoration: 'underline',
                      cursor: 'pointer',
                      padding: 0,
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    Terms &amp; Conditions
                  </button>
                </span>
              </label>
            </>
          )}

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 12,
              color: '#94A3B8',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
            />
            <span>Keep me signed in on this device</span>
          </label>

          <button
            type="submit"
            disabled={busy || (cooldownSec > 0 && !otpSent && loginMethod !== 'password' && tab === 'login')}
            data-testid="mobile-auth-submit-btn"
            style={{
              width: '100%',
              minHeight: 46,
              padding: '13px 16px',
              borderRadius: 11,
              border: 'none',
              background: 'linear-gradient(135deg, #2962FF 0%, #4F46E5 100%)',
              color: '#FFFFFF',
              fontSize: 14.5,
              fontWeight: 700,
              cursor: busy ? 'wait' : 'pointer',
              boxShadow: '0 8px 24px rgba(41, 98, 255, 0.38)',
              opacity: busy ? 0.7 : 1,
            }}
          >
            {busy
              ? 'Please wait...'
              : tab === 'register'
                ? 'Create Account & Sync →'
                : loginMethod === 'reset'
                  ? otpSent && otpCode.length === 6
                    ? 'Reset Password & Sign In →'
                    : cooldownSec > 0
                      ? `Resend Code in ${cooldownSec}s`
                      : 'Send 6-Digit Reset Code'
                  : loginMethod === 'otp'
                    ? otpSent && otpCode.length === 6
                      ? 'Verify Code & Sign In →'
                      : cooldownSec > 0
                        ? `Resend Code in ${cooldownSec}s`
                        : 'Send 6-Digit Code'
                    : 'Sign In to Workspace →'}
          </button>

          {tab === 'login' && loginMethod === 'reset' && (
            <button
              type="button"
              onClick={() => {
                setLoginMethod('password');
                setOtpSent(false);
                setErrorMsg(null);
                setInfoMsg(null);
              }}
              style={{
                background: 'none',
                border: 'none',
                color: '#94A3B8',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              ← Back to Sign In
            </button>
          )}
        </form>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 6,
            paddingTop: 8,
            borderTop: '1px solid #1E293B',
            fontSize: 11,
            color: '#64748B',
            textAlign: 'center',
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={13} color="#10B981" />
            <span>Cloudflare Edge Sync · Desktop &amp; Mobile Unified</span>
          </div>
          <div style={{ fontSize: 10, color: '#64748B', lineHeight: 1.4 }}>
            Simulated Paper Trading for analysis only · Not SEBI investment advice.
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 12, fontSize: 10.5 }}>
            <a
              href={`${DEFAULT_CLOUD_SYNC_URL.replace(/\/+$/, '')}/privacy`}
              target="_blank"
              rel="noreferrer"
              data-testid="mobile-auth-privacy-link"
              style={{ color: '#60A5FA', textDecoration: 'none', fontWeight: 600 }}
            >
              Privacy Policy
            </a>
            <span>·</span>
            <a
              href={`${DEFAULT_CLOUD_SYNC_URL.replace(/\/+$/, '')}/terms`}
              target="_blank"
              rel="noreferrer"
              data-testid="mobile-auth-terms-link"
              style={{ color: '#60A5FA', textDecoration: 'none', fontWeight: 600 }}
            >
              Terms &amp; Disclaimer
            </a>
          </div>
        </div>
      </div>

      {/* Scroll-to-Bottom Terms & Conditions Modal */}
      {termsModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100,
            backgroundColor: 'rgba(2, 6, 15, 0.8)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 420,
              maxHeight: '82dvh',
              backgroundColor: '#0F1523',
              border: '1px solid #334155',
              borderRadius: 14,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 16px',
                borderBottom: '1px solid #1E293B',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 700, color: '#FFF' }}>
                <FileText size={15} color="#38BDF8" />
                <span>Terms &amp; Conditions ({termsScrollPct}%)</span>
              </div>
              <button
                type="button"
                onClick={() => setTermsModalOpen(false)}
                style={{ background: 'none', border: 'none', color: '#94A3B8', cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <div
              ref={termsBodyRef}
              onScroll={handleTermsScroll}
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: '14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                fontSize: 12.5,
                lineHeight: 1.6,
                color: '#CBD5E1',
              }}
            >
              {MOBILE_TERMS_SECTIONS.map((s) => (
                <div key={s.title}>
                  <div style={{ fontWeight: 700, color: '#F8FAFC', marginBottom: 4 }}>{s.title}</div>
                  <div>{s.body}</div>
                </div>
              ))}
            </div>
            <div style={{ padding: '12px 16px', borderTop: '1px solid #1E293B' }}>
              <button
                type="button"
                disabled={!termsReachedBottom}
                onClick={() => {
                  setHasAcceptedTermsInModal(true);
                  setAcceptTerms(true);
                  setTermsModalOpen(false);
                }}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: 9,
                  border: 'none',
                  backgroundColor: termsReachedBottom ? '#2962FF' : '#334155',
                  color: termsReachedBottom ? '#FFFFFF' : '#94A3B8',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: termsReachedBottom ? 'pointer' : 'not-allowed',
                }}
              >
                {termsReachedBottom ? 'I Have Read & Accept Terms' : 'Scroll to bottom to accept...'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
