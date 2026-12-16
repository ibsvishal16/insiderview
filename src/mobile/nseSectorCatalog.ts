/**
 * Official NSE F&O & Nifty 200 Stock -> Sector Classification Catalog
 * used by Mobile Institutional Delivery Scanner sector filtering.
 *
 * Stocks that belong to overlapping official NSE indices (e.g., SBIN in both
 * PSU Bank and Bank; RELIANCE in Energy and Oil & Gas) list all matching sectors
 * with their primary display sector first.
 */

export type NseSectorCode =
  | 'ALL'
  | 'BANK'
  | 'PSU_BANK'
  | 'FIN_SERV'
  | 'IT'
  | 'AUTO'
  | 'PHARMA'
  | 'FMCG'
  | 'METAL'
  | 'ENERGY'
  | 'OIL_GAS'
  | 'REALTY'
  | 'INFRA'
  | 'CAPITAL_GOODS'
  | 'CHEMICALS'
  | 'CONSUMER'
  | 'TELECOM_MEDIA'
  | 'LOGISTICS'
  | 'OTHER';

export interface NseSectorOption {
  id: NseSectorCode;
  label: string;
  shortLabel: string;
}

export const NSE_DELIVERY_SECTORS: readonly NseSectorOption[] = [
  { id: 'ALL', label: 'All Sectors', shortLabel: 'All' },
  { id: 'BANK', label: 'Nifty Bank', shortLabel: 'Bank' },
  { id: 'PSU_BANK', label: 'PSU Bank', shortLabel: 'PSU Bank' },
  { id: 'FIN_SERV', label: 'Financial Services', shortLabel: 'Fin Serv' },
  { id: 'IT', label: 'Nifty IT', shortLabel: 'IT' },
  { id: 'AUTO', label: 'Nifty Auto', shortLabel: 'Auto' },
  { id: 'PHARMA', label: 'Pharma & Healthcare', shortLabel: 'Pharma' },
  { id: 'FMCG', label: 'Nifty FMCG', shortLabel: 'FMCG' },
  { id: 'METAL', label: 'Metal & Mining', shortLabel: 'Metal' },
  { id: 'ENERGY', label: 'Energy & Power', shortLabel: 'Energy' },
  { id: 'OIL_GAS', label: 'Oil & Gas', shortLabel: 'Oil & Gas' },
  { id: 'REALTY', label: 'Nifty Realty', shortLabel: 'Realty' },
  { id: 'INFRA', label: 'Infra & Cement', shortLabel: 'Infra' },
  { id: 'CAPITAL_GOODS', label: 'Capital Goods & Defence', shortLabel: 'Cap Goods' },
  { id: 'CHEMICALS', label: 'Chemicals & Agri', shortLabel: 'Chemicals' },
  { id: 'CONSUMER', label: 'Consumer & Retail', shortLabel: 'Consumer' },
  { id: 'TELECOM_MEDIA', label: 'Telecom & Media', shortLabel: 'Telecom' },
  { id: 'LOGISTICS', label: 'Aviation & Logistics', shortLabel: 'Logistics' },
  { id: 'OTHER', label: 'Other / Diversified', shortLabel: 'Other' },
];

const SECTOR_SHORT_LABEL_MAP: Record<NseSectorCode, string> = NSE_DELIVERY_SECTORS.reduce(
  (acc, item) => {
    acc[item.id] = item.shortLabel;
    return acc;
  },
  {} as Record<NseSectorCode, string>,
);

/**
 * Symbol (uppercase NSE ticker) -> ordered list of matching NseSectorCode values.
 * Index 0 is the primary sector badge displayed on stock cards.
 */
