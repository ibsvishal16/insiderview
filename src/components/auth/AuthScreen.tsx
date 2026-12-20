import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowRight,
  CheckCircle2,
  Cloud,
  Cpu,
  Eye,
  EyeOff,
  FileText,
  HelpCircle,
  KeyRound,
  Lock,
  Mail,
  Shield,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { sharedCloudSyncClient } from '../../services/cloudSyncClient';
import { useAppStore } from '../../store/useAppStore';
import { TitleBar } from '../layout/TitleBar';

type AuthMode = 'login' | 'register';
type LoginMethod = 'password' | 'otp';

const EMAIL_PATTERN = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/;

function formatCloudAuthError(err: unknown, fallback: string, serverUrl?: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (/^(failed to fetch|fetch failed|load failed|networkerror|network request failed)/i.test(trimmed)) {
    const suffix = serverUrl ? ` (${serverUrl})` : '';
    return `Cannot reach Cloud Auth server${suffix}. Check your internet connection or firewall/CORS settings.`;
  }
  return trimmed;
}

function evaluatePasswordStrength(password: string): {
  valid: boolean;
  score: number;
  label: string;
  checks: Array<{ ok: boolean; text: string }>;
} {
  const checks = [
    { ok: password.length >= 8, text: '8+ chars' },
    { ok: /[A-Z]/.test(password), text: 'Uppercase' },
    { ok: /[a-z]/.test(password), text: 'Lowercase' },
    { ok: /[0-9]/.test(password), text: 'Number' },
    { ok: /[^A-Za-z0-9]/.test(password), text: 'Symbol' },
  ];
  const score = checks.filter((c) => c.ok).length;
  const label = score <= 2 ? 'Weak' : score <= 4 ? 'Moderate' : 'Strong';
  return { valid: score === checks.length, score, label, checks };
}

const GoogleBrandIcon: React.FC = () => (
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
);

const HeroChartBackdropSvg: React.FC = () => (
  <svg
    className="auth-hero-chart-svg"
    viewBox="0 0 460 220"
    fill="none"
    aria-hidden="true"
    preserveAspectRatio="none"
  >
    <defs>
      <linearGradient id="ivAuthCurveFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.22" />
        <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
      </linearGradient>
    </defs>
    {/* Subtle grid lines */}
    <line x1="0" y1="44" x2="460" y2="44" stroke="currentColor" strokeOpacity="0.06" />
    <line x1="0" y1="96" x2="460" y2="96" stroke="currentColor" strokeOpacity="0.06" />
    <line x1="0" y1="148" x2="460" y2="148" stroke="currentColor" strokeOpacity="0.06" />
    {/* Smooth EMA wave */}
    <path
      d="M0 172 C55 156, 85 162, 132 134 C178 106, 210 124, 258 92 C305 60, 352 72, 402 42 C425 28, 444 26, 460 18 L460 220 L0 220 Z"
      fill="url(#ivAuthCurveFill)"
    />
    <path
      d="M0 172 C55 156, 85 162, 132 134 C178 106, 210 124, 258 92 C305 60, 352 72, 402 42 C425 28, 444 26, 460 18"
      stroke="#38BDF8"
      strokeOpacity="0.65"
      strokeWidth="2"
    />
    {/* Stylized institutional candles */}
    {[
      { x: 34, o: 162, c: 148, h: 140, l: 170, bull: true },
      { x: 64, o: 148, c: 158, h: 144, l: 166, bull: false },
      { x: 94, o: 156, c: 138, h: 130, l: 162, bull: true },
      { x: 124, o: 138, c: 122, h: 114, l: 145, bull: true },
      { x: 154, o: 124, c: 134, h: 118, l: 142, bull: false },
      { x: 184, o: 132, c: 112, h: 102, l: 138, bull: true },
      { x: 214, o: 114, c: 120, h: 106, l: 129, bull: false },
      { x: 244, o: 118, c: 90, h: 80, l: 124, bull: true },
      { x: 274, o: 92, c: 76, h: 68, l: 98, bull: true },
      { x: 304, o: 78, c: 88, h: 72, l: 96, bull: false },
      { x: 334, o: 86, c: 62, h: 52, l: 92, bull: true },
      { x: 364, o: 64, c: 48, h: 38, l: 72, bull: true },
      { x: 394, o: 50, c: 36, h: 28, l: 58, bull: true },
      { x: 424, o: 38, c: 24, h: 16, l: 46, bull: true },
    ].map((b) => {
      const top = Math.min(b.o, b.c);
      const bodyH = Math.max(6, Math.abs(b.o - b.c));
      const color = b.bull ? '#10B981' : '#F43F5E';
      return (
        <g key={b.x} opacity="0.55">
          <line x1={b.x} y1={b.h} x2={b.x} y2={b.l} stroke={color} strokeWidth="1.5" />
          <rect x={b.x - 5} y={top} width="10" height={bodyH} rx="2" fill={color} />
        </g>
      );
    })}
  </svg>
);

