import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart2,
  Bell,
  CandlestickChart,
  Code2,
  Crosshair,
  Layers,
  List,
  ListTree,
  MousePointer2,
  Play,
  Plus,
  Search,
  Sparkles,
  TrendingUp,
} from 'lucide-react';

type ShowcasePhase =
  | 'candles_idle'
  | 'dropdown_open'
  | 'area_active'
  | 'area_showcase'
  | 'terminal_exit'
  | 'logo_trace'
  | 'logo_solid'
  | 'logo_exit'
  | 'ai_approach'
  | 'ai_split_open'
  | 'ai_levels_drawn'
  | 'loop_reset';

const TIMELINE_STEPS: Array<{ phase: ShowcasePhase; durationMs: number }> = [
  { phase: 'candles_idle', durationMs: 1200 },
  { phase: 'dropdown_open', durationMs: 1150 },
  { phase: 'area_active', durationMs: 1500 },
  { phase: 'area_showcase', durationMs: 1150 },
  { phase: 'terminal_exit', durationMs: 620 },
  { phase: 'logo_trace', durationMs: 2200 },
  { phase: 'logo_solid', durationMs: 2050 },
  { phase: 'logo_exit', durationMs: 620 },
  { phase: 'ai_approach', durationMs: 1050 },
  { phase: 'ai_split_open', durationMs: 1750 },
  { phase: 'ai_levels_drawn', durationMs: 2150 },
  { phase: 'loop_reset', durationMs: 950 },
];

