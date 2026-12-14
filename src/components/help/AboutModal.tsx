import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { AppAboutInfo } from '../../types/market';

function formatRelativeDays(isoDate: string): string {
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return '';
  const diffDays = Math.floor((Date.now() - ts) / 86_400_000);
  if (diffDays <= 0) return '(today)';
  if (diffDays === 1) return '(1 day ago)';
  if (diffDays < 30) return `(${diffDays} days ago)`;
  const months = Math.floor(diffDays / 30);
  if (months === 1) return '(1 month ago)';
  if (months < 12) return `(${months} months ago)`;
  const years = Math.floor(months / 12);
  return years === 1 ? '(1 year ago)' : `(${years} years ago)`;
}

function buildBrowserFallbackAboutInfo(appVersion: string): AppAboutInfo {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const chromeMatch = ua.match(/Chrome\/([\d.]+)/);
  const electronMatch = ua.match(/Electron\/([\d.]+)/);
  const platform =
    typeof navigator !== 'undefined' && navigator.platform
      ? navigator.platform
      : 'Web Browser';

  return {
    appName: 'Insiderview Desktop',
    version: appVersion || '0.2.0-beta.4',
    setupType: electronMatch ? 'user setup' : 'web workspace',
    commit: 'local-workspace',
    date: new Date().toISOString(),
    electron: electronMatch?.[1] || '35.0.0',
    chromium: chromeMatch?.[1] || '134.0.0.0',
    node: '22.13.0',
    v8: '13.4.0-electron.0',
    chartEngine: appVersion || '0.2.0-beta.4',
    duckdb: '2.0.1-r.1',
    os: platform,
  };
}

export function buildAboutPlainText(info: AppAboutInfo): string {
  const rel = formatRelativeDays(info.date);
  const lines = [
    `Version: ${info.version} (${info.setupType})`,
    `Commit: ${info.commit}`,
    `Date: ${info.date}${rel ? ` ${rel}` : ''}`,
    `Electron: ${info.electron}`,
  ];
  if (info.electronBuildId) {
    lines.push(`ElectronBuildId: ${info.electronBuildId}`);
  }
  lines.push(
    `Chromium: ${info.chromium}`,
    `Node.js: ${info.node}`,
    `V8: ${info.v8}`,
    `@insiderview/chart-engine: ${info.chartEngine}`,
    `@duckdb/node-api: ${info.duckdb}`,
    `OS: ${info.os}`,
  );
  return lines.join('\n');
}