const AuthHeroPane: React.FC = React.memo(() => (
  <aside className="auth-hero-pane" aria-hidden="true">
    <div className="auth-hero-top">
      <div className="auth-hero-brand">
        <div className="auth-logo-mark">
          <Activity size={20} color="#FFFFFF" strokeWidth={2.5} />
        </div>
        <span className="auth-hero-brand-name">Insiderview</span>
        <span className="auth-hero-beta-badge" data-testid="auth-beta-badge">
          BETA VERSION
        </span>
      </div>

      <h2 className="auth-hero-headline">
        Institutional Charting.
        <br />
        <span>Synced Everywhere.</span>
      </h2>
      <p className="auth-hero-desc">
        Precision multi-asset analysis across Crypto, Forex &amp; Indian Markets —
        engineered for Intraday, Swing &amp; Positional traders.
      </p>

      <div className="auth-hero-features">
        <div className="auth-hero-feature-item">
          <div className="auth-hero-feature-icon blue">
            <Cpu size={15} />
          </div>
          <div>
            <div className="auth-hero-feature-title">Sub-Millisecond Chart Engine</div>
            <div className="auth-hero-feature-sub">
              60+ FPS Canvas 2D · Footprint, Renko, Volume &amp; Delta Profiles
            </div>
          </div>
        </div>

        <div className="auth-hero-feature-item">
          <div className="auth-hero-feature-icon cyan">
            <Cloud size={15} />
          </div>
          <div>
            <div className="auth-hero-feature-title">Desktop · Web · Mobile Cloud Sync</div>
            <div className="auth-hero-feature-sub">
              Drawings, indicators, alerts &amp; watchlists synced on Cloudflare Edge
            </div>
          </div>
        </div>

        <div className="auth-hero-feature-item">
          <div className="auth-hero-feature-icon emerald">
            <ShieldCheck size={15} />
          </div>
          <div>
            <div className="auth-hero-feature-title">Zero-Trust Encrypted Vault</div>
            <div className="auth-hero-feature-sub">
              Salted scrypt passwords &amp; Windows DPAPI hardware credential protection
            </div>
          </div>
        </div>
      </div>
    </div>

    <div className="auth-hero-visual">
      <HeroChartBackdropSvg />
      <div className="auth-hero-bottom-bar">
        <span className="auth-hero-live-pill">
          <span className="auth-hero-live-dot" />
          Binance · CoinDCX · Swissquote · FYERS
        </span>
        <span className="auth-hero-version">Beta · v0.2.0-beta.4</span>
      </div>
    </div>
  </aside>
));