interface MiniCandle {
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

// Deterministic institutional BTCUSDT 15m series (rally -> liquidity sweep -> V-recovery)
const RAW_CLOSES: number[] = [
  82850, 82920, 82790, 83040, 83190, 83080, 83310, 83480, 83390, 83620,
  83810, 83690, 83940, 84180, 84060, 84390, 84520, 84280, 84340, 84010,
  83820, 83960, 83740, 83480, 83620, 83310, 83090, 82880, 83120, 83290,
  83040, 82760, 82540, 82790, 82910, 82620, 82280, 81960, 81540, 81380,
  81790, 82160, 82480, 82320, 82710, 83050, 82920, 83340, 83680, 83510,
  83890, 84080, 83840, 83620, 83790, 83540, 83410, 83580, 83390, 83300,
];

const SHOWCASE_CANDLES: MiniCandle[] = RAW_CLOSES.map((close, idx) => {
  const prevClose = idx === 0 ? 82760 : RAW_CLOSES[idx - 1];
  const open = prevClose;
  const spread = Math.abs(close - open);
  const wickSeedA = ((idx * 37 + 13) % 11) / 10;
  const wickSeedB = ((idx * 53 + 7) % 11) / 10;
  const upperWick = 55 + spread * (0.28 + wickSeedA * 0.45);
  const lowerWick = 55 + spread * (0.28 + wickSeedB * 0.45);
  const high = Math.max(open, close) + upperWick;
  const low = Math.min(open, close) - lowerWick;
  const climaxBoost = idx >= 35 && idx <= 41 ? 2.15 : idx >= 13 && idx <= 17 ? 1.55 : 1;
  const vol = Math.min(1, (0.18 + (spread / 620) * 0.65 + wickSeedA * 0.16) * climaxBoost);
  return { o: open, h: high, l: low, c: close, v: vol };
});

interface StarDot {
  id: number;
  left: number;
  top: number;
  size: number;
  opacity: number;
  delay: number;
  duration: number;
}

const COSMIC_STARS: StarDot[] = Array.from({ length: 52 }, (_, i) => {
  const x = ((i * 73.13 + 11.7) % 96) + 2;
  const y = ((i * 41.89 + 7.3) % 94) + 3;
  const size = i % 7 === 0 ? 2 : i % 3 === 0 ? 1.5 : 1;
  const opacity = 0.16 + ((i * 19) % 10) * 0.038;
  const delay = ((i * 1.37) % 6).toFixed(2);
  const duration = (3.6 + ((i * 0.91) % 4.2)).toFixed(2);
  return {
    id: i,
    left: Number(x.toFixed(2)),
    top: Number(y.toFixed(2)),
    size,
    opacity: Number(opacity.toFixed(2)),
    delay: Number(delay),
    duration: Number(duration),
  };
});

const CHART_TYPE_ITEMS = [
  { id: 'candles', label: 'Candles', icon: 'candles' },
  { id: 'bars', label: 'Bars', icon: 'bars' },
  { id: 'line', label: 'Line', icon: 'line' },
  { id: 'area', label: 'Area', icon: 'area' },
  { id: 'baseline', label: 'Baseline', icon: 'baseline' },
  { id: 'heikin', label: 'Heikin Ashi', icon: 'candles' },
  { id: 'footprint', label: 'Footprint', icon: 'footprint' },
  { id: 'tpo', label: 'Volume Profile', icon: 'tpo' },
] as const;

const CURSOR_WAYPOINTS: Record<
  ShowcasePhase,
  { x: number; y: number; visible: boolean; clicking: boolean; badge: string }
> = {
  candles_idle: { x: 19.2, y: 12.0, visible: true, clicking: false, badge: 'Gemini AI' },
  dropdown_open: { x: 24.0, y: 41.0, visible: true, clicking: true, badge: 'Gemini AI' },
  area_active: { x: 24.0, y: 41.0, visible: true, clicking: true, badge: 'Gemini AI' },
  area_showcase: { x: 58, y: 46, visible: true, clicking: false, badge: 'Gemini AI' },
  terminal_exit: { x: 58, y: 46, visible: false, clicking: false, badge: 'Gemini AI' },
  logo_trace: { x: 50, y: 50, visible: false, clicking: false, badge: 'Gemini AI' },
  logo_solid: { x: 50, y: 50, visible: false, clicking: false, badge: 'Gemini AI' },
  logo_exit: { x: 50, y: 50, visible: false, clicking: false, badge: 'Gemini AI' },
  ai_approach: { x: 23.0, y: 4.6, visible: true, clicking: false, badge: 'Gemini AI' },
  ai_split_open: { x: 14.5, y: 56.5, visible: true, clicking: true, badge: 'Gemini AI' },
  ai_levels_drawn: { x: 14.5, y: 56.5, visible: true, clicking: true, badge: 'Gemini AI' },
  loop_reset: { x: 34, y: 24, visible: true, clicking: false, badge: 'Gemini AI' },
};

export const InsiderviewBrandGlyph: React.FC<{ size?: number; className?: string }> = ({
  size = 24,
  className,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 64 64"
    fill="none"
    aria-hidden="true"
    className={className}
  >
    <rect
      x="4"
      y="4"
      width="56"
      height="56"
      rx="14"
      fill="#FFFFFF"
    />
    <path
      d="M12 34.5h9.5l6.2-17.5 10.2 29.5 6.8-18.2 4.6 6.2H52"
      stroke="#090B10"
      strokeWidth="5.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const AuthShowcaseStage: React.FC = React.memo(() => {
  const [stepIdx, setStepIdx] = useState(0);
  const [isDocHidden, setIsDocHidden] = useState(
    () => typeof document !== 'undefined' && document.hidden,
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      setIsDocHidden(document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    const isTestEnv =
      typeof process !== 'undefined' &&
      (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');
    if (isTestEnv || isDocHidden) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const delay = TIMELINE_STEPS[stepIdx]?.durationMs ?? 1200;
    const timerId = window.setTimeout(() => {
      setStepIdx((prev) => (prev + 1) % TIMELINE_STEPS.length);
    }, delay);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [stepIdx, isDocHidden]);

  const phase = TIMELINE_STEPS[stepIdx]?.phase ?? 'candles_idle';

  const isLogoScene =
    phase === 'logo_trace' || phase === 'logo_solid' || phase === 'logo_exit';
  const isTerminalVisible =
    phase !== 'terminal_exit' &&
    phase !== 'logo_trace' &&
    phase !== 'logo_solid' &&
    phase !== 'logo_exit';
  const isAreaMode = phase === 'area_active' || phase === 'area_showcase';
  const isDropdownOpen = phase === 'dropdown_open' || phase === 'area_active';
  const isAiPanelOpen = phase === 'ai_split_open' || phase === 'ai_levels_drawn';
  const areAiLevelsVisible = phase === 'ai_levels_drawn';
  const cursor = CURSOR_WAYPOINTS[phase];

  // Precompute crisp SVG plot geometry for 60 candles + matching Area curve
  const chartGeometry = useMemo(() => {
    const plotW = 420;
    const plotH = 210;
    const minP = 80950;
    const maxP = 84950;
    const padX = 12;
    const usableW = plotW - padX * 2;
    const stepX = usableW / SHOWCASE_CANDLES.length;
    const priceToY = (p: number) =>
      12 + ((maxP - p) / (maxP - minP)) * (plotH - 34);

    const bars = SHOWCASE_CANDLES.map((c, idx) => {
      const x = padX + idx * stepX + stepX * 0.5;
      const yH = priceToY(c.h);
      const yL = priceToY(c.l);
      const yO = priceToY(c.o);
      const yC = priceToY(c.c);
      const bodyTop = Math.min(yO, yC);
      const bodyH = Math.max(1.8, Math.abs(yO - yC));
      const bull = c.c >= c.o;
      const volH = Math.max(3, c.v * 44);
      return {
        idx,
        x: Number(x.toFixed(2)),
        yH: Number(yH.toFixed(2)),
        yL: Number(yL.toFixed(2)),
        bodyTop: Number(bodyTop.toFixed(2)),
        bodyH: Number(bodyH.toFixed(2)),
        bull,
        volH: Number(volH.toFixed(2)),
        yClose: Number(yC.toFixed(2)),
      };
    });

    const linePath = bars
      .map((b, i) => `${i === 0 ? 'M' : 'L'} ${b.x} ${b.yClose}`)
      .join(' ');
    const lastBar = bars[bars.length - 1];
    const firstBar = bars[0];
    const areaPath = `${linePath} L ${lastBar.x} ${plotH} L ${firstBar.x} ${plotH} Z`;

    return {
      plotW,
      plotH,
      bars,
      linePath,
      areaPath,
      lastPriceY: priceToY(83300.4),
      resY: priceToY(84520),
      mpY: priceToY(83100),
      supY: priceToY(81540),
    };
  }, []);

  return (
    <aside
      className={`auth-hero-pane ${isLogoScene ? 'logo-focus' : ''}`}
      data-testid="auth-showcase-stage"
      data-phase={phase}
      aria-hidden="true"
    >
      {/* Ambient Deep-Space Cosmic Glow & Starfield */}
      <div className="auth-cosmic-glow" />
      <div className="auth-cosmic-stars">
        {COSMIC_STARS.map((star) => (
          <span
            key={star.id}
            className="auth-cosmic-star"
            style={{
              left: `${star.left}%`,
              top: `${star.top}%`,
              width: `${star.size}px`,
              height: `${star.size}px`,
              opacity: star.opacity,
              animationDelay: `${star.delay}s`,
              animationDuration: `${star.duration}s`,
            }}
          />
        ))}
      </div>

      {/* Top Centered Hero Headline */}
      <div className="auth-hero-copy">
        <h2 className="auth-hero-headline">
          See the market
          <br />
          clearly.
        </h2>
        <p className="auth-hero-desc">
          Insiderview, our next-generation charting platform, with Gemini AI &amp;
          Custom Script built in. <strong>Free to start.</strong>
        </p>
      </div>

      {/* Center Animated Product Showcase & Neon Logo Reveal Stage */}
      <div className="auth-showcase-stage-wrap">
        {/* Layer A: Miniature Live Insiderview Terminal Window */}
        <div
          className={`auth-mini-terminal ${isTerminalVisible ? 'visible' : 'hidden'}`}
          data-testid="auth-mini-terminal"
        >
          {/* Mini Chrome Bar */}
          <div className="auth-mini-topbar">
            <div className="auth-mini-topbar-left">
              <span className="auth-mini-brand-dot">
                <Activity size={10} strokeWidth={2.6} />
              </span>
              <span className="auth-mini-brand-label">Insiderview</span>
              <span className="auth-mini-sep">/</span>
              <span
                className={`auth-mini-ai-chip ${isAiPanelOpen || phase === 'ai_approach' ? 'active' : ''}`}
              >
                <Sparkles size={9} />
                <span>Gemini AI</span>
              </span>
            </div>
            <div className="auth-mini-topbar-right">
              <span className="auth-mini-status-dot" />
              <span>LIVE WS</span>
            </div>
          </div>

          {/* Mini Body: Optional Sliding Gemini AI Split Panel + Chart Area */}
          <div className="auth-mini-body">
            {/* Sliding Gemini AI Left/Split Panel (Scene 3) */}
            <div className={`auth-mini-ai-drawer ${isAiPanelOpen ? 'open' : ''}`}>
              <div className="auth-mini-ai-inner">
                <div className="auth-mini-ai-emblem">
                  <Activity size={13} color="#F8FAFC" strokeWidth={2.5} />
                </div>
                <div className="auth-mini-ai-heading">
                  What are we
                  <br />
                  working on?
                </div>
                <div className={`auth-mini-ai-composer ${areAiLevelsVisible ? 'active' : ''}`}>
                  <div className="auth-mini-ai-prompt-text">
                    {areAiLevelsVisible
                      ? 'Mark key levels on this chart'
                      : 'Try: Mark key levels & OI walls'}
                  </div>
                  <div className="auth-mini-ai-composer-bar">
                    <span className="auth-mini-ai-plus">
                      <Plus size={8} />
                    </span>
                    <span className="auth-mini-ai-send">
                      <Sparkles size={8} />
                    </span>
                  </div>
                </div>
                <div className="auth-mini-ai-pills">
                  <span className={areAiLevelsVisible ? 'lit' : ''}>✦ Key Levels</span>
                  <span>✦ Indicator</span>
                  <span>✦ Strategy</span>
                  <span>✦ Journal</span>
                </div>
                <div className="auth-mini-ai-note">
                  Gemini AI · Not financial advice.
                </div>
              </div>
            </div>

            {/* Mini Chart Workspace */}
            <div className="auth-mini-chart-shell">
              {/* Mini Toolbar Row */}
              <div className="auth-mini-toolbar">
                <div className="auth-mini-toolbar-group">
                  <span className="auth-mini-sym">
                    <Search size={8.5} />
                    BTCUSDT
                  </span>
                  <span className="auth-mini-tf">15m</span>
                  <span
                    className={`auth-mini-tool-icon ${isDropdownOpen || phase === 'candles_idle' ? 'active' : ''}`}
                  >
                    {isAreaMode ? <TrendingUp size={10} /> : <CandlestickChart size={10} />}
                  </span>
                  <span className="auth-mini-tool-text">
                    <BarChart2 size={9} /> Indicators
                  </span>
                  <span className="auth-mini-tool-text">
                    <Play size={8} /> Replay
                  </span>
                </div>
                <span className="auth-mini-workspace-pill">Workspaces ▾</span>
              </div>

              {/* Mini Canvas Row: Left Drawing Rail + Plot + Right Dock Rail */}
              <div className="auth-mini-canvas-row">
                {/* Left Mini Drawing Bar */}
                <div className="auth-mini-left-rail">
                  <Crosshair size={9} className="lit" />
                  <TrendingUp size={9} />
                  <span className="mini-rail-glyph">F</span>
                  <span className="mini-rail-glyph">T</span>
                  <span className="mini-rail-glyph">⊞</span>
                  <span className="mini-rail-glyph">⌖</span>
                </div>

                {/* Main Plot Surface */}
                <div className="auth-mini-plot">
                  {/* OHLC Legend Strip */}
                  <div className="auth-mini-ohlc">
                    <span className="auth-mini-coin-badge">B</span>
                    <span className="auth-mini-ohlc-sym">BTCUSDT</span>
                    <span className="auth-mini-ohlc-sub">BINANCE · 15m</span>
                    <span className="auth-mini-ohlc-val neg">
                      O 83,420 H 83,554 L 83,222 C 83,300.40
                    </span>
                  </div>

                  {/* Chart Type Popover Dropdown (Scene 1) */}
                  <div className={`auth-mini-dropdown ${isDropdownOpen ? 'open' : ''}`}>
                    {CHART_TYPE_ITEMS.map((item) => {
                      const active = isAreaMode ? item.id === 'area' : item.id === 'candles';
                      const hovered = phase === 'dropdown_open' && item.id === 'area';
                      return (
                        <div
                          key={item.id}
                          className={`auth-mini-dropdown-row ${active ? 'active' : ''} ${hovered ? 'hovered' : ''}`}
                        >
                          <span className="auth-mini-dropdown-dot" />
                          <span>{item.label}</span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Vector Candlestick + Area + Volume SVG */}
                  <svg
                    className="auth-mini-chart-svg"
                    viewBox={`0 0 ${chartGeometry.plotW} ${chartGeometry.plotH}`}
                    preserveAspectRatio="none"
                  >
                    <defs>
                      <linearGradient id="authShowcaseAreaGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#2563EB" stopOpacity="0.48" />
                        <stop offset="65%" stopColor="#1D4ED8" stopOpacity="0.16" />
                        <stop offset="100%" stopColor="#0B1224" stopOpacity="0" />
                      </linearGradient>
                    </defs>

                    {/* Subtle Grid */}
                    {[34, 72, 110, 148, 184].map((gy) => (
                      <line
                        key={gy}
                        x1="0"
                        y1={gy}
                        x2={chartGeometry.plotW}
                        y2={gy}
                        stroke="rgba(148, 163, 184, 0.065)"
                        strokeWidth="1"
                      />
                    ))}
                    {[84, 168, 252, 336].map((gx) => (
                      <line
                        key={gx}
                        x1={gx}
                        y1="0"
                        x2={gx}
                        y2={chartGeometry.plotH}
                        stroke="rgba(148, 163, 184, 0.05)"
                        strokeWidth="1"
                      />
                    ))}

                    {/* Subtle Watermark */}
                    <text
                      x={chartGeometry.plotW / 2}
                      y={chartGeometry.plotH * 0.56}
                      textAnchor="middle"
                      fill="rgba(148, 163, 184, 0.06)"
                      fontSize="24"
                      fontWeight="700"
                      letterSpacing="2"
                    >
                      BTCUSDT · 15m
                    </text>

                    {/* Bottom Volume Histogram */}
                    <g opacity="0.58">
                      {chartGeometry.bars.map((b) => (
                        <rect
                          key={`v-${b.idx}`}
                          x={b.x - 2}
                          y={chartGeometry.plotH - b.volH}
                          width="3.6"
                          height={b.volH}
                          fill={b.bull ? '#089981' : '#F23645'}
                        />
                      ))}
                    </g>

                    {/* Candlesticks Layer (smoothly crossfades out in Area mode) */}
                    <g
                      className={`auth-mini-series-layer ${isAreaMode ? 'fade-out' : 'fade-in'}`}
                    >
                      {chartGeometry.bars.map((b) => {
                        const col = b.bull ? '#089981' : '#F23645';
                        return (
                          <g key={`c-${b.idx}`}>
                            <line
                              x1={b.x}
                              y1={b.yH}
                              x2={b.x}
                              y2={b.yL}
                              stroke={col}
                              strokeWidth="1"
                            />
                            <rect
                              x={b.x - 2.1}
                              y={b.bodyTop}
                              width="4.2"
                              height={b.bodyH}
                              rx="0.5"
                              fill={col}
                            />
                          </g>
                        );
                      })}
                    </g>

                    {/* Glowing Blue Area Chart Layer (Scene 1 morph!) */}
                    <g
                      className={`auth-mini-series-layer ${isAreaMode ? 'fade-in' : 'fade-out'}`}
                    >
                      <path d={chartGeometry.areaPath} fill="url(#authShowcaseAreaGrad)" />
                      <path
                        d={chartGeometry.linePath}
                        fill="none"
                        stroke="#3B82F6"
                        strokeWidth="2"
                        strokeLinejoin="round"
                      />
                    </g>

                    {/* Live Price Dashed Line */}
                    <line
                      x1="0"
                      y1={chartGeometry.lastPriceY}
                      x2={chartGeometry.plotW}
                      y2={chartGeometry.lastPriceY}
                      stroke="#F23645"
                      strokeOpacity="0.6"
                      strokeWidth="1"
                      strokeDasharray="2 3"
                    />

                    {/* AI Key Levels Dashed Lines (Scene 3 — badges rendered as crisp unstretched HTML pills) */}
                    <g
                      className={`auth-mini-levels-layer ${areAiLevelsVisible ? 'visible' : ''}`}
                    >
                      <line
                        x1="0"
                        y1={chartGeometry.resY}
                        x2={chartGeometry.plotW}
                        y2={chartGeometry.resY}
                        stroke="#F23645"
                        strokeWidth="1.25"
                        strokeDasharray="5 4"
                      />
                      <line
                        x1="0"
                        y1={chartGeometry.supY}
                        x2={chartGeometry.plotW}
                        y2={chartGeometry.supY}
                        stroke="#10B981"
                        strokeWidth="1.25"
                        strokeDasharray="5 4"
                      />
                    </g>
                  </svg>

                  {/* Crisp Unstretched HTML Key-Level Pills (Scene 3) */}
                  <div
                    className={`auth-mini-level-pill res ${areAiLevelsVisible ? 'visible' : ''}`}
                    style={{ top: `${(chartGeometry.resY / chartGeometry.plotH) * 100}%` }}
                  >
                    OI RESISTANCE · $84,520
                  </div>
                  <div
                    className={`auth-mini-level-pill sup ${areAiLevelsVisible ? 'visible' : ''}`}
                    style={{ top: `${(chartGeometry.supY / chartGeometry.plotH) * 100}%` }}
                  >
                    OI SUPPORT · $81,540
                  </div>

                  {/* Right Price Scale Column */}
                  <div className="auth-mini-price-axis">
                    <span>84500.00</span>
                    <span>84000.00</span>
                    <span className="auth-mini-live-pill">83300.40</span>
                    <span>83000.00</span>
                    <span>82000.00</span>
                    <span>81500.00</span>
                  </div>
                </div>

                {/* Right Mini Vertical Rail (matches Insiderview Right Rail!) */}
                <div className="auth-mini-right-rail">
                  <List size={9} />
                  <Bell size={9} />
                  <Layers size={9} />
                  <ListTree size={9} />
                  <Code2 size={9} />
                  <Sparkles size={9} className={isAiPanelOpen ? 'lit-ai' : ''} />
                </div>
              </div>

              {/* Bottom Mini Time Range Strip */}
              <div className="auth-mini-bottom-bar">
                <div className="auth-mini-ranges">
                  <span>1D</span>
                  <span>5D</span>
                  <span className="active">1M</span>
                  <span>3M</span>
                  <span>6M</span>
                  <span>YTD</span>
                  <span>1Y</span>
                  <span>2Y</span>
                </div>
                <span className="auth-mini-clock">UTC · LIVE</span>
              </div>
            </div>
          </div>

          {/* Animated Glowing AI Cursor + Floating Badge Pill */}
          <div
            className={`auth-demo-cursor ${cursor.visible ? 'visible' : ''} ${cursor.clicking ? 'clicking' : ''}`}
            style={{
              left: `${cursor.x}%`,
              top: `${cursor.y}%`,
            }}
          >
            <span className="auth-demo-cursor-ripple" />
            <MousePointer2
              size={15}
              className="auth-demo-cursor-arrow"
              fill="#F8FAFC"
              color="#0B0E16"
              strokeWidth={1.7}
            />
            <span className="auth-demo-cursor-pill">{cursor.badge}</span>
          </div>
        </div>

        {/* Layer B: Scene 2 — Neon Laser Path-Tracing Insiderview Logo -> Crisp Solid White Emblem */}
        <div
          className={`auth-logo-reveal-stage ${
            phase === 'logo_trace'
              ? 'tracing'
              : phase === 'logo_solid'
                ? 'solid'
                : phase === 'logo_exit'
                  ? 'exiting'
                  : 'idle'
          }`}
          data-testid="auth-logo-reveal-stage"
        >
          <div className="auth-logo-halo" />
          <svg
            className="auth-logo-reveal-svg"
            viewBox="0 0 240 240"
            fill="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="authNeonLogoGrad" x1="15%" y1="10%" x2="88%" y2="92%">
                <stop offset="0%" stopColor="#38BDF8" />
                <stop offset="50%" stopColor="#6366F1" />
                <stop offset="100%" stopColor="#C084FC" />
              </linearGradient>
              <filter id="authNeonGlow" x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="4.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Phase 2A: Neon Laser Wireframe Outline + Glowing Edge Pulse */}
            <g className="auth-logo-wireframe" filter="url(#authNeonGlow)">
              <rect
                className="auth-logo-trace-box"
                x="32"
                y="32"
                width="176"
                height="176"
                rx="40"
                stroke="url(#authNeonLogoGrad)"
                strokeWidth="2.4"
                pathLength={100}
              />
              <path
                className="auth-logo-trace-pulse"
                d="M52 126h28l18-52 31 88 21-54 14 18h24"
                stroke="url(#authNeonLogoGrad)"
                strokeWidth="4.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                pathLength={100}
              />
              {/* Bright traveling cyan/violet laser spark orbs */}
              <rect
                className="auth-logo-spark-box"
                x="32"
                y="32"
                width="176"
                height="176"
                rx="40"
                stroke="#E0F2FE"
                strokeWidth="4"
                strokeLinecap="round"
                pathLength={100}
              />
              <path
                className="auth-logo-spark-pulse"
                d="M52 126h28l18-52 31 88 21-54 14 18h24"
                stroke="#F5D0FE"
                strokeWidth="5.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                pathLength={100}
              />
            </g>

            {/* Phase 2B: Solid Crisp Pure-White Luxury Brand Reveal */}
            <g className="auth-logo-solid-mark">
              <rect x="32" y="32" width="176" height="176" rx="40" fill="#FFFFFF" />
              <path
                d="M52 126h28l18-52 31 88 21-54 14 18h24"
                stroke="#05060A"
                strokeWidth="15"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          </svg>
        </div>
      </div>

      {/* Subtle Bottom Indicator Strip (3-scene progress pills) */}
      <div className="auth-showcase-dots">
        <span className={`auth-showcase-dot ${!isLogoScene && !isAiPanelOpen ? 'active' : ''}`} />
        <span className={`auth-showcase-dot ${isLogoScene ? 'active' : ''}`} />
        <span className={`auth-showcase-dot ${isAiPanelOpen ? 'active' : ''}`} />
      </div>
    </aside>
  );
});