export const AboutModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isAboutModalOpen);
  const setIsOpen = useAppStore((s) => s.setAboutModalOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const updaterVersion = useAppStore((s) => s.updaterState?.currentVersion || '0.2.0-beta.4');

  const [aboutInfo, setAboutInfo] = useState<AppAboutInfo>(() =>
    buildBrowserFallbackAboutInfo(updaterVersion),
  );
  const [copied, setCopied] = useState(false);
  const okButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setCopied(false);

    const loadInfo = async () => {
      try {
        const bridge = window.insiderview?.system;
        if (bridge?.getAboutInfo) {
          const live = await bridge.getAboutInfo();
          if (!cancelled && live && typeof live.version === 'string') {
            setAboutInfo(live);
            return;
          }
        }
      } catch {
        // Fallback below
      }
      if (!cancelled) {
        setAboutInfo(buildBrowserFallbackAboutInfo(updaterVersion));
      }
    };
    void loadInfo();

    const timer = window.setTimeout(() => {
      okButtonRef.current?.focus();
    }, 20);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, setIsOpen, updaterVersion]);

  const plainText = useMemo(() => buildAboutPlainText(aboutInfo), [aboutInfo]);
  const infoLines = useMemo(() => plainText.split('\n'), [plainText]);

  if (!isOpen) return null;

  const isLight = appTheme === 'light';
  const cardBg = isLight ? '#FFFFFF' : '#131722';
  const footerBg = isLight ? '#F3F3F3' : '#0E121B';
  const borderCol = isLight ? '#D4D4D8' : '#263042';
  const titleBarText = isLight ? '#18181B' : '#E2E8F0';
  const headingBlue = isLight ? '#005FB8' : '#38BDF8';
  const bodyText = isLight ? '#1F2937' : '#D1D5DB';
  const secondaryBtnBg = isLight ? '#FFFFFF' : '#1B2232';
  const secondaryBtnBorder = isLight ? '#C7CBD1' : '#334155';
  const secondaryBtnText = isLight ? '#18181B' : '#E2E8F0';

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(plainText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = plainText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div
      data-testid="about-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="about-modal-heading"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setIsOpen(false);
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10050,
        backgroundColor: 'rgba(2, 6, 23, 0.55)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        data-testid="about-modal-card"
        style={{
          width: 446,
          maxWidth: '100%',
          backgroundColor: cardBg,
          border: `1px solid ${borderCol}`,
          borderRadius: 8,
          boxShadow: isLight
            ? '0 18px 48px rgba(15, 23, 42, 0.22)'
            : '0 22px 56px rgba(0, 0, 0, 0.65)',
          overflow: 'hidden',
          fontFamily: "'Segoe UI', Inter, -apple-system, BlinkMacSystemFont, sans-serif",
        }}
      >
        {/* Native-style Window Title Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 12px 10px 16px',
            borderBottom: `1px solid ${isLight ? '#ECEEF2' : '#1E2738'}`,
          }}
        >
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 500,
              color: titleBarText,
              letterSpacing: '0.01em',
            }}
          >
            {aboutInfo.appName}
          </span>
          <button
            type="button"
            data-testid="about-modal-close-btn"
            aria-label="Close About dialog"
            onClick={() => setIsOpen(false)}
            style={{
              width: 28,
              height: 24,
              border: 'none',
              background: 'transparent',
              color: isLight ? '#52525B' : '#94A3B8',
              borderRadius: 4,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={15} />
          </button>
        </div>

        {/* VS Code-style Icon + Heading + Indented Version Metadata */}
        <div style={{ padding: '20px 24px 22px 20px' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14 }}>
            {/* Classic Blue Info Circle Icon */}
            <div
              aria-hidden="true"
              style={{
                width: 36,
                height: 36,
                borderRadius: '50%',
                background: 'linear-gradient(180deg, #1E96FC 0%, #0066CC 100%)',
                boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.35), 0 2px 6px rgba(0, 102, 204, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                marginTop: 1,
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="7.25" r="1.65" fill="#FFFFFF" />
                <rect x="10.7" y="10.7" width="2.6" height="8.2" rx="1.2" fill="#FFFFFF" />
              </svg>
            </div>

            <div style={{ minWidth: 0, flex: 1 }}>
              <h2
                id="about-modal-heading"
                style={{
                  margin: '2px 0 18px',
                  fontSize: 18,
                  fontWeight: 500,
                  color: headingBlue,
                  lineHeight: 1.25,
                }}
              >
                {aboutInfo.appName}
              </h2>

              <div
                data-testid="about-modal-details"
                style={{
                  fontSize: 12.5,
                  lineHeight: 1.56,
                  color: bodyText,
                  userSelect: 'text',
                  wordBreak: 'break-word',
                }}
              >
                {infoLines.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Footer Buttons (Copy & OK) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 8,
            padding: '12px 20px',
            backgroundColor: footerBg,
            borderTop: `1px solid ${isLight ? '#E5E7EB' : '#1E2738'}`,
          }}
        >
          <button
            type="button"
            data-testid="about-modal-copy-btn"
            onClick={() => void handleCopy()}
            style={{
              height: 30,
              minWidth: 84,
              padding: '0 14px',
              borderRadius: 5,
              border: `1px solid ${secondaryBtnBorder}`,
              backgroundColor: secondaryBtnBg,
              color: copied ? '#10B981' : secondaryBtnText,
              fontSize: 12.5,
              fontWeight: 500,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <button
            ref={okButtonRef}
            type="button"
            data-testid="about-modal-ok-btn"
            onClick={() => setIsOpen(false)}
            style={{
              height: 30,
              minWidth: 84,
              padding: '0 18px',
              borderRadius: 5,
              border: '1px solid #0078D4',
              backgroundColor: '#0078D4',
              color: '#FFFFFF',
              fontSize: 12.5,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
};
