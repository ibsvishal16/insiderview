import React from 'react';
import type { ChartSettings, Instrument } from '../../../types/market';
import type {
  PlotBounds,
  OptionsLevelsData,
  RenderedOiLevels,
  RenderedGexLevels,
} from './drawingRenderTypes';

export interface ChartOptionsLevelsSvgGroupProps {
  chartSettings: ChartSettings;
  plotBounds: PlotBounds;
  optionsLevelsData: OptionsLevelsData | null;
  renderedOiLevels: RenderedOiLevels | null;
  renderedGexLevels: RenderedGexLevels | null;
  activeInstrument: Instrument | undefined;
}

export const ChartOptionsLevelsSvgGroup: React.FC<ChartOptionsLevelsSvgGroupProps> = ({
  chartSettings,
  plotBounds,
  optionsLevelsData,
  renderedOiLevels,
  renderedGexLevels,
  activeInstrument,
}) => (
  <>
            {/* Live Horizontal OI Support & Resistance Levels (Call & Put Walls) */}
            {chartSettings.showOiLevels && renderedOiLevels && (
              <g data-testid="chart-oi-levels-overlay">
                {renderedOiLevels.status === 'UNAVAILABLE' && (
                  <g data-testid="options-chain-unavailable-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 200)}
                      y={12}
                      width={400}
                      height={24}
                      rx={4}
                      fill="#18181B"
                      fillOpacity={0.92}
                      stroke="#71717A"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#A1A1AA"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      Options chain unavailable for this underlying from the configured provider.
                    </text>
                  </g>
                )}

                {renderedOiLevels.status === 'STALE' && (
                  <g data-testid="options-chain-stale-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 160)}
                      y={12}
                      width={320}
                      height={24}
                      rx={4}
                      fill="#1C1813"
                      fillOpacity={0.92}
                      stroke="#EAB308"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FACC15"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      Options chain is stale. Levels are hidden.
                    </text>
                  </g>
                )}

                {/* DEF-OI-02: Mismatch / Invalid Banner */}
                {renderedOiLevels.status === 'INVALID' && (
                  <g data-testid="options-chain-invalid-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 200)}
                      y={12}
                      width={400}
                      height={24}
                      rx={4}
                      fill="#2A1215"
                      fillOpacity={0.92}
                      stroke="#EF4444"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FCA5A5"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      {renderedOiLevels.statusReason || 'Options chain data mismatch rejected.'}
                    </text>
                  </g>
                )}

                {/* Delayed OI Status Badge */}
                {(optionsLevelsData?.oiStatus === 'DELAYED' || renderedOiLevels.status === 'DELAYED') && (
                  <g data-testid="options-chain-delayed-badge">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 150)}
                      y={12}
                      width={300}
                      height={22}
                      rx={4}
                      fill="#1C1813"
                      fillOpacity={0.92}
                      stroke="#F59E0B"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={23}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FBBF24"
                      fontSize={10.5}
                      fontWeight={600}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      {`${optionsLevelsData?.provider || 'COINDCX'} · OI DELAYED (${optionsLevelsData?.oiDelayHours || 8}H) · GEX MODELLED`}
                    </text>
                  </g>
                )}

                {/* 1. OI Resistance (Call Wall) */}
                {renderedOiLevels.status !== 'UNAVAILABLE' && renderedOiLevels.status !== 'STALE' && renderedOiLevels.status !== 'INVALID' && renderedOiLevels.callWall.visible && renderedOiLevels.callWall.y !== null && (
                  <g data-testid="chart-oi-resistance-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedOiLevels.callWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedOiLevels.callWall.y}
                      stroke="#F23645"
                      strokeWidth={1.8}
                      strokeDasharray="6 4"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const isDelayed = optionsLevelsData?.oiStatus === 'DELAYED' || renderedOiLevels.status === 'DELAYED';
                      const delayTag = isDelayed ? ` (DELAYED ${optionsLevelsData?.oiDelayHours || 8}H)` : '';
                      const label = `OI RESISTANCE${delayTag}: $${Number(renderedOiLevels.callWall.strike || 0).toLocaleString()} (${Number(renderedOiLevels.callWall.oi || 0).toFixed(0)} ${renderedOiLevels.underlying})`;
                      const badgeW = Math.max(140, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedOiLevels.callWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#1A1318"
                            fillOpacity={0.94}
                            stroke="#F23645"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#F23645"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 2. OI Support (Put Wall) */}
                {renderedOiLevels.status !== 'UNAVAILABLE' && renderedOiLevels.status !== 'STALE' && renderedOiLevels.status !== 'INVALID' && renderedOiLevels.putWall.visible && renderedOiLevels.putWall.y !== null && (
                  <g data-testid="chart-oi-support-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedOiLevels.putWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedOiLevels.putWall.y}
                      stroke="#089981"
                      strokeWidth={1.8}
                      strokeDasharray="6 4"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const isDelayed = optionsLevelsData?.oiStatus === 'DELAYED' || renderedOiLevels.status === 'DELAYED';
                      const delayTag = isDelayed ? ` (DELAYED ${optionsLevelsData?.oiDelayHours || 8}H)` : '';
                      const label = `OI SUPPORT${delayTag}: $${Number(renderedOiLevels.putWall.strike || 0).toLocaleString()} (${Number(renderedOiLevels.putWall.oi || 0).toFixed(0)} ${renderedOiLevels.underlying})`;
                      const badgeW = Math.max(140, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedOiLevels.putWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#101B1A"
                            fillOpacity={0.94}
                            stroke="#089981"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#089981"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 3. Max Pain Level */}
                {renderedOiLevels.status !== 'UNAVAILABLE' && renderedOiLevels.status !== 'STALE' && renderedOiLevels.status !== 'INVALID' && renderedOiLevels.maxPain.visible && renderedOiLevels.maxPain.y !== null && (
                  <g data-testid="chart-oi-maxpain-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedOiLevels.maxPain.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedOiLevels.maxPain.y}
                      stroke="#F59E0B"
                      strokeWidth={1.2}
                      strokeDasharray="4 4"
                      strokeOpacity={0.75}
                    />
                    {(() => {
                      const label = `MAX PAIN: $${renderedOiLevels.maxPain.strike.toLocaleString()}`;
                      const badgeW = Math.max(100, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedOiLevels.maxPain.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 10}
                            width={badgeW}
                            height={20}
                            rx={4}
                            fill="#1B1A14"
                            fillOpacity={0.92}
                            stroke="#F59E0B"
                            strokeWidth={1.2}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#F59E0B"
                            fontSize={10}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}
              </g>
            )}
            {/* Live Horizontal GEX Levels (Gamma Flip, Call Gamma Wall, Put Gamma Wall) */}
            {chartSettings.showGexLevels && renderedGexLevels && (
              <g data-testid="chart-gex-levels-overlay">
                {!chartSettings.showOiLevels && renderedGexLevels.status === 'UNAVAILABLE' && (
                  <g data-testid="options-chain-unavailable-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 200)}
                      y={12}
                      width={400}
                      height={24}
                      rx={4}
                      fill="#18181B"
                      fillOpacity={0.92}
                      stroke="#71717A"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#A1A1AA"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      Options chain unavailable for this underlying from the configured provider.
                    </text>
                  </g>
                )}

                {/* 1. Zero Gamma Flip Level */}
                {renderedGexLevels.status !== 'UNAVAILABLE' && renderedGexLevels.status !== 'STALE' && renderedGexLevels.status !== 'INVALID' && renderedGexLevels.gammaFlip.visible && renderedGexLevels.gammaFlip.y !== null && (
                  <g data-testid="chart-gex-gamma-flip-level">
                    <line
                      x1={0}
                      y1={renderedGexLevels.gammaFlip.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedGexLevels.gammaFlip.y}
                      stroke="#00E5FF"
                      strokeWidth={2}
                      strokeDasharray="8 4"
                      strokeOpacity={0.92}
                    />
                    {(() => {
                      const gexCur =
                        optionsLevelsData?.provider === 'NSE' || optionsLevelsData?.provider === 'FYERS' || activeInstrument?.dataProvider === 'NSE' || activeInstrument?.dataProvider === 'FYERS' ? '₹' : '$';
                      const label = `ESTIMATED GAMMA FLIP: ${gexCur}${renderedGexLevels.gammaFlip.strike.toLocaleString()} (Zero GEX)`;
                      const badgeW = Math.max(140, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedGexLevels.gammaFlip.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#0A1D24"
                            fillOpacity={0.95}
                            stroke="#00E5FF"
                            strokeWidth={1.4}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#00E5FF"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 2. Call Gamma Wall (+GEX Ceiling) */}
                {renderedGexLevels.status !== 'UNAVAILABLE' && renderedGexLevels.status !== 'STALE' && renderedGexLevels.status !== 'INVALID' && renderedGexLevels.callGammaWall.visible && renderedGexLevels.callGammaWall.y !== null && (
                  <g data-testid="chart-gex-call-wall-level">
                    <line
                      x1={0}
                      y1={renderedGexLevels.callGammaWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedGexLevels.callGammaWall.y}
                      stroke="#A855F7"
                      strokeWidth={1.8}
                      strokeDasharray="5 3"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const gexCur =
                        optionsLevelsData?.provider === 'NSE' || optionsLevelsData?.provider === 'FYERS' || activeInstrument?.dataProvider === 'NSE' || activeInstrument?.dataProvider === 'FYERS' ? '₹' : '$';
                      const label = `+GEX CALL WALL (MODELLED): ${gexCur}${renderedGexLevels.callGammaWall.strike.toLocaleString()}`;
                      const badgeW = Math.max(130, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedGexLevels.callGammaWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#1E1229"
                            fillOpacity={0.95}
                            stroke="#A855F7"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#C084FC"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 3. Put Gamma Wall (-GEX Floor) */}
                {renderedGexLevels.status !== 'UNAVAILABLE' && renderedGexLevels.status !== 'STALE' && renderedGexLevels.status !== 'INVALID' && renderedGexLevels.putGammaWall.visible && renderedGexLevels.putGammaWall.y !== null && (
                  <g data-testid="chart-gex-put-wall-level">
                    <line
                      x1={0}
                      y1={renderedGexLevels.putGammaWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedGexLevels.putGammaWall.y}
                      stroke="#EC4899"
                      strokeWidth={1.8}
                      strokeDasharray="5 3"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const gexCur =
                        optionsLevelsData?.provider === 'NSE' || optionsLevelsData?.provider === 'FYERS' || activeInstrument?.dataProvider === 'NSE' || activeInstrument?.dataProvider === 'FYERS' ? '₹' : '$';
                      const label = `-GEX PUT WALL (MODELLED): ${gexCur}${renderedGexLevels.putGammaWall.strike.toLocaleString()}`;
                      const badgeW = Math.max(130, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedGexLevels.putGammaWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#26101D"
                            fillOpacity={0.95}
                            stroke="#EC4899"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#F472B6"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}
              </g>
            )}
  </>
);
