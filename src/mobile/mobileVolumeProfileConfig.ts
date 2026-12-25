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
  /** Lightweight Mobile Footprint (Auto-LOD Bid × Ask Ladder, POC & Bar Delta) */
  footprint: boolean;
  /** ATAS Orderflow Trio: Unmitigated High Volume Node horizontal zones */
  hvnProfile?: boolean;
  /** ATAS Orderflow Trio: Unmitigated Stacked Imbalance rays (5x | 29) */
  imbalanceLevels?: boolean;
  /** ATAS Orderflow Trio: Glowing wick-anchored Heavy Absorption circles */
  heavyAbsorption?: boolean;
}

export const DEFAULT_MOBILE_VP_CONFIG: MobileVolumeProfileConfig = {
  vrvp: false,
  svp: false,
  pvp: false,
  vdp: false,
  developingLevels: false,
  tpo: false,
  footprint: false,
  hvnProfile: false,
  imbalanceLevels: false,
  heavyAbsorption: false,
};