export const AuthScreen: React.FC<{ initialMode?: AuthMode }> = ({
  initialMode = 'login',
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const connectionState = useAppStore((s) => s.connectionState);
  const backendStatus = useAppStore((s) => s.backendStatus);
  const setBackendStatus = useAppStore((s) => s.setBackendStatus);
  const setAuthenticatedSession = useAppStore((s) => s.setAuthenticatedSession);

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('password');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [otpRequested, setOtpRequested] = useState(false);
  const [otpCooldownSec, setOtpCooldownSec] = useState(0);
  const [isOtpSending, setIsOtpSending] = useState(false);
  const [isOtpVerifying, setIsOtpVerifying] = useState(false);
  const [isGooglePending, setIsGooglePending] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [hasAcceptedTermsInModal, setHasAcceptedTermsInModal] = useState(false);
  const [isTermsModalOpen, setIsTermsModalOpen] = useState(false);
  const [termsReachedBottom, setTermsReachedBottom] = useState(false);
  const [termsScrollPct, setTermsScrollPct] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  const [resetOtpSent, setResetOtpSent] = useState(false);
  const [resetOtpCode, setResetOtpCode] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [resetCooldownSec, setResetCooldownSec] = useState(0);
  const [isResetSending, setIsResetSending] = useState(false);
  const [isResetSubmitting, setIsResetSubmitting] = useState(false);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const termsScrollRef = useRef<HTMLDivElement | null>(null);
  const googleAbortRef = useRef(false);

  useEffect(() => {
    if (otpCooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setOtpCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [otpCooldownSec]);

  useEffect(() => {
    if (resetCooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setResetCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [resetCooldownSec]);

  useEffect(() => {
    // Pre-warm DNS + TLS socket to Cloudflare Auth Worker on mount so clicking Google or Send OTP is instant
    if (
      typeof process !== 'undefined' &&
      (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true')
    ) {
      return;
    }
    // Pre-fill email when opened from Desktop Mobile QR pairing link (`?email=...`)
    if (typeof window !== 'undefined') {
      try {
        const params = new URLSearchParams(window.location.search);
        const qrEmail = (params.get('email') || '').trim().toLowerCase();
        if (qrEmail && EMAIL_PATTERN.test(qrEmail)) {
          setEmail(qrEmail);
          params.delete('email');
          const cleanQuery = params.toString();
          window.history.replaceState(
            null,
            '',
            `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`,
          );
        }
      } catch {
        // Ignore query parse errors
      }
    }
    void sharedCloudSyncClient.prewarmHealth();
  }, []);

  useEffect(() => {
    return () => {
      googleAbortRef.current = true;
    };
  }, []);

  const openTermsModal = () => {
    setTermsReachedBottom(false);
    setTermsScrollPct(0);
    setIsTermsModalOpen(true);
  };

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

  const handleAcceptTermsFromModal = () => {
    if (!termsReachedBottom) return;
    setHasAcceptedTermsInModal(true);
    setAcceptTerms(true);
    setErrorMessage(null);
    setIsTermsModalOpen(false);
  };

  const strength = useMemo(
    () => (mode === 'register' ? evaluatePasswordStrength(password) : evaluatePasswordStrength('')),
    [mode, password],
  );

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setLoginMethod('password');
    setOtpRequested(false);
    setOtpDigits(['', '', '', '', '', '']);
    setErrorMessage(null);
    setInfoNotice(null);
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

  const completeCloudVerifiedLogin = async (
    cloudToken: string,
    provider: 'GOOGLE' | 'EMAIL_OTP',
  ): Promise<void> => {
    if (connectionState !== 'CONNECTED') {
      const backendErr = await waitForBackendReady();
      if (backendErr) {
        setErrorMessage(backendErr);
        return;
      }
    }
    const serverUrl = sharedCloudSyncClient.getState().serverUrl;
    const resp = await backendClient.loginWithCloudToken({
      cloudToken,
      serverUrl,
      provider,
      rememberMe,
    });
    if (!resp.authenticated || !resp.user) {
      setErrorMessage(resp.error || 'Could not establish local workspace session.');
      return;
    }
    setAuthenticatedSession(resp);
  };

  const cancelGoogleSignIn = () => {
    googleAbortRef.current = true;
    setIsGooglePending(false);
    setInfoNotice(null);
  };

  const handleGoogleContinue = async () => {
    if (isGooglePending) {
      cancelGoogleSignIn();
      return;
    }
    setErrorMessage(null);
    setInfoNotice(null);
    googleAbortRef.current = false;
    setIsGooglePending(true);
    let wakePoll: (() => void) | null = null;
    const onFocusWake = () => {
      wakePoll?.();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocusWake);
    }
    let preOpenedPopup: Window | null = null;
    try {
      const serverUrl = sharedCloudSyncClient.getState().serverUrl;
      const isWeb = Boolean(window.insiderview?.__isWebRuntime);
      // Open popup synchronously before awaiting fetch on Web so browsers never block the popup!
      preOpenedPopup =
        isWeb && typeof window !== 'undefined' && typeof window.open === 'function'
          ? window.open('', 'insiderview_google_oauth', 'width=520,height=680')
          : null;
      const init = await sharedCloudSyncClient.initGoogleOAuth(
        isWeb ? 'web' : 'desktop',
        isWeb && typeof window !== 'undefined' ? window.location.origin : undefined,
      );
      if (preOpenedPopup && !preOpenedPopup.closed) {
        preOpenedPopup.location.href = init.authUrl;
      } else {
        const openedViaElectron = await backendClient.openExternalOAuth(init.authUrl);
        if (!openedViaElectron && typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(init.authUrl, '_blank', 'noopener,noreferrer');
        }
      }
      setInfoNotice(
        'Google Sign-In opened in your browser. Complete sign-in there — Insiderview unlocks automatically when you return.',
      );

      const useSingleHop = Boolean(window.insiderview?.auth?.pollGoogleOAuthAndLogin);
      const serverRemainingMs = Number.isFinite(init.expiresAtMs)
        ? init.expiresAtMs - Date.now()
        : 180_000;
      const pollWindowMs =
        serverRemainingMs > 30_000 ? Math.min(serverRemainingMs, 300_000) : 180_000;
      const deadline = Date.now() + pollWindowMs;
      let popupClosedGracePolls = 0;
      while (!googleAbortRef.current && Date.now() < deadline) {
        await new Promise<void>((r) => {
          wakePoll = r;
          setTimeout(() => {
            wakePoll = null;
            r();
          }, 500);
        });
        if (googleAbortRef.current) return;

        const popupWasClosed = Boolean(preOpenedPopup && preOpenedPopup.closed);

        if (useSingleHop) {
          const single = await backendClient.pollGoogleOAuthAndLogin({
            state: init.state,
            serverUrl,
            rememberMe,
          });
          if (!single || single.status === 'pending') {
            if (popupWasClosed) {
              popupClosedGracePolls += 1;
              if (popupClosedGracePolls >= 2) {
                setInfoNotice(null);
                setErrorMessage('Google Sign-In window was closed before completing.');
                return;
              }
            }
            continue;
          }
          if (single.status === 'completed' && single.session?.authenticated && single.session.user) {
            if (single.cloudToken && single.cloudUser) {
              sharedCloudSyncClient.adoptSession(single.cloudToken, single.cloudUser);
            }
            setAuthenticatedSession(single.session);
            return;
          }
          setErrorMessage(single.error || 'Google Sign-In did not complete.');
          setInfoNotice(null);
          return;
        }

        const poll = await sharedCloudSyncClient.pollGoogleOAuth(init.state);
        if (poll.status === 'pending') {
          if (popupWasClosed) {
            popupClosedGracePolls += 1;
            if (popupClosedGracePolls >= 2) {
              setInfoNotice(null);
              setErrorMessage('Google Sign-In window was closed before completing.');
              return;
            }
          }
          continue;
        }
        if (poll.status === 'completed') {
          await completeCloudVerifiedLogin(poll.token, 'GOOGLE');
          return;
        }
        setErrorMessage(poll.error || 'Google Sign-In did not complete.');
        setInfoNotice(null);
        return;
      }
      if (!googleAbortRef.current) {
        setErrorMessage('Google Sign-In timed out. Please try again.');
        setInfoNotice(null);
      }
    } catch (err) {
      if (preOpenedPopup && !preOpenedPopup.closed) {
        try {
          preOpenedPopup.close();
        } catch {
          // Ignore popup close error
        }
      }
      const typed = err as Error & { code?: string };
      if (typed?.code === 'GOOGLE_OAUTH_NOT_CONFIGURED') {
        setInfoNotice(typed.message);
      } else {
        setErrorMessage(
          formatCloudAuthError(
            err,
            'Unable to start Google Sign-In.',
            sharedCloudSyncClient.getState().serverUrl,
          ),
        );
      }
    } finally {
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocusWake);
      }
      setIsGooglePending(false);
    }
  };

  const handleRequestOtpCode = async () => {
    setErrorMessage(null);
    setInfoNotice(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setErrorMessage('Please enter a valid email address to receive a 6-digit code.');
      return;
    }
    setIsOtpSending(true);
    try {
      const res = await sharedCloudSyncClient.requestEmailOtp(cleanEmail, 'login');
      setOtpRequested(true);
      setOtpCooldownSec(res.cooldownSec || 30);
      setInfoNotice(
        res.devPreviewCode
          ? `Verification code sent to ${cleanEmail} (Dev Preview: ${res.devPreviewCode}).`
          : `6-digit verification code sent to ${cleanEmail}. Check your inbox (valid ${Math.round(res.expiresInSec / 60)} min).`,
      );
      window.setTimeout(() => otpInputRefs.current[0]?.focus(), 30);
    } catch (err) {
      const typed = err as Error & { code?: string; retryAfterSec?: number };
      if (typed?.retryAfterSec) {
        setOtpCooldownSec(typed.retryAfterSec);
      }
      if (typed?.code === 'EMAIL_PROVIDER_NOT_CONFIGURED') {
        setOtpRequested(true);
        setInfoNotice(typed.message);
      } else {
        setErrorMessage(
          formatCloudAuthError(
            err,
            'Unable to send verification code.',
            sharedCloudSyncClient.getState().serverUrl,
          ),
        );
      }
    } finally {
      setIsOtpSending(false);
    }
  };

  const verifyOtpCodeDirect = async (joinedCode: string) => {
    if (isOtpVerifying) return;
    setErrorMessage(null);
    setInfoNotice(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    setIsOtpVerifying(true);
    try {
      const serverUrl = sharedCloudSyncClient.getState().serverUrl;
      if (window.insiderview?.auth?.verifyEmailOtpAndLogin) {
        if (connectionState !== 'CONNECTED') {
          const backendErr = await waitForBackendReady();
          if (backendErr) {
            setErrorMessage(backendErr);
            return;
          }
        }
        // Single-hop Zero-Trust verification: 1 Cloudflare round-trip instead of 2!
        const resp = await backendClient.verifyEmailOtpAndLogin({
          email: cleanEmail,
          code: joinedCode,
          serverUrl,
          rememberMe,
        });
        if (!resp.authenticated || !resp.user) {
          setErrorMessage(resp.error || 'Invalid or expired verification code.');
          return;
        }
        if (resp.cloudToken && resp.cloudUser) {
          sharedCloudSyncClient.adoptSession(resp.cloudToken, resp.cloudUser);
        }
        setAuthenticatedSession(resp);
        return;
      }
      const verified = await sharedCloudSyncClient.verifyEmailOtp(cleanEmail, joinedCode);
      await completeCloudVerifiedLogin(verified.token, 'EMAIL_OTP');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Invalid or expired verification code.');
    } finally {
      setIsOtpVerifying(false);
    }
  };

  const handleVerifyOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const joinedCode = otpDigits.join('');
    if (!otpRequested || joinedCode.length < 6) {
      await handleRequestOtpCode();
      return;
    }
    await verifyOtpCodeDirect(joinedCode);
  };

  const handleOtpDigitChange = (idx: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      const next = [...otpDigits];
      next[idx] = '';
      setOtpDigits(next);
      return;
    }
    if (cleaned.length > 1) {
      const next = [...otpDigits];
      for (let i = 0; i < 6; i++) {
        next[i] = cleaned[i] || '';
      }
      setOtpDigits(next);
      const focusIdx = Math.min(5, cleaned.length);
      otpInputRefs.current[focusIdx]?.focus();
      const joined = next.join('');
      if (otpRequested && joined.length === 6) {
        void verifyOtpCodeDirect(joined);
      }
      return;
    }
    const next = [...otpDigits];
    next[idx] = cleaned[0];
    setOtpDigits(next);
    if (idx < 5) {
      otpInputRefs.current[idx + 1]?.focus();
    } else if (otpRequested && next.join('').length === 6) {
      void verifyOtpCodeDirect(next.join(''));
    }
  };

  const handleOtpKeyDown = (idx: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[idx] && idx > 0) {
      otpInputRefs.current[idx - 1]?.focus();
    }
  };

  const handleSendResetCode = async () => {
    setErrorMessage(null);
    setInfoNotice(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setErrorMessage('Please enter your email address above to receive a 6-digit password reset code.');
      return;
    }
    setIsResetSending(true);
    try {
      const res = await sharedCloudSyncClient.requestEmailOtp(cleanEmail, 'reset');
      setResetOtpSent(true);
      setResetCooldownSec(res.cooldownSec || 30);
      setInfoNotice(
        res.devPreviewCode
          ? `Password reset code sent to ${cleanEmail} (Dev: ${res.devPreviewCode}).`
          : `6-digit password reset code sent to ${cleanEmail}. Enter the code & your new password below.`,
      );
    } catch (err) {
      const typed = err as Error & { retryAfterSec?: number };
      if (typed?.retryAfterSec) setResetCooldownSec(typed.retryAfterSec);
      setErrorMessage(err instanceof Error ? err.message : 'Unable to send password reset code.');
    } finally {
      setIsResetSending(false);
    }
  };

  const handleCompletePasswordReset = async () => {
    setErrorMessage(null);
    setInfoNotice(null);
    const cleanEmail = email.trim().toLowerCase();
    const cleanCode = resetOtpCode.replace(/\D/g, '').trim();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (cleanCode.length !== 6) {
      setErrorMessage('Please enter the 6-digit reset code from your email.');
      return;
    }
    const resetCheck = evaluatePasswordStrength(resetNewPassword);
    if (!resetCheck.valid) {
      setErrorMessage(
        'New password must be 8+ characters and include uppercase, lowercase, numeric, and special characters.',
      );
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setErrorMessage('New passwords do not match.');
      return;
    }

    setIsResetSubmitting(true);
    try {
      const serverUrl = sharedCloudSyncClient.getState().serverUrl;
      if (window.insiderview?.auth?.resetPasswordWithEmailOtp) {
        if (connectionState !== 'CONNECTED') {
          const backendErr = await waitForBackendReady();
          if (backendErr) {
            setErrorMessage(backendErr);
            return;
          }
        }
        const resp = await backendClient.resetPasswordWithEmailOtp({
          email: cleanEmail,
          code: cleanCode,
          newPassword: resetNewPassword,
          serverUrl,
          rememberMe,
        });
        if (!resp.authenticated || !resp.user) {
          setErrorMessage(resp.error || 'Could not reset password.');
          return;
        }
        if (resp.cloudToken && resp.cloudUser) {
          sharedCloudSyncClient.adoptSession(resp.cloudToken, resp.cloudUser);
        }
        setAuthenticatedSession(resp);
        return;
      }

      // Browser / non-Electron fallback
      const verified = await sharedCloudSyncClient.resetPasswordWithOtp(
        cleanEmail,
        cleanCode,
        resetNewPassword,
      );
      await completeCloudVerifiedLogin(verified.token, 'EMAIL_OTP');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setIsResetSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setInfoNotice(null);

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
        serverUrl: sharedCloudSyncClient.getState().serverUrl,
      });
      if (!resp.authenticated || !resp.user) {
        setErrorMessage(resp.error || 'Invalid email address or password.');
        return;
      }
      if (resp.cloudToken && resp.cloudUser) {
        sharedCloudSyncClient.adoptSession(resp.cloudToken, resp.cloudUser);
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
    setInfoNotice(null);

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
        serverUrl: sharedCloudSyncClient.getState().serverUrl,
      });
      if (!resp.authenticated || !resp.user) {
        setErrorMessage(resp.error || 'Could not create account.');
        return;
      }
      if (resp.cloudToken && resp.cloudUser) {
        sharedCloudSyncClient.adoptSession(resp.cloudToken, resp.cloudUser);
      }
      setAuthenticatedSession(resp);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="auth-shell" data-testid="auth-screen" data-theme={appTheme}>
      <TitleBar showTabs={false} />
      <main className="auth-stage">
        <div className="auth-split-frame">
          {/* Left Hero Showcase Column (React.memo — zero re-renders while typing!) */}
          <AuthHeroPane />

          {/* Right Form Column */}
          <section
            className="auth-card"
            role="region"
            aria-label="Insiderview Account Authentication"
          >
            <div className="auth-card-header">
              <div className="auth-mobile-brand">
                <div className="auth-logo-mark small">
                  <Activity size={17} color="#FFFFFF" strokeWidth={2.5} />
                </div>
                <span className="auth-mobile-brand-name">Insiderview Desktop</span>
                <span className="auth-card-beta-pill">BETA</span>
              </div>
              <div className="auth-title-row">
                <h1 className="auth-title">
                  {mode === 'login' ? 'Welcome back' : 'Create your account'}
                </h1>
                <span className="auth-card-beta-pill" title="Insiderview Desktop is currently in Beta release">
                  Beta Release
                </span>
              </div>
              <p className="auth-subtitle">
                {mode === 'login'
                  ? 'Sign in to access your charts, indicators, alerts & synced workspace.'
                  : 'Set up your encrypted Insiderview workspace in seconds.'}
              </p>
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

            {/* 1-Click Direct Google Sign-In Button */}
            <button
              type="button"
              className="auth-google-btn"
              data-testid="auth-google-btn"
              onClick={() => void handleGoogleContinue()}
              disabled={isSubmitting || isOtpVerifying}
            >
              <GoogleBrandIcon />
              <span>
                {isGooglePending
                  ? 'Waiting for Google (Click to Cancel)'
                  : mode === 'login'
                    ? 'Continue with Google'
                    : 'Sign up with Google'}
              </span>
            </button>

            <div className="auth-divider">
              <span>or continue with email</span>
            </div>

            {(errorMessage ||
              (connectionState === 'ERROR' && backendStatus?.errorMessage)) && (
              <div className="auth-error-banner" role="alert" data-testid="auth-error-banner">
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>{errorMessage || backendStatus?.errorMessage}</span>
              </div>
            )}

            {infoNotice && (
              <div className="auth-info-box" role="status" data-testid="auth-cloud-info-notice">
                <Cloud size={14} color="#38BDF8" style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{infoNotice}</span>
              </div>
            )}

            {mode === 'login' ? (
              <>
                {/* Password vs 6-Digit Email OTP Method Switch */}
                <div className="auth-method-strip" role="group" aria-label="Sign-in method">
                  <button
                    type="button"
                    className={`auth-method-pill ${loginMethod === 'password' ? 'active' : ''}`}
                    data-testid="auth-password-mode-btn"
                    onClick={() => {
                      setLoginMethod('password');
                      setErrorMessage(null);
                      setInfoNotice(null);
                    }}
                  >
                    <Lock size={12} />
                    <span>Password</span>
                  </button>
                  <button
                    type="button"
                    className={`auth-method-pill ${loginMethod === 'otp' ? 'active' : ''}`}
                    data-testid="auth-otp-mode-btn"
                    onClick={() => {
                      setLoginMethod('otp');
                      setErrorMessage(null);
                      setInfoNotice(null);
                    }}
                  >
                    <KeyRound size={12} />
                    <span>Email Code (OTP)</span>
                  </button>
                </div>

                {loginMethod === 'password' ? (
                  <form className="auth-form" onSubmit={(e) => void handleLoginSubmit(e)} noValidate>
                    <label className="auth-field">
                      <span className="auth-label">Email Address</span>
                      <div className="auth-input-wrap">
                        <Mail size={15} className="auth-input-icon" />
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
                        <Lock size={15} className="auth-input-icon" />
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
                          {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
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
                      <div
                        className="auth-info-box"
                        data-testid="forgot-password-notice"
                        style={{ flexDirection: 'column', gap: 10 }}
                      >
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                          <HelpCircle size={14} color="#3B82F6" style={{ flexShrink: 0, marginTop: 2 }} />
                          <div style={{ fontSize: 12, lineHeight: 1.45 }}>
                            <strong>Reset Password via 6-Digit Email OTP</strong> — updates both Cloud Sync
                            &amp; <strong>Local Offline Accounts</strong> automatically.
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <button
                            type="button"
                            className="auth-link-btn"
                            data-testid="reset-send-otp-btn"
                            disabled={isResetSending || resetCooldownSec > 0}
                            onClick={() => void handleSendResetCode()}
                            style={{
                              padding: '6px 12px',
                              borderRadius: 7,
                              border: '1px solid rgba(59, 130, 246, 0.45)',
                              background: 'rgba(37, 99, 235, 0.16)',
                              color: '#60A5FA',
                              fontWeight: 600,
                              fontSize: 12,
                              textDecoration: 'none',
                              cursor: isResetSending || resetCooldownSec > 0 ? 'not-allowed' : 'pointer',
                            }}
                          >
                            {isResetSending
                              ? 'Sending Reset Code...'
                              : resetCooldownSec > 0
                                ? `Resend Reset Code (${resetCooldownSec}s)`
                                : resetOtpSent
                                  ? 'Resend 6-Digit Reset Code'
                                  : 'Send 6-Digit Reset Code'}
                          </button>
                          <button
                            type="button"
                            className="auth-link-btn"
                            onClick={() => {
                              setShowForgotHelp(false);
                              setResetOtpSent(false);
                              setResetOtpCode('');
                              setResetNewPassword('');
                              setResetConfirmPassword('');
                            }}
                            style={{ fontSize: 11.5 }}
                          >
                            Close
                          </button>
                        </div>

                        {resetOtpSent && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                            <div className="auth-input-wrap">
                              <KeyRound size={14} className="auth-input-icon" />
                              <input
                                type="text"
                                inputMode="numeric"
                                maxLength={6}
                                placeholder="Enter 6-digit reset code"
                                data-testid="reset-otp-input"
                                value={resetOtpCode}
                                onChange={(e) =>
                                  setResetOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                                }
                              />
                            </div>
                            <div className="auth-input-wrap">
                              <Lock size={14} className="auth-input-icon" />
                              <input
                                type="password"
                                autoComplete="new-password"
                                placeholder="New strong password (8+ chars, Aa1!)"
                                data-testid="reset-new-password-input"
                                value={resetNewPassword}
                                onChange={(e) => setResetNewPassword(e.target.value)}
                              />
                            </div>
                            <div className="auth-input-wrap">
                              <Shield size={14} className="auth-input-icon" />
                              <input
                                type="password"
                                autoComplete="new-password"
                                placeholder="Confirm new password"
                                data-testid="reset-confirm-password-input"
                                value={resetConfirmPassword}
                                onChange={(e) => setResetConfirmPassword(e.target.value)}
                              />
                            </div>
                            <button
                              type="button"
                              className="auth-submit-btn"
                              data-testid="reset-submit-btn"
                              disabled={isResetSubmitting}
                              onClick={() => void handleCompletePasswordReset()}
                              style={{ padding: '9px 14px', fontSize: 12.5 }}
                            >
                              <span>
                                {isResetSubmitting ? 'Resetting Password...' : 'Reset Password & Sign In'}
                              </span>
                              {!isResetSubmitting && <ArrowRight size={14} />}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="submit"
                      className="auth-submit-btn"
                      data-testid="login-submit-btn"
                      disabled={isSubmitting}
                    >
                      <span>{isSubmitting ? 'Signing In...' : 'Sign In to Workspace'}</span>
                      {!isSubmitting && <ArrowRight size={15} />}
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
                  <form className="auth-form" onSubmit={(e) => void handleVerifyOtpSubmit(e)} noValidate>
                    <label className="auth-field">
                      <span className="auth-label">Email Address</span>
                      <div className="auth-input-wrap">
                        <Mail size={15} className="auth-input-icon" />
                        <input
                          type="email"
                          autoComplete="email"
                          placeholder="trader@domain.com"
                          data-testid="otp-email-input"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </div>
                    </label>

                    <div className="auth-field">
                      <span className="auth-label">6-Digit Verification Code</span>
                      <div className="auth-otp-grid" data-testid="auth-otp-grid">
                        {otpDigits.map((digit, idx) => (
                          <input
                            key={idx}
                            ref={(el) => {
                              otpInputRefs.current[idx] = el;
                            }}
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            aria-label={`Verification digit ${idx + 1}`}
                            className="auth-otp-cell"
                            value={digit}
                            onChange={(e) => handleOtpDigitChange(idx, e.target.value)}
                            onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                            placeholder="•"
                          />
                        ))}
                      </div>
                    </div>

                    {otpRequested && otpDigits.join('').length === 6 ? (
                      <button
                        type="submit"
                        className="auth-submit-btn"
                        data-testid="otp-verify-btn"
                        disabled={isOtpVerifying}
                      >
                        <span>{isOtpVerifying ? 'Verifying Code...' : 'Verify & Sign In'}</span>
                        {!isOtpVerifying && <ArrowRight size={15} />}
                      </button>
                    ) : (
                      <button
                        type="submit"
                        className="auth-submit-btn"
                        data-testid="otp-send-btn"
                        disabled={isOtpSending || (otpRequested && otpCooldownSec > 0)}
                      >
                        <span>
                          {isOtpSending
                            ? 'Sending Code...'
                            : otpRequested
                              ? otpCooldownSec > 0
                                ? `Resend Code in ${otpCooldownSec}s`
                                : 'Resend 6-Digit Code'
                              : 'Send 6-Digit Email Code'}
                        </span>
                        {!isOtpSending && <ArrowRight size={15} />}
                      </button>
                    )}

                    {otpRequested && (
                      <div className="auth-row-between" style={{ marginTop: 2 }}>
                        <button
                          type="button"
                          className="auth-link-btn"
                          data-testid="otp-resend-link"
                          disabled={isOtpSending || otpCooldownSec > 0}
                          onClick={() => void handleRequestOtpCode()}
                        >
                          {otpCooldownSec > 0
                            ? `Resend code in ${otpCooldownSec}s`
                            : 'Resend 6-digit code'}
                        </button>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          Cloudflare D1 Verified
                        </span>
                      </div>
                    )}

                    <div className="auth-footer-switch">
                      <span>Prefer password sign-in?</span>
                      <button
                        type="button"
                        className="auth-link-btn"
                        onClick={() => {
                          setLoginMethod('password');
                          setInfoNotice(null);
                        }}
                      >
                        Use Password
                      </button>
                    </div>
                  </form>
                )}
              </>
            ) : (
              <form className="auth-form" onSubmit={(e) => void handleRegisterSubmit(e)} noValidate>
                <div className="auth-two-col">
                  <label className="auth-field">
                    <span className="auth-label">Full Name</span>
                    <div className="auth-input-wrap">
                      <User size={15} className="auth-input-icon" />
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
                      <Mail size={15} className="auth-input-icon" />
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
                </div>

                <label className="auth-field">
                  <span className="auth-label">Password</span>
                  <div className="auth-input-wrap">
                    <Lock size={15} className="auth-input-icon" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="Min 8 chars, upper, lower, digit, symbol"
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
                      {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </label>

                {password.length > 0 && (
                  <div className="auth-strength-box" data-testid="password-strength-meter">
                    <div className="auth-strength-top">
                      <span className="auth-strength-meta">Strength: {strength.label}</span>
                      <div className="auth-strength-segments">
                        {[1, 2, 3, 4, 5].map((seg) => (
                          <span
                            key={seg}
                            className={`auth-strength-seg ${
                              strength.score >= seg ? `filled score-${strength.score}` : ''
                            }`}
                          />
                        ))}
                      </div>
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
                    <Lock size={15} className="auth-input-icon" />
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
                      {showConfirmPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </label>

                <div className="auth-checkbox-stack">
                  <label className="auth-checkbox-label">
                    <input
                      type="checkbox"
                      data-testid="register-terms-checkbox"
                      checked={acceptTerms}
                      onChange={(e) => {
                        if (e.target.checked && !hasAcceptedTermsInModal) {
                          openTermsModal();
                          return;
                        }
                        setAcceptTerms(e.target.checked);
                      }}
                    />
                    <span>
                      I accept the Insiderview Desktop{' '}
                      <button
                        type="button"
                        className="auth-link-btn auth-terms-inline-link"
                        data-testid="open-terms-modal-btn"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          openTermsModal();
                        }}
                      >
                        Terms &amp; Conditions
                      </button>{' '}
                      &amp; Data Notice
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
                </div>

                <button
                  type="submit"
                  className="auth-submit-btn"
                  data-testid="register-submit-btn"
                  disabled={isSubmitting}
                >
                  <span>{isSubmitting ? 'Creating Account...' : 'Create Personal Account'}</span>
                  {!isSubmitting && <ArrowRight size={15} />}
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
              <Shield size={13} color="#10B981" />
              <span>Encrypted SQLite Vault · DPAPI Remember Me · Cloud Sync Ready</span>
              {connectionState === 'CONNECTED' && <CheckCircle2 size={13} color="#10B981" />}
            </div>
          </section>
        </div>
      </main>

      {/* Scroll-to-Bottom Terms & Conditions Modal */}
      {isTermsModalOpen && (
        <div
          className="auth-terms-backdrop"
          data-testid="auth-terms-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="auth-terms-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setIsTermsModalOpen(false);
          }}
        >
          <div className="auth-terms-card">
            <div className="auth-terms-header">
              <div className="auth-terms-header-left">
                <div className="auth-terms-icon-badge">
                  <FileText size={16} />
                </div>
                <div>
                  <h2 id="auth-terms-title" className="auth-terms-title">
                    Terms &amp; Conditions &amp; Risk Disclosure
                  </h2>
                  <div className="auth-terms-meta">
                    Insiderview Desktop (Beta Release) · Please scroll to the end to accept
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="auth-terms-close-btn"
                data-testid="auth-terms-close-btn"
                aria-label="Close Terms and Conditions"
                onClick={() => setIsTermsModalOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            {/* Live Reading Progress Bar */}
            <div className="auth-terms-progress-track" aria-hidden="true">
              <div
                className={`auth-terms-progress-fill ${termsReachedBottom ? 'complete' : ''}`}
                style={{ width: `${termsScrollPct}%` }}
              />
            </div>

            <div
              ref={termsScrollRef}
              className="auth-terms-body"
              data-testid="auth-terms-scroll-body"
              onScroll={handleTermsScroll}
            >
              <section className="auth-terms-section">
                <h3>1. Beta Software Release Notice</h3>
                <p>
                  Insiderview Desktop is currently provided as a <strong>Beta Release</strong>.
                  Features, charting modules, indicator engines, cloud synchronization APIs, and
                  broker integrations are actively evolving. While engineered for stability and
                  data durability, beta builds may occasionally contain defects, layout adjustments,
                  or service interruptions.
                </p>
              </section>

              <section className="auth-terms-section">
                <h3>2. No Financial, Legal, or Investment Advice</h3>
                <p>
                  All charts, candlesticks, Renko/Range transformations, technical indicators,
                  Volume/Delta Profiles, Smart Money Concepts, Mansfield Relative Strength overlays,
                  Python Strategy Tester backtests, and AI Assistant responses inside Insiderview
                  Desktop are strictly for <strong>analytical, informational, and educational purposes</strong>.
                  Nothing in this software constitutes financial advice, SEBI-registered investment
                  advisory, or a solicitation to buy or sell any financial instrument.
                </p>
                <p>
                  Trading Equities, Futures &amp; Options (F&amp;O), Foreign Exchange (Forex),
                  Commodities, and Cryptocurrencies involves substantial risk of financial loss and
                  may not be suitable for all investors. You are solely responsible for your own
                  trading decisions, position sizing, and risk management.
                </p>
              </section>

              <section className="auth-terms-section">
                <h3>3. Third-Party Market Data &amp; Feed Disclaimer</h3>
                <p>
                  Live quotes, historical OHLC candles, and tick streams are sourced from third-party
                  exchanges and liquidity feeds (including Binance, CoinDCX, Swissquote/Dukascopy,
                  and FYERS). Insiderview does not guarantee uninterrupted uptime, zero latency, or
                  tick-for-tick parity with every brokerage execution venue. Exchange API rate limits,
                  maintenance windows, or network drops may temporarily delay or pause updates.
                </p>
              </section>

              <section className="auth-terms-section">
                <h3>4. Account Security, Local Vault &amp; Cloud Sync Privacy</h3>
                <p>
                  Your local Insiderview password is salted and hashed using <code>scrypt</code> inside
                  your local SQLite database, and remembered sessions as well as broker API credentials
                  are protected using Windows DPAPI hardware-backed encryption. Your market history and
                  trading journals reside locally inside your Windows user data directory.
                </p>
                <p>
                  If you optionally enable Cloudflare Cloud Sync for Web Browser or Mobile Companion
                  access, only non-sensitive workspace metadata (drawings, indicator settings, price
                  alerts, and watchlists) is synced. Broker API keys, trading passwords, and private
                  tokens are <strong>never uploaded</strong> to cloud sync servers.
                </p>
              </section>

              <section className="auth-terms-section">
                <h3>5. Paper Trading vs. Live Broker Execution</h3>
                <p>
                  The built-in Paper Trading simulator uses virtual balances for practice and strategy
                  evaluation and does not reflect real market slippage, liquidity impact, or broker
                  charges. If you explicitly connect a live brokerage account and arm live order
                  execution, orders are transmitted directly to your broker under your broker&apos;s
                  terms, margin rules, and regulatory jurisdiction.
                </p>
              </section>

              <section className="auth-terms-section">
                <h3>6. Acceptable Use &amp; Intellectual Property</h3>
                <p>
                  Insiderview Desktop, its charting renderer, UI design, and proprietary analytics
                  modules are protected intellectual property. You agree not to reverse-engineer,
                  redistribute unauthorized builds, abuse third-party exchange rate limits, or use
                  the software for unlawful market manipulation.
                </p>
              </section>

              <section className="auth-terms-section">
                <h3>7. Limitation of Liability &amp; Updates</h3>
                <p>
                  To the maximum extent permitted by applicable law, Insiderview Technologies shall
                  not be liable for any direct, indirect, incidental, or consequential trading losses,
                  missed fills, data discrepancies, or system downtime arising from the use of this
                  Beta software. Continued use after software updates constitutes acceptance of
                  updated terms.
                </p>
              </section>
            </div>

            <div className="auth-terms-footer">
              <div
                className={`auth-terms-scroll-hint ${termsReachedBottom ? 'ready' : ''}`}
                data-testid="auth-terms-scroll-hint"
              >
                {termsReachedBottom ? (
                  <>
                    <CheckCircle2 size={14} />
                    <span>Terms read — you can now accept</span>
                  </>
                ) : (
                  <>
                    <ArrowDown size={14} />
                    <span>Scroll to bottom to enable Accept ({termsScrollPct}%)</span>
                  </>
                )}
              </div>

              <div className="auth-terms-actions">
                <button
                  type="button"
                  className="auth-terms-decline-btn"
                  data-testid="auth-terms-decline-btn"
                  onClick={() => setIsTermsModalOpen(false)}
                >
                  Decline
                </button>
                <button
                  type="button"
                  className="auth-terms-accept-btn"
                  data-testid="auth-terms-accept-btn"
                  disabled={!termsReachedBottom}
                  onClick={handleAcceptTermsFromModal}
                >
                  I Accept Terms &amp; Conditions
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
