import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { APP_VERSION } from '../../utils/appVersion';
import type { AppUpdaterState } from '../../types/market';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatCheckedTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export const AppUpdateModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isUpdateModalOpen);
  const setIsOpen = useAppStore((s) => s.setUpdateModalOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const storeUpdaterState = useAppStore((s) => s.updaterState);
  const setStoreUpdaterState = useAppStore((s) => s.setUpdaterState);

  const [state, setState] = useState<AppUpdaterState | null>(storeUpdaterState);
  const [isChecking, setIsChecking] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const primaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const fallbackVersionRef = useRef<string>(storeUpdaterState?.currentVersion || APP_VERSION);
  fallbackVersionRef.current = storeUpdaterState?.currentVersion || APP_VERSION;

  const updaterApi = typeof window !== 'undefined' ? window.insiderview?.updater : undefined;

  const applySnapshot = useCallback(
    (next: AppUpdaterState) => {
      setState(next);
      setStoreUpdaterState(next);
    },
    [setStoreUpdaterState],
  );

  const runUpdateCheck = useCallback(
    async (forceCheck: boolean) => {
      if (!updaterApi) {
        setState({
          currentVersion: fallbackVersionRef.current,
          appName: 'Insiderview Desktop',
          platform: 'web',
          isPackaged: false,
          configuredFolder: null,
          lastCheckedAt: new Date().toISOString(),
          status: 'up-to-date',
          candidate: null,
          error: null,
        });
        return;
      }

      setIsChecking(true);
      setLocalError(null);
      try {
        const info = await updaterApi.getInfo();
        applySnapshot(info);

        const alreadyHasNewer =
          info.status === 'update-available' && Boolean(info.candidate?.isNewerThanCurrent);
        const alreadyDownloading = info.status === 'downloading';

        if (!forceCheck && (alreadyHasNewer || alreadyDownloading)) {
          return;
        }

        if (updaterApi.checkGithub) {
          const checked = await updaterApi.checkGithub();
          applySnapshot(checked);
        } else if (info.configuredFolder && updaterApi.check) {
          const checked = await updaterApi.check();
          applySnapshot(checked);
        } else {
          applySnapshot({
            ...info,
            status: alreadyHasNewer ? 'update-available' : 'up-to-date',
            lastCheckedAt: info.lastCheckedAt || new Date().toISOString(),
          });
        }
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsChecking(false);
      }
    },
    [updaterApi, applySnapshot],
  );

  useEffect(() => {
    if (!isOpen) return;
    void runUpdateCheck(false);
  }, [isOpen, runUpdateCheck]);

  useEffect(() => {
    if (!isOpen || !updaterApi?.onStateChanged) return;
    return updaterApi.onStateChanged((next) => {
      applySnapshot(next);
    });
  }, [isOpen, updaterApi, applySnapshot]);

  useEffect(() => {
    if (!isOpen) return;
    const focusTimer = window.setTimeout(() => {
      primaryBtnRef.current?.focus();
    }, 30);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isInstalling) {
        e.preventDefault();
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, isInstalling, setIsOpen]);

  if (!isOpen) return null;

  const handleDownload = async () => {
    if (!updaterApi?.downloadGithub) return;
    setLocalError(null);
    try {
      const next = await updaterApi.downloadGithub();
      applySnapshot(next);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstall = async () => {
    if (!updaterApi?.install || !state?.candidate) return;
    setIsInstalling(true);
    setLocalError(null);
    try {
      await updaterApi.install();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
      setIsInstalling(false);
    }
  };

  const handleOpenReleaseNotes = async (url: string) => {
    if (updaterApi?.openReleaseUrl) {
      await updaterApi.openReleaseUrl(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const isLight = appTheme === 'light';
  const cardBg = isLight ? '#FFFFFF' : '#131722';
  const footerBg = isLight ? '#F3F3F3' : '#0E121B';
  const borderCol = isLight ? '#D4D4D8' : '#263042';
  const titleBarText = isLight ? '#18181B' : '#E2E8F0';
  const headingText = isLight ? '#111827' : '#F1F5F9';
  const subText = isLight ? '#52525B' : '#94A3B8';
  const secondaryBtnBg = isLight ? '#FFFFFF' : '#1B2232';
  const secondaryBtnBorder = isLight ? '#C7CBD1' : '#334155';
  const secondaryBtnText = isLight ? '#18181B' : '#E2E8F0';

  const currentVersion = state?.currentVersion || APP_VERSION;
  const candidate = state?.candidate ?? null;
  const hasNewerUpdate = Boolean(
    candidate && candidate.isNewerThanCurrent === true && state?.status !== 'error',
  );
  const isDownloading = state?.status === 'downloading';
  const isGithubCandidate = candidate?.source === 'github-release';
  const isDownloadedReady = Boolean(
    hasNewerUpdate &&
      candidate &&
      (!isGithubCandidate || (candidate.downloaded && Boolean(candidate.filePath))),
  );
  const errorMessage = localError || (state?.status === 'error' ? state.error : null);
  const checkedTime = formatCheckedTime(state?.lastCheckedAt ?? null);
  const downloadPct =
    typeof candidate?.downloadProgress === 'number'
      ? Math.max(0, Math.min(100, Math.round(candidate.downloadProgress)))
      : null;

  return (
    <div
      data-testid="app-update-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="update-modal-heading"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isInstalling) {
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
        data-testid="update-modal-card"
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
            {state?.appName || 'Insiderview Desktop'}
          </span>
          <button
            type="button"
            data-testid="close-update-modal-btn"
            aria-label="Close Updates"
            disabled={isInstalling}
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
              cursor: isInstalling ? 'not-allowed' : 'pointer',
              opacity: isInstalling ? 0.5 : 1,
            }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '22px 24px 22px 20px' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 15 }}>
            {/* Status Icon Circle (VS Code Blue Info / Warning / Download) */}
            <div
              aria-hidden="true"
              style={{
                width: 36,
                height: 36,
                borderRadius: '50%',
                background: errorMessage
                  ? 'linear-gradient(180deg, #F59E0B 0%, #D97706 100%)'
                  : 'linear-gradient(180deg, #1E96FC 0%, #0066CC 100%)',
                boxShadow: errorMessage
                  ? 'inset 0 1px 1px rgba(255,255,255,0.3), 0 2px 6px rgba(217, 119, 6, 0.35)'
                  : 'inset 0 1px 1px rgba(255,255,255,0.35), 0 2px 6px rgba(0, 102, 204, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                color: '#FFFFFF',
              }}
            >
              {isChecking || isDownloading || isInstalling ? (
                <Loader2 size={18} className="spin" />
              ) : errorMessage ? (
                <AlertTriangle size={18} />
              ) : hasNewerUpdate ? (
                <ArrowDownToLine size={18} />
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <circle cx="12" cy="7.25" r="1.65" fill="#FFFFFF" />
                  <rect x="10.7" y="10.7" width="2.6" height="8.2" rx="1.2" fill="#FFFFFF" />
                </svg>
              )}
            </div>

            {/* Content Column */}
            <div style={{ minWidth: 0, flex: 1 }}>
              {isChecking ? (
                <div data-testid="update-checking-state">
                  <div
                    id="update-modal-heading"
                    style={{ fontSize: 15, fontWeight: 500, color: headingText, marginTop: 6 }}
                  >
                    Checking for updates...
                  </div>
                  <div style={{ fontSize: 12, color: subText, marginTop: 6 }}>
                    Current version: v{currentVersion}
                  </div>
                </div>
              ) : errorMessage ? (
                <div data-testid="update-error-banner">
                  <div
                    id="update-modal-heading"
                    style={{ fontSize: 15, fontWeight: 500, color: headingText, marginTop: 4 }}
                  >
                    Unable to check for updates.
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: isLight ? '#B45309' : '#FCD34D',
                      marginTop: 6,
                      lineHeight: 1.45,
                      wordBreak: 'break-word',
                    }}
                  >
                    {errorMessage}
                  </div>
                  <div style={{ fontSize: 11.5, color: subText, marginTop: 8 }}>
                    Current version: v{currentVersion}
                  </div>
                </div>
              ) : hasNewerUpdate && candidate ? (
                <div data-testid="update-candidate-card">
                  <div
                    id="update-modal-heading"
                    style={{
                      fontSize: 15.5,
                      fontWeight: 600,
                      color: headingText,
                      marginTop: 2,
                    }}
                  >
                    {isInstalling
                      ? 'Installing update...'
                      : isDownloading
                        ? `Downloading v${candidate.version}...`
                        : isDownloadedReady
                          ? `Update v${candidate.version} is ready to install.`
                          : `Version ${candidate.version} is available.`}
                  </div>

                  <div
                    data-testid="update-candidate-status-pill"
                    style={{
                      fontSize: 12,
                      color: subText,
                      marginTop: 5,
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <span>
                      v{currentVersion} → v{candidate.version}
                    </span>
                    {candidate.fileSizeBytes > 0 && (
                      <span>· {formatBytes(candidate.fileSizeBytes)}</span>
                    )}
                    {candidate.sha512Verified && (
                      <span
                        data-testid="update-sha-status"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          color: '#10B981',
                          fontWeight: 600,
                        }}
                      >
                        <ShieldCheck size={12} />
                        Verified
                      </span>
                    )}
                  </div>

                  {isDownloading && (
                    <div style={{ marginTop: 12 }}>
                      <div
                        style={{
                          width: '100%',
                          height: 6,
                          borderRadius: 999,
                          backgroundColor: isLight ? '#E5E7EB' : '#1E293B',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${downloadPct ?? 35}%`,
                            height: '100%',
                            backgroundColor: '#0078D4',
                            borderRadius: 999,
                            transition: 'width 200ms ease',
                          }}
                        />
                      </div>
                      {downloadPct !== null && (
                        <div style={{ fontSize: 11, color: subText, marginTop: 4 }}>
                          {downloadPct}% downloaded
                        </div>
                      )}
                    </div>
                  )}

                  {candidate.releaseNotes && (
                    <div
                      style={{
                        marginTop: 12,
                        padding: '8px 10px',
                        borderRadius: 6,
                        border: `1px solid ${isLight ? '#E5E7EB' : '#243044'}`,
                        backgroundColor: isLight ? '#F8FAFC' : '#0B0F19',
                        color: isLight ? '#334155' : '#CBD5E1',
                        fontSize: 11.5,
                        lineHeight: 1.5,
                        whiteSpace: 'pre-wrap',
                        maxHeight: 132,
                        overflowY: 'auto',
                      }}
                    >
                      {candidate.releaseNotes}
                    </div>
                  )}

                  {candidate.releaseUrl && (
                    <button
                      type="button"
                      data-testid="update-open-github-release-btn"
                      onClick={() => void handleOpenReleaseNotes(candidate.releaseUrl!)}
                      style={{
                        marginTop: 8,
                        padding: 0,
                        border: 'none',
                        background: 'transparent',
                        color: isLight ? '#005FB8' : '#38BDF8',
                        fontSize: 12,
                        fontWeight: 500,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <span>View Release Notes</span>
                      <ExternalLink size={12} />
                    </button>
                  )}
                </div>
              ) : (
                <div data-testid="update-uptodate-banner">
                  <div
                    id="update-modal-heading"
                    style={{
                      fontSize: 15,
                      fontWeight: 500,
                      color: headingText,
                      marginTop: 6,
                      lineHeight: 1.35,
                    }}
                  >
                    There are currently no updates available.
                  </div>
                  <div
                    data-testid="update-current-version-badge"
                    style={{
                      fontSize: 12,
                      color: subText,
                      marginTop: 6,
                    }}
                  >
                    Version v{currentVersion}
                    {checkedTime ? ` · Checked at ${checkedTime}` : ''}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Native-style Footer */}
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
          {!isChecking && !hasNewerUpdate && updaterApi && (
            <button
              type="button"
              data-testid="update-recheck-btn"
              onClick={() => void runUpdateCheck(true)}
              style={{
                height: 30,
                padding: '0 12px',
                borderRadius: 5,
                border: `1px solid ${secondaryBtnBorder}`,
                backgroundColor: secondaryBtnBg,
                color: secondaryBtnText,
                fontSize: 12.5,
                fontWeight: 500,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <RefreshCw size={12} />
              <span>{errorMessage ? 'Retry' : 'Check Again'}</span>
            </button>
          )}

          {hasNewerUpdate && candidate && (
            <button
              type="button"
              disabled={isInstalling}
              onClick={() => setIsOpen(false)}
              style={{
                height: 30,
                minWidth: 76,
                padding: '0 14px',
                borderRadius: 5,
                border: `1px solid ${secondaryBtnBorder}`,
                backgroundColor: secondaryBtnBg,
                color: secondaryBtnText,
                fontSize: 12.5,
                fontWeight: 500,
                cursor: isInstalling ? 'not-allowed' : 'pointer',
                opacity: isInstalling ? 0.5 : 1,
              }}
            >
              Later
            </button>
          )}

          {hasNewerUpdate && candidate && isGithubCandidate && candidate.downloadUrl && !candidate.downloaded ? (
            <button
              ref={primaryBtnRef}
              type="button"
              data-testid="update-download-github-btn"
              disabled={isDownloading || isInstalling}
              onClick={() => void handleDownload()}
              style={{
                height: 30,
                padding: '0 16px',
                borderRadius: 5,
                border: '1px solid #0078D4',
                backgroundColor: '#0078D4',
                color: '#FFFFFF',
                fontSize: 12.5,
                fontWeight: 500,
                cursor: isDownloading ? 'wait' : 'pointer',
                opacity: isDownloading ? 0.75 : 1,
              }}
            >
              {isDownloading ? 'Downloading...' : 'Download Update'}
            </button>
          ) : hasNewerUpdate && candidate && isDownloadedReady ? (
            <button
              ref={primaryBtnRef}
              type="button"
              data-testid="update-install-btn"
              disabled={isInstalling}
              onClick={() => void handleInstall()}
              style={{
                height: 30,
                padding: '0 16px',
                borderRadius: 5,
                border: '1px solid #0078D4',
                backgroundColor: '#0078D4',
                color: '#FFFFFF',
                fontSize: 12.5,
                fontWeight: 500,
                cursor: isInstalling ? 'wait' : 'pointer',
              }}
            >
              {isInstalling ? 'Installing...' : 'Restart to Update'}
            </button>
          ) : (
            <button
              ref={primaryBtnRef}
              type="button"
              data-testid="update-ok-btn"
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
          )}
        </div>
      </div>
    </div>
  );
};
