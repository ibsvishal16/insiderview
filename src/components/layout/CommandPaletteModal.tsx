import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpCircle,
  BarChart2,
  BookOpen,
  Info,
  Maximize2,
  Minimize2,
  NotebookPen,
  PlugZap,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  SunMoon,
  Table,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { Timeframe } from '../../types/market';
import { resolveChartDataSourceLabel } from '../../utils/liveDataSource';

interface CommandActionItem {
  id: string;
  group: 'Command' | 'Timeframe' | 'Instrument';
  label: string;
  hint?: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

const QUICK_TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h', '4h', '1D', '1W'];

export const CommandPaletteModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isCommandPaletteOpen);
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const isZenMode = useAppStore((s) => s.isZenMode);
  const appTheme = useAppStore((s) => s.appTheme);

  const setSelectedInstrument = useAppStore((s) => s.setSelectedInstrument);
  const setActiveTimeframe = useAppStore((s) => s.setActiveTimeframe);
  const setActiveWorkspace = useAppStore((s) => s.setActiveWorkspace);
  const toggleZenMode = useAppStore((s) => s.toggleZenMode);
  const setIndicatorsModalOpen = useAppStore((s) => s.setIndicatorsModalOpen);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const openBrokerConnectPanel = useAppStore((s) => s.openBrokerConnectPanel);
  const openBottomTradingMode = useAppStore((s) => s.openBottomTradingMode);
  const setAppTheme = useAppStore((s) => s.setAppTheme);
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen);
  const setAboutModalOpen = useAppStore((s) => s.setAboutModalOpen);
  const setUserManualModalOpen = useAppStore((s) => s.setUserManualModalOpen);

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setSelectedIndex(0);
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('keydown', onGlobalKey);
    };
  }, [isOpen, setOpen]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.querySelector('[aria-selected="true"]');
    if (activeEl && typeof (activeEl as HTMLElement).scrollIntoView === 'function') {
      (activeEl as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  }, [isOpen, selectedIndex]);

  const items = useMemo<CommandActionItem[]>(() => {
    const q = query.trim().toLowerCase();

    const commands: CommandActionItem[] = [
      {
        id: 'cmd-zen',
        group: 'Command',
        label: isZenMode ? 'Exit Zen / Focus Mode' : 'Enter Zen / Focus Mode',
        hint: 'Shift+F',
        keywords: 'zen focus distraction free full chart maximize',
        icon: isZenMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />,
        run: () => toggleZenMode(),
      },
      {
        id: 'cmd-broker',
        group: 'Command',
        label: 'Connect / Switch Trading Broker',
        hint: 'Paper · FYERS · CoinDCX · Exness',
        keywords: 'broker connect switch paper fyers coindcx exness account trade',
        icon: <PlugZap size={14} />,
        run: () => openBrokerConnectPanel(),
      },
      {
        id: 'cmd-indicators',
        group: 'Command',
        label: 'Open Indicators & Strategies',
        hint: 'Overlays & Oscillators',
        keywords: 'indicators rsi ema macd vwap volume profile',
        icon: <SlidersHorizontal size={14} />,
        run: () => setIndicatorsModalOpen(true),
      },
      {
        id: 'cmd-settings',
        group: 'Command',
        label: 'Open Chart Settings',
        hint: 'Appearance & Scales',
        keywords: 'chart settings appearance candles background colors',
        icon: <Settings size={14} />,
        run: () => setSettingsModalOpen(true),
      },
      {
        id: 'cmd-chart',
        group: 'Command',
        label: 'Switch to Chart Workspace',
        hint: 'Candlesticks',
        keywords: 'workspace chart candlestick',
        icon: <BarChart2 size={14} />,
        run: () => setActiveWorkspace('chart'),
      },
      {
        id: 'cmd-reset-chart-view',
        group: 'Command',
        label: 'Reset Chart View',
        hint: 'Alt+Shift+R',
        keywords: 'reset chart view auto scale zoom fit home default',
        icon: <RotateCcw size={14} />,
        run: () => {
          setActiveWorkspace('chart');
          if (typeof window !== 'undefined') {
            window.requestAnimationFrame(() => {
              window.dispatchEvent(
                new KeyboardEvent('keydown', {
                  key: 'R',
                  code: 'KeyR',
                  altKey: true,
                  shiftKey: true,
                  bubbles: true,
                }),
              );
            });
          }
        },
      },
      {
        id: 'cmd-options',
        group: 'Command',
        label: 'Switch to Options Terminal',
        hint: 'Chain & Payoff',
        keywords: 'options chain payoff greeks',
        icon: <Table size={14} />,
        run: () => setActiveWorkspace('options'),
      },
      {
        id: 'cmd-scanner',
        group: 'Command',
        label: 'Switch to Market Scanner',
        hint: 'Alerts & Screeners',
        keywords: 'scanner alerts screener',
        icon: <Activity size={14} />,
        run: () => setActiveWorkspace('scanner'),
      },
      {
        id: 'cmd-journal',
        group: 'Command',
        label: 'Open Trading Journal',
        hint: 'Analytics & Notes',
        keywords: 'trading journal analytics performance log',
        icon: <NotebookPen size={14} />,
        run: () => openBottomTradingMode('journal'),
      },
      {
        id: 'cmd-theme',
        group: 'Command',
        label: appTheme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme',
        hint: 'Appearance',
        keywords: 'theme dark light midnight nebula color',
        icon: <SunMoon size={14} />,
        run: () => setAppTheme(appTheme === 'light' ? 'dark' : 'light'),
      },
      {
        id: 'cmd-theme-nebula',
        group: 'Command',
        label: appTheme === 'nebula' ? 'Switch to Dark Theme' : 'Switch to Nebula Theme (Cosmic Indigo)',
        hint: 'Appearance',
        keywords: 'theme nebula cosmic indigo violet teal purple color',
        icon: <SunMoon size={14} color="#7C5CFF" />,
        run: () => setAppTheme(appTheme === 'nebula' ? 'dark' : 'nebula'),
      },
      {
        id: 'check-for-updates',
        group: 'Command',
        label: 'Check for Updates...',
        hint: 'Software Update',
        keywords: 'update updates upgrade latest version release check',
        icon: <ArrowUpCircle size={14} color="#10B981" />,
        run: () => setUpdateModalOpen(true),
      },
      {
        id: 'user-manual',
        group: 'Command',
        label: 'Open User Manual',
        hint: 'Feature Guide & Shortcuts',
        keywords:
          'user manual help guide docs features big trade bubbles cot economic calendar htf periodic volume profile templates replay shortcuts',
        icon: <BookOpen size={14} color="#60A5FA" />,
        run: () => setUserManualModalOpen(true),
      },
      {
        id: 'about-insiderview',
        group: 'Command',
        label: 'About Insiderview',
        hint: 'Version & System Info',
        keywords: 'about us version commit electron chromium node v8 os build info',
        icon: <Info size={14} color="#38BDF8" />,
        run: () => setAboutModalOpen(true),
      },
    ];

    const timeframes: CommandActionItem[] = QUICK_TIMEFRAMES.map((tf) => ({
      id: `tf-${tf}`,
      group: 'Timeframe',
      label: `Timeframe ${tf}`,
      hint: 'Switch interval',
      keywords: `tf timeframe interval ${tf}`,
      icon: <BarChart2 size={14} />,
      run: () => {
        setActiveWorkspace('chart');
        setActiveTimeframe(tf);
      },
    }));

    const matchedCommands = q
      ? [...commands, ...timeframes].filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            item.keywords.toLowerCase().includes(q) ||
            (item.hint && item.hint.toLowerCase().includes(q)),
        )
      : commands;

    // Short-circuit instrument scan after maxResults so 20k+ NSE/F&O catalogs stay <1ms per keystroke!
    const maxInstResults = q ? 10 : 1;
    const matchedInstruments: CommandActionItem[] = [];
    for (let i = 0; i < instruments.length && matchedInstruments.length < maxInstResults; i++) {
      const inst = instruments[i];
      if (!q) {
        if (inst.id !== selectedInstrumentId) continue;
      } else {
        const symMatch = inst.symbol.toLowerCase().includes(q);
        const nameMatch = !symMatch && inst.displayName.toLowerCase().includes(q);
        const provMatch = !symMatch && !nameMatch && inst.dataProvider.toLowerCase().includes(q);
        if (!symMatch && !nameMatch && !provMatch) {
          const srcLbl = resolveChartDataSourceLabel({
            provider: inst.dataProvider,
            symbol: inst.symbol,
          });
          if (!srcLbl.toLowerCase().includes(q)) continue;
        }
      }
      const sourceLabel = resolveChartDataSourceLabel({
        provider: inst.dataProvider,
        symbol: inst.symbol,
      });
      matchedInstruments.push({
        id: `inst-${inst.id}`,
        group: 'Instrument',
        label: inst.symbol,
        hint: `${inst.displayName} · ${sourceLabel.replace('_API', '')}`,
        keywords: `${inst.symbol} ${inst.displayName} ${sourceLabel}`,
        icon: <Search size={14} />,
        run: () => {
          setActiveWorkspace('chart');
          setSelectedInstrument(inst);
        },
      });
    }

    if (!q) {
      return [...matchedCommands, ...timeframes.slice(0, 4), ...matchedInstruments];
    }
    return [...matchedInstruments, ...matchedCommands].slice(0, 16);
  }, [
    appTheme,
    instruments,
    isZenMode,
    openBottomTradingMode,
    openBrokerConnectPanel,
    query,
    selectedInstrumentId,
    setActiveTimeframe,
    setActiveWorkspace,
    setAppTheme,
    setUpdateModalOpen,
    setAboutModalOpen,
    setUserManualModalOpen,
    setIndicatorsModalOpen,
    setSelectedInstrument,
    setSettingsModalOpen,
    toggleZenMode,
  ]);

  useEffect(() => {
    setSelectedIndex((prev) => (items.length === 0 ? 0 : Math.min(prev, items.length - 1)));
  }, [items.length]);

  if (!isOpen) return null;

  const executeItem = (item: CommandActionItem | undefined) => {
    if (!item) return;
    setOpen(false);
    item.run();
  };

  return (
    <div
      className="command-palette-backdrop"
      data-testid="command-palette-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Quick Command Palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setOpen(false);
        }
      }}
    >
      <div
        className="command-palette-card"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIndex((prev) => (items.length === 0 ? 0 : (prev + 1) % items.length));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIndex((prev) =>
              items.length === 0 ? 0 : (prev - 1 + items.length) % items.length,
            );
          } else if (e.key === 'Enter') {
            e.preventDefault();
            executeItem(items[selectedIndex]);
          }
        }}
      >
        <div className="command-palette-input-row">
          <Search size={15} color="var(--text-muted)" />
          <input
            ref={inputRef}
            type="text"
            className="command-palette-input"
            data-testid="command-palette-input"
            placeholder="Search symbol, timeframe (15m, 1h), indicators, or command..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
          />
          <button
            type="button"
            className="command-palette-close-btn"
            aria-label="Close Command Palette"
            onClick={() => setOpen(false)}
          >
            <X size={14} />
          </button>
        </div>

        <div ref={listRef} className="command-palette-list" role="listbox">
          {items.length === 0 ? (
            <div className="command-palette-empty">No matching symbols or commands</div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === selectedIndex}
                data-testid={`command-palette-item-${item.id}`}
                className={`command-palette-item ${idx === selectedIndex ? 'active' : ''}`}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => executeItem(item)}
              >
                <span className="command-palette-item-left">
                  <span className="command-palette-item-icon">{item.icon}</span>
                  <span className="command-palette-item-label">{item.label}</span>
                  <span className="command-palette-item-group">{item.group}</span>
                </span>
                {item.hint && <span className="command-palette-item-hint">{item.hint}</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
