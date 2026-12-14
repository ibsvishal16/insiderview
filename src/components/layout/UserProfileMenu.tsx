import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Globe,
  Info,
  LogOut,
  Maximize2,
  Moon,
  Palette,
  Search,
  Settings,
  Shield,
  Sparkles,
  Sun,
  User as UserIcon,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { AppThemeId, UIStyleId } from '../../types/market';
import { triggerChartScreenshotAction } from '../../utils/chart-screenshot';
import { formatInstrumentFeedMeta } from '../../utils/instrument-discovery';

type ProfileSubmenu = null | 'snapshot' | 'brokers' | 'uiStyle' | 'theme';

export const UI_STYLE_PRESETS: ReadonlyArray<{
  id: UIStyleId;
  name: string;
  tagline: string;
  swatches: [string, string, string];
}> = [
  {
    id: 'aura',
    name: '1. Aura Bento',
    tagline: 'Balanced Bento Cards · Left Tools · Right Watchlist',
    swatches: ['#04060b', '#6366f1', '#22d3ee'],
  },
  {
    id: 'bento',
    name: '2. Bento Matrix OS',
    tagline: 'Hero Chart · Right Bento Hub · Bottom Glass Dock',
    swatches: ['#090c14', '#2962ff', '#06b6d4'],
  },
];

