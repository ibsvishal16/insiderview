import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  FolderOpen,
  GitBranch,
  HardDriveDownload,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { AppUpdaterState } from '../../types/market';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export const AppUpdateModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isUpdateModalOpen);
  const setIsOpen = useAppStore((s) => s.setUpdateModalOpen);
  const storeUpdaterState = useAppStore((s) => s.updaterState);
  const setStoreUpdaterState = useAppStore((s) => s.setUpdaterState);

  const [state, setState] = useState<AppUpdaterState | null>(storeUpdaterState);
  const [githubRepoInput, setGithubRepoInput] = useState<string>('');
  const [githubTokenInput, setGithubTokenInput] = useState<string>('');
  const [showTokenInput, setShowTokenInput] = useState<boolean>(false);
  const [autoCheckGithub, setAutoCheckGithub] = useState<boolean>(true);
  const [isBusy, setIsBusy] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const updaterApi = typeof window !== 'undefined' ? window.insiderview?.updater : undefined;

  const applyUpdaterSnapshot = useCallback(
    (next: AppUpdaterState) => {
      setState(next);
      setStoreUpdaterState(next);
      if (typeof next.githubRepo === 'string') {
        setGithubRepoInput((prev) => (prev ? prev : next.githubRepo || ''));
      }
      if (typeof next.autoCheckGithub === 'boolean') {
        setAutoCheckGithub(next.autoCheckGithub);
      }
    },
    [setStoreUpdaterState],
  );

  const refreshState = useCallback(async () => {
    if (!updaterApi) {
      setState({
        currentVersion: '0.1.0',
        appName: 'Insiderview Desktop',
        platform: 'web',
        isPackaged: false,
        configuredFolder: null,
        lastCheckedAt: null,
        status: 'idle',
        candidate: null,
        error: null,
      });
      return;
    }
    setIsBusy(true);
    setLocalError(null);
    try {
      const info = await updaterApi.getInfo();
      setGithubRepoInput(info.githubRepo || '');
      if (typeof info.autoCheckGithub === 'boolean') {
        setAutoCheckGithub(info.autoCheckGithub);
      }
      applyUpdaterSnapshot(info);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  }, [updaterApi, applyUpdaterSnapshot]);

  useEffect(() => {
    if (!isOpen) return;
    void refreshState();
  }, [isOpen, refreshState]);

  useEffect(() => {
    if (!isOpen || !updaterApi?.onStateChanged) return;
    return updaterApi.onStateChanged((next) => {
      applyUpdaterSnapshot(next);
    });
  }, [isOpen, updaterApi, applyUpdaterSnapshot]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isInstalling) {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isInstalling, setIsOpen]);

  if (!isOpen) return null;

  const handleSaveGithubConfig = async (clearToken = false) => {
    if (!updaterApi?.setGithubConfig) return;
    setIsBusy(true);
    setLocalError(null);
    try {
      const next = await updaterApi.setGithubConfig({
        repoInput: githubRepoInput.trim(),
        token: clearToken ? undefined : githubTokenInput.trim() || undefined,
        clearToken,
        autoCheckGithub,
      });
      if (!clearToken && githubTokenInput.trim()) {
        setGithubTokenInput('');
      }
      applyUpdaterSnapshot(next);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  };

  const handleCheckGithub = async () => {
    if (!updaterApi?.checkGithub) return;
    setIsBusy(true);
    setLocalError(null);
    try {
      const next = await updaterApi.checkGithub();
      applyUpdaterSnapshot(next);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownloadGithub = async () => {
    if (!updaterApi?.downloadGithub) return;
    setIsBusy(true);
    setLocalError(null);
    try {
      const next = await updaterApi.downloadGithub();
      applyUpdaterSnapshot(next);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  };

  const handleOpenReleaseUrl = async (url: string) => {
    if (updaterApi?.openReleaseUrl) {
      await updaterApi.openReleaseUrl(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleSelectFolder = async () => {
    if (!updaterApi) return;
    setIsBusy(true);
    setLocalError(null);
    try {
      const next = await updaterApi.selectFolder();
      applyUpdaterSnapshot(next);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  };

  const handleCheckFolder = async () => {
    if (!updaterApi) return;
    setIsBusy(true);
    setLocalError(null);
    try {
      const next = await updaterApi.check();
      applyUpdaterSnapshot(next);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  };

  const handleSelectManualInstaller = async () => {
    if (!updaterApi) return;
    setIsBusy(true);
    setLocalError(null);
    try {
      const next = await updaterApi.selectInstaller();
      applyUpdaterSnapshot(next);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunInstaller = async () => {
    if (!updaterApi || !state?.candidate) return;
    setIsInstalling(true);
    setLocalError(null);
    try {
      await updaterApi.install();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
      setIsInstalling(false);
    }
  };

  const errorMessage = localError || state?.error || null;
  const candidate = state?.candidate ?? null;
  const isGithubCandidate = candidate?.source === 'github-release';
  const isGithubDownloading = state?.status === 'downloading';
  const isReadyToInstallFile = Boolean(
    candidate &&
      (!isGithubCandidate || (candidate.downloaded && Boolean(candidate.filePath))),
  );
  const canRunInstall = Boolean(
    updaterApi &&
      candidate &&
      isReadyToInstallFile &&
      !isBusy &&
      !isInstalling &&
      !isGithubDownloading &&
      state?.status !== 'error',
  );

  return (
    <div
      className="tv-settings-backdrop"
      data-testid="app-update-modal"
      onClick={() => {
        if (!isInstalling) setIsOpen(false);
      }}
    >
      <div
        className="tv-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="App Updates and Version"
        style={{
          maxWidth: '620px',
          height: 'auto',
          maxHeight: 'min(760px, calc(100vh - 36px))',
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
                background: 'rgba(41, 98, 255, 0.14)',
                color: '#2962FF',
              }}
            >
              <ArrowUpCircle size={18} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h3 className="tv-settings-title" style={{ fontSize: 15 }}>
                  Software Updates (GitHub &amp; Offline)
                </h3>
                <span
                  data-testid="update-current-version-badge"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 12,
                    background: 'rgba(41, 98, 255, 0.16)',
                    color: '#60A5FA',
                  }}
                >
                  v{state?.currentVersion || '0.1.0'}
                </span>
              </div>
              <div style={{ fontSize: 11, opacity: 0.72, marginTop: 2 }}>
                {state?.isPackaged ? 'Packaged Desktop Build' : 'Development Build'} · Last checked:{' '}
                {formatTimestamp(state?.lastCheckedAt ?? null)}
              </div>
            </div>
          </div>

          <button
            type="button"
            className="tv-settings-close-btn"
            aria-label="Close Updates"
            data-testid="close-update-modal-btn"
            disabled={isInstalling}
            onClick={() => setIsOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!updaterApi && (
            <div
              data-testid="update-bridge-unavailable"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 6,
                border: '1px solid rgba(245, 158, 11, 0.35)',
                background: 'rgba(245, 158, 11, 0.1)',
                fontSize: 12,
              }}
            >
              <AlertCircle size={15} color="#F59E0B" />
              <span>Desktop updater bridge is only active inside the Electron desktop app.</span>
            </div>
          )}

          {/* Data Preservation Guarantee */}
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              padding: '10px 12px',
              borderRadius: 6,
              border: '1px solid rgba(16, 185, 129, 0.25)',
              background: 'rgba(16, 185, 129, 0.08)',
              fontSize: 11.5,
              lineHeight: 1.45,
            }}
          >
            <ShieldCheck size={16} color="#10B981" style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <strong>Your data stays safe across updates:</strong> SQLite candles/footprint DB, paper
              trading history, templates, AI settings, and DPAPI-encrypted broker credentials live in{' '}
              <code>%APPDATA%</code> and are preserved when upgrading.
            </div>
          </div>

          {/* 1. GitHub Releases Auto-Update */}
          <div
            data-testid="update-github-card"
            style={{
              padding: '12px 14px',
              borderRadius: 8,
              border: '1px solid rgba(56, 189, 248, 0.28)',
              background: 'rgba(56, 189, 248, 0.05)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <GitBranch size={14} color="#38BDF8" />
                <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                  1. GitHub Releases (Live Auto-Notify &amp; 1-Click Update)
                </span>
              </div>
              {state?.githubRepo && (
                <span
                  data-testid="update-github-connected-badge"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: 'rgba(16, 185, 129, 0.16)',
                    color: '#34D399',
                  }}
                >
                  {state.githubRepo}
                </span>
              )}
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                data-testid="update-github-repo-input"
                value={githubRepoInput}
                onChange={(e) => setGithubRepoInput(e.target.value)}
                placeholder="owner/repo or https://github.com/owner/Insiderview-Desktop"
                disabled={!updaterApi || isBusy || isInstalling}
                style={{
                  flex: '1 1 240px',
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid rgba(132, 142, 156, 0.3)',
                  background: 'rgba(15, 23, 42, 0.55)',
                  color: 'inherit',
                  fontSize: 12,
                }}
              />
              <button
                type="button"
                data-testid="update-github-save-btn"
                disabled={!updaterApi || isBusy || isInstalling}
                onClick={() => void handleSaveGithubConfig(false)}
                className="tv-btn-primary"
                style={{
                  padding: '6px 12px',
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              >
                Save &amp; Check
              </button>
              <button
                type="button"
                data-testid="update-github-check-btn"
                disabled={!updaterApi || !state?.githubRepo || isBusy || isInstalling}
                onClick={() => void handleCheckGithub()}
                className="tv-btn-secondary"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '6px 10px',
                  fontSize: 11.5,
                }}
              >
                {isBusy ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                <span>Check GitHub</span>
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  data-testid="update-github-autocheck-checkbox"
                  checked={autoCheckGithub}
                  onChange={(e) => setAutoCheckGithub(e.target.checked)}
                />
                <span>Auto-check GitHub on startup &amp; every 30 min (shows in-app notification)</span>
              </label>
              <button
                type="button"
                onClick={() => setShowTokenInput((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  background: 'transparent',
                  border: 'none',
                  color: '#38BDF8',
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                <KeyRound size={12} />
                <span>{state?.hasGithubToken ? 'Private Repo Token Saved' : 'Private Repo Token (Optional)'}</span>
              </button>
            </div>

            {showTokenInput && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="password"
                  data-testid="update-github-token-input"
                  value={githubTokenInput}
                  onChange={(e) => setGithubTokenInput(e.target.value)}
                  placeholder={state?.hasGithubToken ? 'Token saved — enter new token to replace' : 'github_pat_... (only needed for private repos)'}
                  style={{
                    flex: 1,
                    padding: '5px 10px',
                    borderRadius: 6,
                    border: '1px solid rgba(132, 142, 156, 0.3)',
                    background: 'rgba(15, 23, 42, 0.55)',
                    color: 'inherit',
                    fontSize: 11.5,
                  }}
                />
                {state?.hasGithubToken && (
                  <button
                    type="button"
                    onClick={() => void handleSaveGithubConfig(true)}
                    className="tv-btn-secondary"
                    style={{ fontSize: 11, padding: '5px 9px', color: '#FCA5A5' }}
                  >
                    Clear Token
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 2. Local Update Folder Controls */}
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 8,
              border: '1px solid rgba(132, 142, 156, 0.22)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700 }}>2. Shared / Local Update Folder (Offline)</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  data-testid="update-select-folder-btn"
                  disabled={!updaterApi || isBusy || isInstalling}
                  onClick={() => void handleSelectFolder()}
                  className="tv-btn-secondary"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '5px 10px',
                    fontSize: 11.5,
                  }}
                >
                  <FolderOpen size={13} />
                  <span>Choose Folder</span>
                </button>
                <button
                  type="button"
                  data-testid="update-check-folder-btn"
                  disabled={!updaterApi || !state?.configuredFolder || isBusy || isInstalling}
                  onClick={() => void handleCheckFolder()}
                  className="tv-btn-secondary"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '5px 10px',
                    fontSize: 11.5,
                  }}
                >
                  {isBusy ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                  <span>Check Now</span>
                </button>
              </div>
            </div>
            <div
              data-testid="update-configured-folder"
              style={{
                fontSize: 11.5,
                opacity: state?.configuredFolder ? 0.9 : 0.6,
                padding: '6px 9px',
                borderRadius: 5,
                background: 'rgba(132, 142, 156, 0.1)',
                fontFamily: 'monospace',
                wordBreak: 'break-all',
              }}
            >
              {state?.configuredFolder || 'No local/network folder selected (optional)'}
            </div>
          </div>

          {/* 3. Manual Installer Picker */}
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 8,
              border: '1px solid rgba(132, 142, 156, 0.22)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 700 }}>3. Manual Installer (.exe)</div>
              <div style={{ fontSize: 11, opacity: 0.72, marginTop: 2 }}>
                Pick <code>Insiderview Desktop Setup-*.exe</code> directly from Downloads or USB.
              </div>
            </div>
            <button
              type="button"
              data-testid="update-select-installer-btn"
              disabled={!updaterApi || isBusy || isInstalling}
              onClick={() => void handleSelectManualInstaller()}
              className="tv-btn-secondary"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 12px',
                fontSize: 11.5,
                flexShrink: 0,
              }}
            >
              <HardDriveDownload size={14} />
              <span>Select Setup .exe</span>
            </button>
          </div>

          {/* Error Banner */}
          {errorMessage && (
            <div
              data-testid="update-error-banner"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 6,
                border: '1px solid rgba(242, 54, 69, 0.4)',
                background: 'rgba(242, 54, 69, 0.1)',
                color: '#FCA5A5',
                fontSize: 12,
              }}
            >
              <AlertCircle size={15} color="#F23645" style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Up-to-date Banner */}
          {state?.status === 'up-to-date' && !candidate && !errorMessage && (
            <div
              data-testid="update-uptodate-banner"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 6,
                border: '1px solid rgba(16, 185, 129, 0.3)',
                background: 'rgba(16, 185, 129, 0.08)',
                fontSize: 12,
              }}
            >
              <CheckCircle2 size={15} color="#10B981" />
              <span>You are up to date (v{state.currentVersion}).</span>
            </div>
          )}

          {candidate && (
            <div
              data-testid="update-candidate-card"
              style={{
                padding: '12px 14px',
                borderRadius: 8,
                border:
                  candidate.isNewerThanCurrent === true || state?.status === 'manual-ready'
                    ? '1px solid rgba(41, 98, 255, 0.45)'
                    : '1px solid rgba(132, 142, 156, 0.25)',
                background:
                  candidate.isNewerThanCurrent === true || state?.status === 'manual-ready'
                    ? 'rgba(41, 98, 255, 0.08)'
                    : 'rgba(132, 142, 156, 0.06)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <FileCheck2 size={16} color={candidate.isNewerThanCurrent ? '#2962FF' : '#10B981'} />
                  <span style={{ fontSize: 13, fontWeight: 700 }}>
                    {candidate.version ? `Version v${candidate.version}` : candidate.fileName}
                    {isGithubCandidate ? ' (GitHub Release)' : ''}
                  </span>
                </div>
                <span
                  data-testid="update-candidate-status-pill"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 12,
                    background:
                      candidate.isNewerThanCurrent === true
                        ? 'rgba(41, 98, 255, 0.22)'
                        : candidate.isNewerThanCurrent === false
                          ? 'rgba(16, 185, 129, 0.18)'
                          : 'rgba(245, 158, 11, 0.2)',
                    color:
                      candidate.isNewerThanCurrent === true
                        ? '#60A5FA'
                        : candidate.isNewerThanCurrent === false
                          ? '#34D399'
                          : '#FBBF24',
                  }}
                >
                  {candidate.isNewerThanCurrent === true
                    ? `Upgrade (${state?.currentVersion} → ${candidate.version})`
                    : candidate.isNewerThanCurrent === false
                      ? 'Already Installed / Older'
                      : 'Manual Installer'}
                </span>
              </div>

              <div style={{ fontSize: 11.5, opacity: 0.85, display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                <span>
                  File: <code>{candidate.fileName}</code>
                </span>
                {candidate.fileSizeBytes > 0 && <span>Size: {formatBytes(candidate.fileSizeBytes)}</span>}
                <span
                  data-testid="update-sha-status"
                  style={{
                    color: candidate.sha512Verified
                      ? '#10B981'
                      : isGithubCandidate && !candidate.downloaded
                        ? '#38BDF8'
                        : '#F59E0B',
                    fontWeight: 600,
                  }}
                >
                  {candidate.sha512Verified
                    ? 'SHA-512 Verified (latest.yml)'
                    : isGithubCandidate && !candidate.downloaded
                      ? candidate.downloadUrl
                        ? 'Ready to download from GitHub'
                        : 'No .exe asset attached to release'
                      : 'No latest.yml checksum attached'}
                </span>
              </div>

              {candidate.releaseNotes && (
                <div
                  style={{
                    fontSize: 11.5,
                    padding: '6px 9px',
                    borderRadius: 5,
                    background: 'rgba(0, 0, 0, 0.18)',
                    whiteSpace: 'pre-wrap',
                    maxHeight: 140,
                    overflowY: 'auto',
                  }}
                >
                  {candidate.releaseNotes}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                {isGithubCandidate && candidate.releaseUrl && (
                  <button
                    type="button"
                    data-testid="update-open-github-release-btn"
                    onClick={() => void handleOpenReleaseUrl(candidate.releaseUrl!)}
                    className="tv-btn-secondary"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '6px 11px',
                      fontSize: 11.5,
                    }}
                  >
                    <ExternalLink size={13} />
                    <span>Open on GitHub</span>
                  </button>
                )}

                {isGithubCandidate && candidate.downloadUrl && !candidate.downloaded && (
                  <button
                    type="button"
                    data-testid="update-download-github-btn"
                    disabled={isBusy || isInstalling || isGithubDownloading}
                    onClick={() => void handleDownloadGithub()}
                    className="tv-btn-primary"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '7px 14px',
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    {isGithubDownloading ? (
                      <>
                        <Loader2 size={14} className="spin" />
                        <span>
                          Downloading Update
                          {typeof candidate.downloadProgress === 'number'
                            ? ` (${candidate.downloadProgress}%)`
                            : '...'}
                        </span>
                      </>
                    ) : (
                      <>
                        <Download size={14} />
                        <span>Download Update (.exe)</span>
                      </>
                    )}
                  </button>
                )}

                {isReadyToInstallFile && (
                  <button
                    type="button"
                    data-testid="update-install-btn"
                    disabled={!canRunInstall}
                    onClick={() => void handleRunInstaller()}
                    className="tv-btn-primary"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '7px 14px',
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    {isInstalling ? (
                      <>
                        <Loader2 size={14} className="spin" />
                        <span>Stopping Backend &amp; Launching Installer…</span>
                      </>
                    ) : (
                      <>
                        <ArrowUpCircle size={14} />
                        <span>Close App &amp; Run Installer</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Operator Release Workflow Reference */}
          <div
            style={{
              fontSize: 11,
              opacity: 0.72,
              lineHeight: 1.5,
              borderTop: '1px solid rgba(132, 142, 156, 0.18)',
              paddingTop: 10,
            }}
          >
            <strong>GitHub Auto-Release Workflow:</strong> Bump <code>"version"</code> in{' '}
            <code>package.json</code> → push tag <code>vX.Y.Z</code> to GitHub → GitHub Actions builds{' '}
            <code>Setup-x.y.z.exe</code> + <code>latest.yml</code> automatically → Connected apps notify &amp;
            update in 1 click.
          </div>
        </div>
      </div>
    </div>
  );
};
