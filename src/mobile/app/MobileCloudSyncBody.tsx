import React from 'react';
import { CheckCircle2, CloudOff, LogOut } from 'lucide-react';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export function renderMobileCloudSyncBody(ctx: MobileAppViewContext): React.ReactNode {
  const {
    drawings,
    indicators,
    alerts,
    cloudState,
    workerUrlInput,
    setWorkerUrlInput,
    authMode,
    setAuthMode,
    email,
    setEmail,
    password,
    setPassword,
    otpCode,
    setOtpCode,
    otpSent,
    setOtpSent,
    googlePending,
    syncMsg,
    setSyncMsg,
    isLight,
    P,
    handleSignOut,
    handleCloudAuth,
    handleMobileGoogleLogin,
  } = ctx;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <input
        type="text"
        value={workerUrlInput}
        onChange={(e) => setWorkerUrlInput(e.target.value)}
        placeholder="Cloudflare Worker URL (https://insiderview-cloud-sync...workers.dev)"
        style={{
          backgroundColor: P.inputBg,
          border: `1px solid ${P.borderStrong}`,
          borderRadius: 7,
          padding: '7px 10px',
          color: P.text,
          fontSize: 11.5,
        }}
      />
      {!cloudState.user ? (
        <form onSubmit={handleCloudAuth} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button
            type="button"
            disabled={googlePending}
            onClick={() => void handleMobileGoogleLogin()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: '9px 12px',
              borderRadius: 7,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surfaceAlt,
              color: P.textStrong,
              fontSize: 12.5,
              fontWeight: 600,
              cursor: googlePending ? 'wait' : 'pointer',
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.3 14.7 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z" />
            </svg>
            <span>{googlePending ? 'Waiting for Google Sign-In...' : 'Continue with Google'}</span>
          </button>

          <div style={{ display: 'flex', gap: 5 }}>
            {(['login', 'otp', 'register', 'reset'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setAuthMode(m);
                  setOtpSent(false);
                  setSyncMsg(null);
                }}
                style={{
                  flex: 1,
                  padding: '6px 0',
                  borderRadius: 6,
                  border: `1px solid ${authMode === m ? P.accent : P.borderStrong}`,
                  backgroundColor: authMode === m ? P.accentSoft : P.inputBg,
                  color: authMode === m ? P.accentText : P.muted,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {m === 'login' ? 'Password' : m === 'otp' ? 'Email OTP' : m === 'register' ? 'Register' : 'Reset'}
              </button>
            ))}
          </div>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address"
            style={{
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 7,
              padding: '8px 10px',
              color: P.text,
              fontSize: 12,
            }}
          />
          {authMode === 'otp' || authMode === 'reset' ? (
            otpSent && (
              <>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder={authMode === 'reset' ? 'Enter 6-digit reset code' : 'Enter 6-digit email code'}
                  style={{
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.accent}`,
                    borderRadius: 7,
                    padding: '8px 10px',
                    color: '#38BDF8',
                    fontSize: 14,
                    fontWeight: 700,
                    letterSpacing: 6,
                    textAlign: 'center',
                  }}
                />
                {authMode === 'reset' && (
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="New Password (min 8 chars)"
                    style={{
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.borderStrong}`,
                      borderRadius: 7,
                      padding: '8px 10px',
                      color: P.text,
                      fontSize: 12,
                    }}
                  />
                )}
              </>
            )
          ) : (
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password (min 8 chars)"
              style={{
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                borderRadius: 7,
                padding: '8px 10px',
                color: P.text,
                fontSize: 12,
              }}
            />
          )}
          <button
            type="submit"
            style={{
              padding: '9px 12px',
              borderRadius: 7,
              border: 'none',
              backgroundColor: P.accent,
              color: '#FFFFFF',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {authMode === 'reset'
              ? otpSent && otpCode.length === 6
                ? 'Reset Password & Sync'
                : 'Send 6-Digit Reset Code'
              : authMode === 'otp'
                ? otpSent && otpCode.length === 6
                  ? 'Verify 6-Digit Code & Sync'
                  : 'Send 6-Digit Email Code'
                : authMode === 'login'
                  ? 'Sign In & Sync With Desktop'
                  : 'Create Account & Sync'}
          </button>
        </form>
      ) : (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '10px 12px',
            borderRadius: 8,
            backgroundColor: isLight ? '#ECFDF5' : 'rgba(16, 185, 129, 0.1)',
            border: `1px solid ${isLight ? '#6EE7B7' : 'rgba(16, 185, 129, 0.35)'}`,
          }}
        >
          <div style={{ fontSize: 12 }}>
            <div style={{ color: isLight ? '#047857' : '#34D399', fontWeight: 700 }}>{cloudState.user.email}</div>
            <div style={{ fontSize: 11, color: P.muted }}>
              {drawings.length} drawings · {indicators.length} indicators · {alerts.length} alerts
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 9px',
                borderRadius: 999,
                border: '1px solid rgba(16,185,129,0.4)',
                backgroundColor: 'rgba(16,185,129,0.14)',
                color: isLight ? '#047857' : '#34D399',
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              <CheckCircle2 size={12} />
              Auto-Sync ON
            </span>
            <button
              type="button"
              onClick={handleSignOut}
              title="Sign Out"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '6px 9px',
                borderRadius: 6,
                border: '1px solid rgba(239,68,68,0.45)',
                backgroundColor: 'rgba(239,68,68,0.12)',
                color: '#FCA5A5',
                fontSize: 11.5,
                cursor: 'pointer',
              }}
            >
              <LogOut size={12} />
            </button>
          </div>
        </div>
      )}

      {syncMsg && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11.5,
            color: syncMsg.ok ? (isLight ? '#047857' : '#34D399') : '#FCA5A5',
          }}
        >
          {syncMsg.ok ? <CheckCircle2 size={13} /> : <CloudOff size={13} />}
          <span>{syncMsg.text}</span>
        </div>
      )}
    </div>
  );
}