export const UserProfileMenu: React.FC = () => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [activeSub, setActiveSub] = useState<ProfileSubmenu>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'info' } | null>(null);

  const currentUser = useAppStore((s) => s.currentUser);
  const appTheme = useAppStore((s) => s.appTheme);
  const uiStyle = useAppStore((s) => s.uiStyle);
  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const updaterState = useAppStore((s) => s.updaterState);
  const updateAvailableVersion =
    updaterState?.status === 'update-available' && updaterState.candidate?.isNewerThanCurrent
      ? updaterState.candidate.version
      : null;

  const setAppTheme = useAppStore((s) => s.setAppTheme);
  const setUiStyle = useAppStore((s) => s.setUiStyle);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const setRightDockTab = useAppStore((s) => s.setRightDockTab);
  const setWorkspaceLayout = useAppStore((s) => s.setWorkspaceLayout);
  const setExnessSettingsModalOpen = useAppStore((s) => s.setExnessSettingsModalOpen);
  const setFyersSettingsModalOpen = useAppStore((s) => s.setFyersSettingsModalOpen);
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen);
  const setAboutModalOpen = useAppStore((s) => s.setAboutModalOpen);
  const setAiAssistantOpen = useAppStore((s) => s.setAiAssistantOpen);
  const isZenMode = useAppStore((s) => s.isZenMode);
  const toggleZenMode = useAppStore((s) => s.toggleZenMode);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const closeHeaderSearch = useAppStore((s) => s.closeHeaderSearch);
  const clearAuthSessionAndResetWorkspace = useAppStore(
    (s) => s.clearAuthSessionAndResetWorkspace,
  );

  const activeInstrument = useMemo(
    () =>
      instruments.find((i) => i.id === selectedInstrumentId) ||
      instruments.find((i) => i.symbol === selectedSymbol),
    [instruments, selectedInstrumentId, selectedSymbol],
  );
  const providerInfo = formatInstrumentFeedMeta(activeInstrument);

  useEffect(() => {
    if (!isOpen) {
      setActiveSub(null);
      return;
    }
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onEsc);
    };
  }, [isOpen]);

  const handleScreenshot = useCallback(async (mode: 'download' | 'copy') => {
    setIsOpen(false);
    const result = await triggerChartScreenshotAction(mode, {
      symbol: activeInstrument?.symbol || selectedSymbol || 'BTCUSDT',
      timeframe: activeTimeframe || '30m',
      provider: activeInstrument?.dataProvider || providerInfo.provider || 'EXNESS',
    });
    if (result) {
      setToast(result);
      setTimeout(() => setToast(null), 2500);
    }
  }, [activeInstrument, selectedSymbol, activeTimeframe, providerInfo.provider]);

  // Global shortcut: Ctrl+Alt+S / Cmd+Alt+S
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        void handleScreenshot('copy');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleScreenshot]);

  const handleOpenProfile = () => {
    setRightDockTab('profile');
    setWorkspaceLayout({ watchlistCollapsed: false });
    setIsOpen(false);
  };

  const handleThemeChange = (theme: AppThemeId) => {
    setAppTheme(theme);
    setIsOpen(false);
    if (currentUser) {
      void backendClient.saveUserWorkspaceProfile();
    }
  };

  const handleLogout = async () => {
    setIsOpen(false);
    closeHeaderSearch();
    try {
      await backendClient.flushAllWorkspaceState();
      await backendClient.logoutUser();
    } finally {
      clearAuthSessionAndResetWorkspace();
    }
  };

  return (
    <div ref={wrapRef} className="titlebar-logo-menu-wrap toolbar-profile-wrap">
      <button
        type="button"
        className={`titlebar-logo-menu-btn toolbar-profile-btn ${isOpen ? 'open' : ''}`}
        data-testid="titlebar-user-badge"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={currentUser ? `${currentUser.fullName} (${currentUser.email}) — Workspace Menu` : 'Account & Workspace Menu'}
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
      >
        <span className="titlebar-user-name-pill">
          <span className="titlebar-user-initial" aria-hidden="true">
            {currentUser?.fullName ? currentUser.fullName.trim().charAt(0).toUpperCase() : <UserIcon size={11} />}
          </span>
          <span className="titlebar-user-text">{currentUser?.fullName || 'Account'}</span>
        </span>
        <ChevronDown size={11} className="titlebar-logo-chevron" />
      </button>

      {isOpen && (
        <div
          className="header-popover profile-popover profile-popover-right"
          data-testid="user-profile-dropdown"
          onMouseLeave={() => setActiveSub(null)}
        >
          {currentUser && (
            <div className="profile-popover-header">
              <div className="profile-avatar-circle" aria-hidden="true">
                {(currentUser.fullName || 'U').trim().charAt(0).toUpperCase()}
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="profile-popover-name">{currentUser.fullName}</div>
                <div className="profile-popover-email">{currentUser.email}</div>
              </div>
            </div>
          )}

          {/* Group 1: Account & Broker Connections */}
          <button
            type="button"
            className="profile-menu-item"
            data-testid="menu-profile-btn"
            onMouseEnter={() => setActiveSub(null)}
            onClick={handleOpenProfile}
          >
            <UserIcon size={15} color="var(--text-secondary)" />
            <span>Profile / Account</span>
          </button>

          <div
            className="profile-submenu-wrap"
            onMouseEnter={() => setActiveSub('brokers')}
          >
            <button
              type="button"
              className={`profile-menu-item profile-submenu-trigger ${activeSub === 'brokers' ? 'active' : ''}`}
              data-testid="profile-sub-brokers"
              aria-expanded={activeSub === 'brokers'}
              onClick={() => setActiveSub('brokers')}
            >
              <span className="profile-sub-left">
                <Shield size={15} color={appTheme === 'light' ? '#D97706' : '#F59E0B'} />
                <span>Broker Connections</span>
              </span>
              <ChevronRight size={13} className="profile-sub-arrow" />
            </button>

            {activeSub === 'brokers' && (
              <div className="profile-subflyout" data-testid="profile-subflyout-brokers">
                <button
                  type="button"
                  className="profile-menu-item"
                  data-testid="menu-exness-settings-btn"
                  onClick={() => {
                    setIsOpen(false);
                    setExnessSettingsModalOpen(true);
                  }}
                >
                  <Shield size={14} color={appTheme === 'light' ? '#D97706' : '#F59E0B'} />
                  <span>Exness Forex Settings</span>
                </button>
                <button
                  type="button"
                  className="profile-menu-item"
                  data-testid="menu-fyers-settings-btn"
                  onClick={() => {
                    setIsOpen(false);
                    setFyersSettingsModalOpen(true);
                  }}
                >
                  <Globe size={14} color={appTheme === 'light' ? '#2563EB' : '#3B82F6'} />
                  <span>FYERS Indian Market Settings</span>
                </button>
              </div>
            )}
          </div>

          <div className="popover-divider" />

          {/* Group 2: Workspace, Commands & Tools */}
          <button
            type="button"
            className="profile-menu-item"
            data-testid="menu-chart-settings-btn"
            onMouseEnter={() => setActiveSub(null)}
            onClick={() => {
              setIsOpen(false);
              setSettingsModalOpen(true);
            }}
          >
            <Settings size={15} color={appTheme === 'light' ? '#2563EB' : '#3B82F6'} />
            <span>Chart Settings</span>
          </button>

          <button
            type="button"
            className="profile-menu-item"
            data-testid="menu-command-palette-btn"
            onMouseEnter={() => setActiveSub(null)}
            onClick={() => {
              setIsOpen(false);
              setCommandPaletteOpen(true);
            }}
          >
            <Search size={15} color="var(--text-secondary)" />
            <span style={{ flex: 1 }}>Command Palette</span>
            <kbd
              style={{
                fontSize: 9.5,
                fontFamily: 'var(--font-ui)',
                fontWeight: 600,
                padding: '1px 5px',
                borderRadius: 4,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-canvas)',
                color: 'var(--text-muted)',
              }}
            >
              Ctrl+K
            </kbd>
          </button>

          <button
            type="button"
            className="profile-menu-item"
            data-testid="menu-zen-mode-btn"
            onMouseEnter={() => setActiveSub(null)}
            onClick={() => {
              setIsOpen(false);
              toggleZenMode();
            }}
          >
            <Maximize2 size={15} color="var(--text-secondary)" />
            <span style={{ flex: 1 }}>{isZenMode ? 'Exit Focus Mode' : 'Focus / Zen Mode'}</span>
            <kbd
              style={{
                fontSize: 9.5,
                fontFamily: 'var(--font-ui)',
                fontWeight: 600,
                padding: '1px 5px',
                borderRadius: 4,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-canvas)',
                color: 'var(--text-muted)',
              }}
            >
              Shift+F
            </kbd>
          </button>

          <div
            className="profile-submenu-wrap"
            onMouseEnter={() => setActiveSub('snapshot')}
          >
            <button
              type="button"
              className={`profile-menu-item profile-submenu-trigger ${activeSub === 'snapshot' ? 'active' : ''}`}
              data-testid="profile-sub-snapshot"
              aria-expanded={activeSub === 'snapshot'}
              onClick={() => setActiveSub('snapshot')}
            >
              <span className="profile-sub-left">
                <Camera size={15} color="var(--accent-primary)" />
                <span>Chart Snapshot</span>
              </span>
              <ChevronRight size={13} className="profile-sub-arrow" />
            </button>

            {activeSub === 'snapshot' && (
              <div className="profile-subflyout" data-testid="profile-subflyout-snapshot">
                <button
                  type="button"
                  className="profile-menu-item"
                  data-testid="menu-camera-download-btn"
                  onClick={() => void handleScreenshot('download')}
                >
                  <Download size={14} color={appTheme === 'light' ? '#2563EB' : '#3B82F6'} />
                  <span>Download Image (.PNG)</span>
                </button>
                <button
                  type="button"
                  className="profile-menu-item"
                  data-testid="menu-camera-copy-btn"
                  onClick={() => void handleScreenshot('copy')}
                >
                  <Copy size={14} color={appTheme === 'light' ? '#047857' : '#089981'} />
                  <span>Copy Image (Ctrl+Alt+S)</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className="profile-menu-item"
            data-testid="menu-ai-assistant-btn"
            onMouseEnter={() => setActiveSub(null)}
            onClick={() => {
              setIsOpen(false);
              setAiAssistantOpen(true);
            }}
          >
            <Sparkles size={15} color={appTheme === 'light' ? '#0284C7' : '#38BDF8'} />
            <span>Gemini AI Assistant</span>
          </button>

          <div className="popover-divider" />

          {/* Group 3: Appearance */}
          <div
            className="profile-submenu-wrap"
            onMouseEnter={() => setActiveSub('theme')}
          >
            <button
              type="button"
              className={`profile-menu-item profile-submenu-trigger ${activeSub === 'theme' ? 'active' : ''}`}
              data-testid="profile-sub-theme"
              aria-expanded={activeSub === 'theme'}
              onClick={() => setActiveSub('theme')}
            >
              <span className="profile-sub-left">
                {appTheme === 'light' ? (
                  <Sun size={15} color="#D97706" />
                ) : (
                  <Moon size={15} color="#94A3B8" />
                )}
                <span>Workspace Theme</span>
              </span>
              <ChevronRight size={13} className="profile-sub-arrow" />
            </button>

            {activeSub === 'theme' && (
              <div className="profile-subflyout" data-testid="profile-subflyout-theme">
                <button
                  type="button"
                  className={`profile-menu-item ${appTheme === 'dark' ? 'active' : ''}`}
                  data-testid="theme-option-dark"
                  onClick={() => handleThemeChange('dark')}
                >
                  <Moon size={14} />
                  <span>Dark Theme</span>
                  {appTheme === 'dark' && <Check size={13} color="var(--accent-primary)" style={{ marginLeft: 'auto' }} />}
                </button>
                <button
                  type="button"
                  className={`profile-menu-item ${appTheme === 'light' ? 'active' : ''}`}
                  data-testid="theme-option-light"
                  onClick={() => handleThemeChange('light')}
                >
                  <Sun size={14} />
                  <span>Light Theme</span>
                  {appTheme === 'light' && <Check size={13} color="var(--accent-primary)" style={{ marginLeft: 'auto' }} />}
                </button>
                <button
                  type="button"
                  className={`profile-menu-item ${appTheme === 'midnight' ? 'active' : ''}`}
                  data-testid="theme-option-midnight"
                  onClick={() => handleThemeChange('midnight')}
                >
                  <Moon size={14} />
                  <span>Midnight Theme</span>
                  {appTheme === 'midnight' && <Check size={13} color="var(--accent-primary)" style={{ marginLeft: 'auto' }} />}
                </button>
              </div>
            )}
          </div>

          <div
            className="profile-submenu-wrap"
            onMouseEnter={() => setActiveSub('uiStyle')}
          >
            <button
              type="button"
              className={`profile-menu-item profile-submenu-trigger ${activeSub === 'uiStyle' ? 'active' : ''}`}
              data-testid="profile-sub-uistyle"
              aria-expanded={activeSub === 'uiStyle'}
              onClick={() => setActiveSub('uiStyle')}
            >
              <span className="profile-sub-left">
                <Palette size={15} color="var(--accent-primary)" />
                <span>UI Design Style</span>
              </span>
              <ChevronRight size={13} className="profile-sub-arrow" />
            </button>

            {activeSub === 'uiStyle' && (
              <div className="profile-subflyout wide" data-testid="ui-style-menu">
                <div className="popover-section-title" style={{ padding: '2px 4px 4px' }}>
                  Select Live UI Style
                </div>
                {UI_STYLE_PRESETS.map((preset) => {
                  const selected = uiStyle === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`ui-style-card-btn ${selected ? 'active' : ''}`}
                      data-testid={`ui-style-option-${preset.id}`}
                      onClick={() => {
                        setUiStyle(preset.id);
                        setIsOpen(false);
                      }}
                    >
                      <div className="ui-style-swatches" aria-hidden="true">
                        {preset.swatches.map((hex, i) => (
                          <span key={i} className="ui-style-dot" style={{ backgroundColor: hex }} />
                        ))}
                      </div>
                      <div className="ui-style-meta">
                        <div className="ui-style-name">{preset.name}</div>
                        <div className="ui-style-tagline">{preset.tagline}</div>
                      </div>
                      {selected && <Check size={13} color="var(--accent-primary)" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="popover-divider" />

          {/* Group 4: Application Updates & About */}
          <button
            type="button"
            className="profile-menu-item"
            data-testid="menu-check-updates-btn"
            onMouseEnter={() => setActiveSub(null)}
            onClick={() => {
              setIsOpen(false);
              setUpdateModalOpen(true);
            }}
          >
            <ArrowUpCircle size={15} color={appTheme === 'light' ? '#059669' : '#10B981'} />
            <span style={{ flex: 1 }}>Check for Updates...</span>
            {updateAvailableVersion && (
              <span
                data-testid="menu-update-available-badge"
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: appTheme === 'light' ? '#ECFDF5' : 'rgba(16, 185, 129, 0.18)',
                  border: appTheme === 'light' ? '1px solid #6EE7B7' : 'none',
                  color: appTheme === 'light' ? '#047857' : '#34D399',
                }}
              >
                v{updateAvailableVersion}
              </span>
            )}
          </button>

          <button
            type="button"
            className="profile-menu-item"
            data-testid="menu-about-insiderview-btn"
            onMouseEnter={() => setActiveSub(null)}
            onClick={() => {
              setIsOpen(false);
              setAboutModalOpen(true);
            }}
          >
            <Info size={15} color={appTheme === 'light' ? '#0078D4' : '#38BDF8'} />
            <span>About Insiderview</span>
          </button>

          <div className="popover-divider" />

          {/* Group 5: Session */}
          <button
            type="button"
            className="profile-menu-item danger"
            data-testid="logout-btn"
            onMouseEnter={() => setActiveSub(null)}
            onClick={() => void handleLogout()}
          >
            <LogOut size={15} />
            <span>Logout</span>
          </button>
        </div>
      )}

      {toast && (
        <div
          data-testid="profile-camera-toast-notification"
          style={{
            position: 'fixed',
            top: '52px',
            right: '24px',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            background: '#1E222D',
            border: '1px solid #2962FF',
            color: '#FFFFFF',
            padding: '8px 14px',
            borderRadius: '6px',
            boxShadow: '0 4px 16px rgba(0, 0, 0, 0.4)',
            fontSize: '12px',
            fontWeight: 600,
          }}
        >
          <Check size={14} color="#089981" />
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
};
