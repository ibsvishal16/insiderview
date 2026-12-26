import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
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

const MOBILE_COSMIC_STARS = Array.from({ length: 24 }, (_, i) => ({
  id: i,
  left: Number((((i * 37.618 + 6.5) % 92) + 4).toFixed(2)),
  top: Number((((i * 11.414 + 2.5) % 21) + 2).toFixed(2)),
  size: i % 5 === 0 ? 1.8 : 1.2,
  delay: Number(((i * 1.13) % 5).toFixed(2)),
  duration: Number((3.6 + ((i * 0.87) % 3.6)).toFixed(2)),
}));

const MOBILE_AUTH_STYLES = `
  @keyframes ivMobStarTwinkle {
    0%, 100% { opacity: 0.14; }
    50% { opacity: 0.62; }
  }
  @keyframes ivMobNeonTrace {
    0% { stroke-dashoffset: 100; opacity: 0.95; }
    38% { stroke-dashoffset: 0; opacity: 1; }
    52% { stroke-dashoffset: 0; opacity: 0.25; }
    88% { stroke-dashoffset: 0; opacity: 0.25; }
    100% { stroke-dashoffset: 100; opacity: 0.95; }
  }
  @keyframes ivMobSolidPulse {
    0%, 34% { opacity: 0; transform: scale(0.94); }
    48%, 84% { opacity: 1; transform: scale(1); }
    96%, 100% { opacity: 0; transform: scale(0.95); }
  }
  @keyframes ivMobHaloBreath {
    0%, 100% { opacity: 0.55; transform: scale(0.94); }
    55% { opacity: 0.95; transform: scale(1.1); }
  }
  .iv-mob-star {
    position: absolute;
    border-radius: 50%;
    background: #e2e8f0;
    animation: ivMobStarTwinkle 4s ease-in-out infinite;
    pointer-events: none;
  }
  .iv-mob-logo-halo {
    animation: ivMobHaloBreath 7.5s ease-in-out infinite;
  }
  .iv-mob-trace-path {
    stroke-dasharray: 100;
    stroke-dashoffset: 100;
    animation: ivMobNeonTrace 7.5s cubic-bezier(0.25, 0.9, 0.3, 1) infinite;
  }
  .iv-mob-solid-emblem {
    transform-origin: 60px 60px;
    animation: ivMobSolidPulse 7.5s ease-in-out infinite;
  }
  .iv-mob-input {
    width: 100%;
    min-height: 44px;
    box-sizing: border-box;
    background-color: #101218;
    border: 1px solid rgba(255, 255, 255, 0.13);
    border-radius: 9px;
    color: #ffffff;
    font-size: 14px;
    outline: none;
    transition: border-color 150ms ease, box-shadow 150ms ease, background-color 150ms ease;
  }
  .iv-mob-input::placeholder {
    color: #5e6573;
  }
  .iv-mob-input:focus {
    background-color: #13161e;
    border-color: rgba(255, 255, 255, 0.48);
    box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.08);
  }
  @media (prefers-reduced-motion: reduce) {
    .iv-mob-star,
    .iv-mob-logo-halo,
    .iv-mob-trace-path,
    .iv-mob-solid-emblem {
      animation: none !important;
    }
    .iv-mob-solid-emblem {
      opacity: 1 !important;
    }
  }
`;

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
    title: '4. Data Privacy & Encrypted BYO Broker Vault',
    body: 'Insiderview Cloud Sync stores your chart workspace entities (drawings, indicators, alerts, watchlists, preferences). If you explicitly connect an optional BYO broker API (Indian brokers, CoinDCX, or Delta Exchange), your keys are encrypted at rest with per-user AES-256-GCM in our isolated Cloud Vault and can be permanently wiped at any time via Disconnect or Delete Account.',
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
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    const decoded =
      typeof TextDecoder !== 'undefined'
        ? new TextDecoder('utf-8').decode(bytes)
        : bin;
    const json = JSON.parse(decoded) as { exp?: number };
    // Fail closed if exp claim is absent or non-numeric
    if (typeof json.exp !== 'number' || !Number.isFinite(json.exp)) {
      return true;
    }
    return json.exp * 1000 <= Date.now() + 5_000;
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
        position: 'relative',
        minHeight: '100dvh',
        width: '100%',
        background:
          'radial-gradient(ellipse 90% 42% at 50% 6%, rgba(56, 114, 255, 0.2) 0%, rgba(124, 58, 237, 0.06) 36%, #05060A 68%, #040508 100%)',
        color: '#F4F5F8',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding:
          'calc(22px + env(safe-area-inset-top, 0px)) 16px calc(22px + env(safe-area-inset-bottom, 0px))',
        boxSizing: 'border-box',
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
        overflowX: 'hidden',
        overflowY: 'auto',
      }}
    >
      <style>{MOBILE_AUTH_STYLES}</style>

      {/* Subtle Deep-Space Starfield */}
      <div
        aria-hidden="true"
        style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', zIndex: 0 }}
      >
        {MOBILE_COSMIC_STARS.map((s) => (
          <span
            key={s.id}
            className="iv-mob-star"
            style={{
              left: `${s.left}%`,
              top: `${s.top}%`,
              width: s.size,
              height: s.size,
              animationDelay: `${s.delay}s`,
              animationDuration: `${s.duration}s`,
            }}
          />
        ))}
      </div>

      {/* Centered Hero Brand Lockup with Animated Neon-to-White Pulse Emblem */}
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          marginBottom: 18,
          gap: 10,
        }}
      >
        <div
          style={{
            position: 'relative',
            width: 66,
            height: 66,
            display: 'grid',
            placeItems: 'center',
          }}
        >
          <div
            className="iv-mob-logo-halo"
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: -14,
              borderRadius: '50%',
              background:
                'radial-gradient(circle, rgba(56, 189, 248, 0.28) 0%, rgba(139, 92, 246, 0.14) 48%, transparent 72%)',
              filter: 'blur(12px)',
              pointerEvents: 'none',
            }}
          />
          <svg width="58" height="58" viewBox="0 0 120 120" fill="none" aria-hidden="true">
            <defs>
              <linearGradient id="ivMobNeonGrad" x1="12%" y1="10%" x2="88%" y2="90%">
                <stop offset="0%" stopColor="#38BDF8" />
                <stop offset="50%" stopColor="#6366F1" />
                <stop offset="100%" stopColor="#C084FC" />
              </linearGradient>
            </defs>
            <rect
              className="iv-mob-trace-path"
              x="12"
              y="12"
              width="96"
              height="96"
              rx="24"
              stroke="url(#ivMobNeonGrad)"
              strokeWidth="2.6"
              pathLength={100}
            />
            <path
              className="iv-mob-trace-path"
              d="M24 63h15l10-28 17 48 11-30 8 10h12"
              stroke="url(#ivMobNeonGrad)"
              strokeWidth="4.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={100}
            />
            <g className="iv-mob-solid-emblem">
              <rect x="12" y="12" width="96" height="96" rx="24" fill="#FFFFFF" />
              <path
                d="M24 63h15l10-28 17 48 11-30 8 10h12"
                stroke="#05060A"
                strokeWidth="8.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          </svg>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              fontSize: 18,
              fontWeight: 700,
              color: '#FFFFFF',
              letterSpacing: '-0.03em',
            }}
          >
            Insiderview
          </span>
          <span
            style={{
              fontSize: 9,
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: 999,
              backgroundColor: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              color: '#A1A8B8',
              letterSpacing: '0.08em',
            }}
          >
            BETA
          </span>
        </div>

        <div>
          <h1
            style={{
              margin: 0,
              fontSize: 22,
              fontWeight: 700,
              color: '#FFFFFF',
              letterSpacing: '-0.03em',
            }}
          >
            {tab === 'login' ? 'Sign in to your account' : 'Create your account'}
          </h1>
          <div style={{ fontSize: 12.5, color: '#8A909F', marginTop: 4 }}>
            {tab === 'login'
              ? 'Continue with Google or use your email address'
              : 'Set up your encrypted Insiderview workspace'}
          </div>
        </div>
      </div>

      {/* Luxury Obsidian Auth Card */}
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          width: '100%',
          maxWidth: 400,
          background: '#0C0D11',
          border: '1px solid rgba(255, 255, 255, 0.09)',
          borderRadius: 16,
          padding: '20px 18px 18px',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.78), inset 0 1px 0 rgba(255, 255, 255, 0.04)',
          display: 'flex',
          flexDirection: 'column',
          gap: 13,
        }}
      >
        {/* Sign In / Create Account Switcher */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 4,
            padding: 3,
            borderRadius: 9,
            backgroundColor: '#13151B',
            border: '1px solid rgba(255, 255, 255, 0.08)',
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
              minHeight: 38,
              padding: '8px 0',
              borderRadius: 7,
              border: 'none',
              backgroundColor: tab === 'login' ? 'rgba(255, 255, 255, 0.11)' : 'transparent',
              color: tab === 'login' ? '#FFFFFF' : '#8A909F',
              fontSize: 12.5,
              fontWeight: 600,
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
              minHeight: 38,
              padding: '8px 0',
              borderRadius: 7,
              border: 'none',
              backgroundColor: tab === 'register' ? 'rgba(255, 255, 255, 0.11)' : 'transparent',
              color: tab === 'register' ? '#FFFFFF' : '#8A909F',
              fontSize: 12.5,
              fontWeight: 600,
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
            minHeight: 45,
            padding: '11px 14px',
            borderRadius: 9,
            border: '1px solid rgba(255, 255, 255, 0.13)',
            backgroundColor: '#14161C',
            color: '#F4F5F8',
            fontSize: 13.5,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="#4285F4"
              d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.87-3a7.17 7.17 0 0 1-10.67-3.77H1.39v3.09A12 12 0 0 0 12 24z"
            />
            <path
              fill="#FBBC05"
              d="M5.39 14.33A7.22 7.22 0 0 1 5.01 12c0-.81.14-1.6.38-2.33V6.58H1.39a12 12 0 0 0 0 10.84l4-3.09z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.39 6.58l4 3.09A7.17 7.17 0 0 1 12 4.75z"
            />
          </svg>
          <span>
            {googlePending
              ? 'Cancel Google Sign-In...'
              : tab === 'register'
                ? 'Sign up with Google'
                : 'Continue with Google'}
          </span>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, color: '#5B6270' }}>
          <div style={{ flex: 1, height: 1, backgroundColor: 'rgba(255, 255, 255, 0.08)' }} />
          <span>or</span>
          <div style={{ flex: 1, height: 1, backgroundColor: 'rgba(255, 255, 255, 0.08)' }} />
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
                  minHeight: 34,
                  padding: '6px 8px',
                  borderRadius: 8,
                  border: `1px solid ${
                    loginMethod === opt.id ? 'rgba(255, 255, 255, 0.26)' : 'rgba(255, 255, 255, 0.08)'
                  }`,
                  backgroundColor:
                    loginMethod === opt.id ? 'rgba(255, 255, 255, 0.09)' : '#12141A',
                  color: loginMethod === opt.id ? '#FFFFFF' : '#8A909F',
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
              backgroundColor: 'rgba(56, 189, 248, 0.1)',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              color: '#DBEAFE',
              fontSize: 12,
              lineHeight: 1.45,
            }}
          >
            <CheckCircle2 size={15} color="#38BDF8" style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{infoMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          {tab === 'register' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: '#C7CDD9' }}>Full Name</span>
              <div style={{ position: 'relative' }}>
                <User
                  size={14}
                  color="#6B7280"
                  style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
                />
                <input
                  type="text"
                  required
                  className="iv-mob-input"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your Name"
                  style={{ padding: '11px 12px 11px 36px' }}
                />
              </div>
            </label>
          )}

          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: '#C7CDD9' }}>Email Address</span>
            <div style={{ position: 'relative' }}>
              <Mail
                size={14}
                color="#6B7280"
                style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
              />
              <input
                type="email"
                required
                className="iv-mob-input"
                data-testid="mobile-auth-email-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="trader@domain.com"
                autoComplete="email"
                style={{ padding: '11px 12px 11px 36px' }}
              />
            </div>
          </label>

          {/* OTP Input when Login via OTP or Password Reset */}
          {tab === 'login' && (loginMethod === 'otp' || loginMethod === 'reset') && otpSent && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: '#C7CDD9' }}>
                6-Digit Verification Code
              </span>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                className="iv-mob-input"
                data-testid="mobile-auth-otp-input"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                style={{
                  minHeight: 46,
                  padding: '11px 12px',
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
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: '#C7CDD9' }}>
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
                      color: '#A5ADBD',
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
                  color="#6B7280"
                  style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
                />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  className="iv-mob-input"
                  data-testid="mobile-auth-password-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  autoComplete={tab === 'register' ? 'new-password' : 'current-password'}
                  style={{ padding: '11px 42px 11px 36px' }}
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
                    color: '#6B7280',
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
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: '#C7CDD9' }}>Confirm Password</span>
                <div style={{ position: 'relative' }}>
                  <KeyRound
                    size={14}
                    color="#6B7280"
                    style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
                  />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    className="iv-mob-input"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    autoComplete="new-password"
                    style={{ padding: '11px 12px 11px 36px' }}
                  />
                </div>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12,
                  color: '#A5ADBD',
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
                      color: '#E5E7EB',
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
              color: '#8A909F',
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

          {/* Signature High-Contrast Pure-White Primary Button matching Desktop */}
          <button
            type="submit"
            disabled={busy || (cooldownSec > 0 && !otpSent && loginMethod !== 'password' && tab === 'login')}
            data-testid="mobile-auth-submit-btn"
            style={{
              width: '100%',
              minHeight: 45,
              padding: '12px 16px',
              borderRadius: 9,
              border: 'none',
              background: '#F2F4F8',
              color: '#090B10',
              fontSize: 13.5,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              cursor: busy ? 'wait' : 'pointer',
              boxShadow: '0 6px 20px rgba(0, 0, 0, 0.48)',
              opacity: busy ? 0.65 : 1,
            }}
          >
            <span>
              {busy
                ? 'Please wait...'
                : tab === 'register'
                  ? 'Create Account & Sync'
                  : loginMethod === 'reset'
                    ? otpSent && otpCode.length === 6
                      ? 'Reset Password & Sign In'
                      : cooldownSec > 0
                        ? `Resend Code in ${cooldownSec}s`
                        : 'Send 6-Digit Reset Code'
                    : loginMethod === 'otp'
                      ? otpSent && otpCode.length === 6
                        ? 'Verify Code & Sign In'
                        : cooldownSec > 0
                          ? `Resend Code in ${cooldownSec}s`
                          : 'Send 6-Digit Code'
                      : 'Continue with email'}
            </span>
            {!busy && <ArrowRight size={15} />}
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
                color: '#8A909F',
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
            paddingTop: 10,
            borderTop: '1px solid rgba(255, 255, 255, 0.07)',
            fontSize: 10.5,
            color: '#5B6270',
            textAlign: 'center',
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={12} color="#10B981" />
            <span>Cloudflare Edge Sync · Desktop &amp; Mobile Unified</span>
          </div>
          <div style={{ fontSize: 10, color: '#5B6270', lineHeight: 1.4 }}>
            Simulated Paper Trading for analysis only · Not SEBI investment advice.
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 10.5 }}>
            <a
              href={`${DEFAULT_CLOUD_SYNC_URL.replace(/\/+$/, '')}/privacy`}
              target="_blank"
              rel="noreferrer"
              data-testid="mobile-auth-privacy-link"
              style={{ color: '#9CA3AF', textDecoration: 'underline', textUnderlineOffset: 2, fontWeight: 500 }}
            >
              Privacy Policy
            </a>
            <span>·</span>
            <a
              href={`${DEFAULT_CLOUD_SYNC_URL.replace(/\/+$/, '')}/terms`}
              target="_blank"
              rel="noreferrer"
              data-testid="mobile-auth-terms-link"
              style={{ color: '#9CA3AF', textDecoration: 'underline', textUnderlineOffset: 2, fontWeight: 500 }}
            >
              Terms &amp; Disclaimer
            </a>
          </div>
        </div>
      </div>

      {/* Scroll-to-Bottom Terms & Conditions Modal (Matching Deep Dark Obsidian) */}
      {termsModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100,
            backgroundColor: 'rgba(2, 4, 10, 0.82)',
            backdropFilter: 'blur(6px)',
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
              backgroundColor: '#101218',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              borderRadius: 14,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.78)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 16px',
                backgroundColor: '#0B0D12',
                borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 700, color: '#FFFFFF' }}>
                <FileText size={15} color="#CBD5E1" />
                <span>Terms &amp; Conditions ({termsScrollPct}%)</span>
              </div>
              <button
                type="button"
                onClick={() => setTermsModalOpen(false)}
                style={{ background: 'none', border: 'none', color: '#8A909F', cursor: 'pointer' }}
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
                  <div style={{ fontWeight: 700, color: '#FFFFFF', marginBottom: 4 }}>{s.title}</div>
                  <div>{s.body}</div>
                </div>
              ))}
            </div>
            <div
              style={{
                padding: '12px 16px',
                backgroundColor: '#0B0D12',
                borderTop: '1px solid rgba(255, 255, 255, 0.08)',
              }}
            >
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
                  minHeight: 42,
                  padding: '10px 14px',
                  borderRadius: 9,
                  border: 'none',
                  backgroundColor: termsReachedBottom ? '#F2F4F8' : '#222631',
                  color: termsReachedBottom ? '#090B10' : '#6B7280',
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
