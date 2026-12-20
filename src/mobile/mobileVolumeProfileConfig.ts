export interface MobileVolumeProfileConfig {
  /** Visible Range Volume Profile (VRVP) synced to visible chart range & exact price coordinates */
  vrvp: boolean;
  /** Session Volume Profile (SVP) — per trading day histogram synced to session X & price Y */
  svp: boolean;
  /** Periodic Volume Profile (PVP) — weekly multi-session histogram synced to chart */
  pvp: boolean;
  /** Visible Range Delta Profile (VDP) — net Buy/Sell delta histogram synced to chart */
  vdp: boolean;
  /** Dynamic Levels — Developing POC / VAH / VAL curves per session */
  developingLevels: boolean;
  /** Market Profile (TPO Distribution + IB + POC + VA) */
  tpo: boolean;
  /** Institutional Volume Bubbles (Big Trades & Whale Prints with Split Buy/Sell Delta Ring) */
  volumeBubbles: boolean;
  /** Lightweight Mobile Footprint (Auto-LOD Bid × Ask Ladder, POC & Bar Delta) */
  footprint: boolean;
}

export const DEFAULT_MOBILE_VP_CONFIG: MobileVolumeProfileConfig = {
  vrvp: false,
  svp: false,
  pvp: false,
  vdp: false,
  developingLevels: false,
  tpo: false,
  volumeBubbles: false,
  footprint: false,
};