export const NSE_STOCK_SECTORS: Readonly<Record<string, readonly NseSectorCode[]>> = {
  // Private & PSU Banks
  HDFCBANK: ['BANK', 'FIN_SERV'],
  ICICIBANK: ['BANK', 'FIN_SERV'],
  KOTAKBANK: ['BANK', 'FIN_SERV'],
  AXISBANK: ['BANK', 'FIN_SERV'],
  INDUSINDBK: ['BANK', 'FIN_SERV'],
  FEDERALBNK: ['BANK', 'FIN_SERV'],
  IDFCFIRSTB: ['BANK', 'FIN_SERV'],
  AUBANK: ['BANK', 'FIN_SERV'],
  RBLBANK: ['BANK', 'FIN_SERV'],
  BANDHANBNK: ['BANK', 'FIN_SERV'],
  YESBANK: ['BANK', 'FIN_SERV'],
  CUB: ['BANK'],
  KARURVYSYA: ['BANK'],
  SBIN: ['PSU_BANK', 'BANK', 'FIN_SERV'],
  BANKBARODA: ['PSU_BANK', 'BANK'],
  PNB: ['PSU_BANK', 'BANK'],
  CANBK: ['PSU_BANK', 'BANK'],
  UNIONBANK: ['PSU_BANK', 'BANK'],
  INDIANB: ['PSU_BANK', 'BANK'],
  BANKINDIA: ['PSU_BANK', 'BANK'],
  CENTRALBK: ['PSU_BANK', 'BANK'],
  MAHABANK: ['PSU_BANK', 'BANK'],
  IOB: ['PSU_BANK', 'BANK'],
  UCOBANK: ['PSU_BANK', 'BANK'],

  // Financial Services, NBFCs, Insurance, Exchanges & Wealth
  BAJFINANCE: ['FIN_SERV'],
  BAJAJFINSV: ['FIN_SERV'],
  JIOFIN: ['FIN_SERV'],
  SHRIRAMFIN: ['FIN_SERV'],
  CHOLAFIN: ['FIN_SERV'],
  MUTHOOTFIN: ['FIN_SERV'],
  MANAPPURAM: ['FIN_SERV'],
  PFC: ['FIN_SERV', 'ENERGY'],
  RECLTD: ['FIN_SERV', 'ENERGY'],
  IRFC: ['FIN_SERV', 'INFRA'],
  IREDA: ['FIN_SERV', 'ENERGY'],
  HUDCO: ['FIN_SERV', 'REALTY'],
  LICHSGFIN: ['FIN_SERV'],
  PNBHOUSING: ['FIN_SERV'],
  CANFINHOME: ['FIN_SERV'],
  'M&MFIN': ['FIN_SERV'],
  SBICARD: ['FIN_SERV'],
  SBILIFE: ['FIN_SERV'],
  HDFCLIFE: ['FIN_SERV'],
  ICICIGI: ['FIN_SERV'],
  ICICIPRULI: ['FIN_SERV'],
  LICI: ['FIN_SERV'],
  MFSL: ['FIN_SERV'],
  HDFCAMC: ['FIN_SERV'],
  MCX: ['FIN_SERV'],
  CDSL: ['FIN_SERV'],
  BSE: ['FIN_SERV'],
  ANGELONE: ['FIN_SERV'],
  CAMS: ['FIN_SERV'],
  KFINTECH: ['FIN_SERV'],
  '360ONE': ['FIN_SERV'],
  NUVAMA: ['FIN_SERV'],
  MOTILALOFS: ['FIN_SERV'],
  ABCAPITAL: ['FIN_SERV'],
  LTF: ['FIN_SERV'],
  POONAWALLA: ['FIN_SERV'],
  IIFL: ['FIN_SERV'],
  PEL: ['FIN_SERV'],
  PAYTM: ['FIN_SERV', 'IT'],
  POLICYBZR: ['FIN_SERV', 'IT'],
  BAJAJHLDNG: ['FIN_SERV'],
  SUNDARMFIN: ['FIN_SERV'],

  // IT & Digital Platforms
  TCS: ['IT'],
  INFY: ['IT'],
  HCLTECH: ['IT'],
  WIPRO: ['IT'],
  TECHM: ['IT'],
  LTIM: ['IT'],
  PERSISTENT: ['IT'],
  COFORGE: ['IT'],
  MPHASIS: ['IT'],
  KPITTECH: ['IT', 'AUTO'],
  TATAELXSI: ['IT', 'AUTO'],
  LTTS: ['IT'],
  OFSS: ['IT'],
  CYIENT: ['IT'],
  BSOFT: ['IT'],
  TATATECH: ['IT', 'AUTO'],
  NAUKRI: ['IT', 'CONSUMER'],
  INDIAMART: ['IT'],
  ZOMATO: ['CONSUMER', 'IT'],
  ETERNAL: ['CONSUMER', 'IT'],
  SWIGGY: ['CONSUMER', 'IT'],

  // Auto & Auto Ancillaries
  'M&M': ['AUTO'],
  MARUTI: ['AUTO'],
  TATAMOTORS: ['AUTO'],
  TMPV: ['AUTO'],
  'BAJAJ-AUTO': ['AUTO'],
  EICHERMOT: ['AUTO'],
  HEROMOTOCO: ['AUTO'],
  TVSMOTOR: ['AUTO'],
  ASHOKLEY: ['AUTO'],
  ESCORTS: ['AUTO'],
  MOTHERSON: ['AUTO'],
  SONACOMS: ['AUTO'],
  BOSCHLTD: ['AUTO'],
  BHARATFORG: ['AUTO', 'CAPITAL_GOODS'],
  BALKRISIND: ['AUTO'],
  MRF: ['AUTO'],
  APOLLOTYRE: ['AUTO'],
  EXIDEIND: ['AUTO'],
  AMARAJAMOB: ['AUTO'],
  UNOMINDA: ['AUTO'],
  TIINDIA: ['AUTO'],
  ENDURANCE: ['AUTO'],
  SCHAEFFLER: ['AUTO'],

  // Pharma & Healthcare
  SUNPHARMA: ['PHARMA'],
  CIPLA: ['PHARMA'],
  DRREDDY: ['PHARMA'],
  DIVISLAB: ['PHARMA'],
  LUPIN: ['PHARMA'],
  AUROPHARMA: ['PHARMA'],
  BIOCON: ['PHARMA'],
  TORNTPHARM: ['PHARMA'],
  ZYDUSLIFE: ['PHARMA'],
  ALKEM: ['PHARMA'],
  GLENMARK: ['PHARMA'],
  LAURUSLABS: ['PHARMA'],
  GRANULES: ['PHARMA'],
  IPCALAB: ['PHARMA'],
  MANKIND: ['PHARMA'],
  ABBOTINDIA: ['PHARMA'],
  PPLPHARMA: ['PHARMA'],
  SYNGENE: ['PHARMA'],
  APOLLOHOSP: ['PHARMA'],
  MAXHEALTH: ['PHARMA'],
  FORTIS: ['PHARMA'],
  LALPATHLAB: ['PHARMA'],
  METROPOLIS: ['PHARMA'],
  JBCHEPHARM: ['PHARMA'],
  GLAND: ['PHARMA'],

  // FMCG
  ITC: ['FMCG'],
  HINDUNILVR: ['FMCG'],
  NESTLEIND: ['FMCG'],
  BRITANNIA: ['FMCG'],
  TATACONSUM: ['FMCG'],
  DABUR: ['FMCG'],
  MARICO: ['FMCG'],
  GODREJCP: ['FMCG'],
  COLPAL: ['FMCG'],
  UBL: ['FMCG', 'CONSUMER'],
  UNITDSPR: ['FMCG', 'CONSUMER'],
  VBL: ['FMCG'],
  PATANJALI: ['FMCG'],
  EMAMILTD: ['FMCG'],
  RADICO: ['FMCG'],
  PGHH: ['FMCG'],

  // Metals & Mining
  TATASTEEL: ['METAL'],
  HINDALCO: ['METAL'],
  JSWSTEEL: ['METAL'],
  VEDL: ['METAL', 'ENERGY'],
  JINDALSTEL: ['METAL'],
  NMDC: ['METAL'],
  SAIL: ['METAL'],
  NATIONALUM: ['METAL'],
  HINDCOPPER: ['METAL'],
  HINDZINC: ['METAL'],
  APLAPOLLO: ['METAL', 'INFRA'],
  COALINDIA: ['METAL', 'ENERGY'],
  ADANIENT: ['METAL', 'INFRA'],
  JSL: ['METAL'],

  // Energy, Power & Renewables
  RELIANCE: ['OIL_GAS', 'ENERGY', 'INFRA'],
  NTPC: ['ENERGY', 'INFRA'],
  POWERGRID: ['ENERGY', 'INFRA'],
  TATAPOWER: ['ENERGY'],
  ADANIGREEN: ['ENERGY'],
  ADANIENSOL: ['ENERGY'],
  ADANIPOWER: ['ENERGY'],
  JSWENERGY: ['ENERGY'],
  TORNTPOWER: ['ENERGY'],
  NHPC: ['ENERGY'],
  SJVN: ['ENERGY'],
  CESC: ['ENERGY'],
  IEX: ['ENERGY', 'FIN_SERV'],
  INOXWIND: ['ENERGY', 'CAPITAL_GOODS'],
  SUZLON: ['ENERGY', 'CAPITAL_GOODS'],

  // Oil & Gas
  ONGC: ['OIL_GAS', 'ENERGY'],
  BPCL: ['OIL_GAS', 'ENERGY'],
  IOC: ['OIL_GAS', 'ENERGY'],
  HINDPETRO: ['OIL_GAS', 'ENERGY'],
  GAIL: ['OIL_GAS', 'ENERGY'],
  OIL: ['OIL_GAS', 'ENERGY'],
  IGL: ['OIL_GAS'],
  MGL: ['OIL_GAS'],
  GUJGASLTD: ['OIL_GAS'],
  PETRONET: ['OIL_GAS'],
  ATGL: ['OIL_GAS', 'ENERGY'],
  GSPL: ['OIL_GAS'],

  // Realty
  DLF: ['REALTY'],
  GODREJPROP: ['REALTY'],
  OBEROIRLTY: ['REALTY'],
  LODHA: ['REALTY'],
  PHOENIXLTD: ['REALTY'],
  PRESTIGE: ['REALTY'],
  BRIGADE: ['REALTY'],
  SOBHA: ['REALTY'],
  NBCC: ['REALTY', 'INFRA'],

  // Infra & Cement
  LT: ['INFRA', 'CAPITAL_GOODS'],
  ULTRACEMCO: ['INFRA'],
  GRASIM: ['INFRA', 'CHEMICALS'],
  AMBUJACEM: ['INFRA'],
  SHREECEM: ['INFRA'],
  ACC: ['INFRA'],
  DALBHARAT: ['INFRA'],
  JKCEMENT: ['INFRA'],
  RAMCOCEM: ['INFRA'],
  NCC: ['INFRA'],
  IRB: ['INFRA'],
  RVNL: ['INFRA', 'CAPITAL_GOODS'],
  KEC: ['INFRA', 'CAPITAL_GOODS'],

  // Capital Goods, Electricals, Defence & Electronics
  HAL: ['CAPITAL_GOODS'],
  BEL: ['CAPITAL_GOODS'],
  BDL: ['CAPITAL_GOODS'],
  MAZDOCK: ['CAPITAL_GOODS'],
  COCHINSHIP: ['CAPITAL_GOODS'],
  SIEMENS: ['CAPITAL_GOODS'],
  ABB: ['CAPITAL_GOODS'],
  BHEL: ['CAPITAL_GOODS', 'ENERGY'],
  CUMMINSIND: ['CAPITAL_GOODS'],
  CGPOWER: ['CAPITAL_GOODS'],
  POLYCAB: ['CAPITAL_GOODS', 'CONSUMER'],
  KEI: ['CAPITAL_GOODS'],
  HAVELLS: ['CAPITAL_GOODS', 'CONSUMER'],
  DIXON: ['CAPITAL_GOODS', 'CONSUMER'],
  AMBER: ['CAPITAL_GOODS', 'CONSUMER'],
  KAYNES: ['CAPITAL_GOODS'],
  PGEL: ['CAPITAL_GOODS', 'CONSUMER'],
  VOLTAS: ['CONSUMER', 'CAPITAL_GOODS'],
  BLUESTARCO: ['CONSUMER', 'CAPITAL_GOODS'],
  CROMPTON: ['CONSUMER', 'CAPITAL_GOODS'],
  ASTRAL: ['CAPITAL_GOODS', 'INFRA'],
  SUPREMEIND: ['CAPITAL_GOODS', 'INFRA'],
  SOLARINDS: ['CAPITAL_GOODS', 'CHEMICALS'],
  TITAGARH: ['CAPITAL_GOODS', 'INFRA'],
  THERMAX: ['CAPITAL_GOODS'],
  POWERINDIA: ['CAPITAL_GOODS'],
  AIAENG: ['CAPITAL_GOODS'],

  // Chemicals, Fertilisers & Paints
  PIDILITIND: ['CHEMICALS'],
  SRF: ['CHEMICALS'],
  PIIND: ['CHEMICALS'],
  UPL: ['CHEMICALS'],
  DEEPAKNTR: ['CHEMICALS'],
  AARTIIND: ['CHEMICALS'],
  CHAMBLFERT: ['CHEMICALS'],
  TATACHEM: ['CHEMICALS'],
  COROMANDEL: ['CHEMICALS'],
  NAVINFLUOR: ['CHEMICALS'],
  ATUL: ['CHEMICALS'],
  GNFC: ['CHEMICALS'],
  ASIANPAINT: ['CONSUMER', 'CHEMICALS'],
  BERGEPAINT: ['CONSUMER', 'CHEMICALS'],

  // Consumer Discretionary, Retail & Hotels
  TITAN: ['CONSUMER'],
  TRENT: ['CONSUMER'],
  DMART: ['CONSUMER'],
  PAGEIND: ['CONSUMER'],
  NYKAA: ['CONSUMER'],
  KALYANKJIL: ['CONSUMER'],
  INDHOTEL: ['CONSUMER'],
  JUBLFOOD: ['CONSUMER'],
  DEVYANI: ['CONSUMER'],
  ABFRL: ['CONSUMER'],
  BATAINDIA: ['CONSUMER'],
  METROBRAND: ['CONSUMER'],
  WHIRLPOOL: ['CONSUMER'],
  KALYANKJ: ['CONSUMER'],

  // Telecom & Media
  BHARTIARTL: ['TELECOM_MEDIA', 'INFRA'],
  INDUSTOWER: ['TELECOM_MEDIA', 'INFRA'],
  TATACOMM: ['TELECOM_MEDIA'],
  IDEA: ['TELECOM_MEDIA'],
  HFCL: ['TELECOM_MEDIA', 'CAPITAL_GOODS'],
  ZEEL: ['TELECOM_MEDIA'],
  PVRINOX: ['TELECOM_MEDIA', 'CONSUMER'],
  SUNTV: ['TELECOM_MEDIA'],
  NAZARA: ['TELECOM_MEDIA'],
  SAREGAMA: ['TELECOM_MEDIA'],

  // Aviation, Ports & Logistics
  INDIGO: ['LOGISTICS'],
  ADANIPORTS: ['LOGISTICS', 'INFRA'],
  IRCTC: ['LOGISTICS', 'CONSUMER'],
  CONCOR: ['LOGISTICS', 'INFRA'],
  DELHIVERY: ['LOGISTICS'],
  GMRAIRPORT: ['LOGISTICS', 'INFRA'],
  BLUEDART: ['LOGISTICS'],
};

export function getNseStockSectors(symbol: string): readonly NseSectorCode[] {
  const clean = String(symbol || '').trim().toUpperCase();
  return NSE_STOCK_SECTORS[clean] ?? [];
}

export function getNseStockPrimarySectorLabel(symbol: string): string | null {
  const sectors = getNseStockSectors(symbol);
  if (sectors.length === 0) return null;
  return SECTOR_SHORT_LABEL_MAP[sectors[0]] ?? null;
}

export function matchesNseSector(symbol: string, sectorFilter: NseSectorCode): boolean {
  if (sectorFilter === 'ALL') return true;
  const sectors = getNseStockSectors(symbol);
  if (sectorFilter === 'OTHER') return sectors.length === 0;
  return sectors.includes(sectorFilter);
}
