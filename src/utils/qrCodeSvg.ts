/**
 * Self-contained ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1-6).
 * Zero external dependencies and zero network calls — generates crisp SVG path data
 * scannable by any iOS / Android camera app (up to 106 UTF-8 bytes).
 */

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  blocks: number;
  ecPerBlock: number;
  alignmentCenters: number[];
}

// ISO/IEC 18004 Table 9 (ECC Level M) & Table E.1 (Alignment Pattern Centers)
const QR_LEVEL_M_SPECS: QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, blocks: 1, ecPerBlock: 10, alignmentCenters: [] },
  { version: 2, size: 25, dataCodewords: 28, blocks: 1, ecPerBlock: 16, alignmentCenters: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, blocks: 1, ecPerBlock: 26, alignmentCenters: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, blocks: 2, ecPerBlock: 18, alignmentCenters: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, blocks: 2, ecPerBlock: 24, alignmentCenters: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, blocks: 4, ecPerBlock: 16, alignmentCenters: [6, 34] },
];

// GF(256) tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// BCH(15, 5) format bits for ECC Level M (00) + mask (0..7)
function computeFormatBitsLevelM(mask: number): number {
  const data = mask & 0x7; // Level M prefix bits are 00
  let rem = data << 10;
  const poly = 0x537;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= poly << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function scorePenalty(modules: boolean[][]): number {
  const n = modules.length;
  let penalty = 0;

  // Rule 1: Adjacent modules in row/col in same color
  for (let r = 0; r < n; r += 1) {
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (modules[r][c] === modules[r][c - 1]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < n; c += 1) {
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (modules[r][c] === modules[r - 1][c]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: Dark/light ratio balance
  let dark = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (modules[r][c]) dark += 1;
    }
  }
  const pct = (dark * 100) / (n * n);
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return penalty;
}

export interface QrCodeMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

export function encodeQrMatrix(text: string): QrCodeMatrix {
  const bytes = new TextEncoder().encode(text);
  // Byte mode overhead is 4 (mode) + 8 (len) = 12 bits => 2 bytes overhead
  const spec = QR_LEVEL_M_SPECS.find((s) => bytes.length <= s.dataCodewords - 2);
  if (!spec) {
    throw new Error(`QR payload too long (${bytes.length} bytes, max 106 bytes).`);
  }

  // 1. Build bit stream -> data codewords
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >> i) & 1);
    }
  };
  pushBits(0b0100, 4); // Byte mode indicator
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < termLen; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(spec.dataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j += 1) v = (v << 1) | bits[i + j];
    dataWords[byteIdx++] = v;
  }
  let padToggle = 0;
  while (byteIdx < spec.dataCodewords) {
    dataWords[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  // 2. Split into blocks, compute Reed-Solomon ECC, and interleave
  const dataPerBlock = spec.dataCodewords / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b += 1) {
    const slice = dataWords.slice(b * dataPerBlock, (b + 1) * dataPerBlock);
    dataBlocks.push(slice);
    ecBlocks.push(computeRsRemainder(slice, spec.ecPerBlock));
  }

  const finalCodewords: number[] = [];
  for (let i = 0; i < dataPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) finalCodewords.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) finalCodewords.push(ecBlocks[b][i]);
  }

  // 3. Place function patterns on matrix
  const n = spec.size;
  const baseModules: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const isFunction: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    baseModules[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Finder patterns + 1-module white separator
  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (isBorder || isCenter));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  // Alignment patterns (skipping corners occupied by finders)
  for (const rCenter of spec.alignmentCenters) {
    for (const cCenter of spec.alignmentCenters) {
      if (isFunction[rCenter][cCenter]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(rCenter + dr, cCenter + dc, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Reserve format info cells + always-dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = n - 8; i < n; i += 1) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  setFn(n - 8, 8, true); // Dark module

  // 4. Zigzag data bit placement
  const codewordBits: boolean[] = [];
  for (const cw of finalCodewords) {
    for (let bit = 7; bit >= 0; bit -= 1) {
      codewordBits.push(((cw >> bit) & 1) === 1);
    }
  }

  let bitPos = 0;
  let goingUp = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1; // Skip vertical timing column
    for (let step = 0; step < n; step += 1) {
      const row = goingUp ? n - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const c = col - offset;
        if (!isFunction[row][c]) {
          baseModules[row][c] = bitPos < codewordBits.length ? codewordBits[bitPos++] : false;
        }
      }
    }
    goingUp = !goingUp;
  }

  // 5. Evaluate all 8 masks and choose lowest penalty
  const placeFormatInfo = (grid: boolean[][], mask: number) => {
    const fmt = computeFormatBitsLevelM(mask);
    const bitAt = (idx: number) => ((fmt >> idx) & 1) === 1;

    const topLeftCols = [0, 1, 2, 3, 4, 5, 7, 8];
    for (let i = 0; i < 8; i += 1) grid[8][topLeftCols[i]] = bitAt(14 - i);

    const topLeftRows = [7, 5, 4, 3, 2, 1, 0];
    for (let i = 0; i < 7; i += 1) grid[topLeftRows[i]][8] = bitAt(6 - i);

    for (let i = 0; i < 7; i += 1) grid[n - 1 - i][8] = bitAt(14 - i);
    grid[n - 8][8] = true; // Dark module
    for (let i = 0; i < 8; i += 1) grid[8][n - 8 + i] = bitAt(7 - i);
  };

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestGrid: boolean[][] = baseModules;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = baseModules.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : maskBit(mask, r, c) ? !val : val)),
    );
    placeFormatInfo(candidate, mask);
    const score = scorePenalty(candidate);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  void bestMask;
  return { version: spec.version, size: n, modules: bestGrid };
}

/**
 * Generates an SVG `<path>` `d` attribute string and viewBox dimension (with 4-module quiet zone).
 */
export function buildQrSvgPath(
  text: string,
  quietZone = 4,
): { viewBoxSize: number; pathD: string; version: number; moduleCount: number } {
  const { version, size, modules } = encodeQrMatrix(text);
  const parts: string[] = [];
  for (let r = 0; r < size; r += 1) {
    const row = modules[r];
    let c = 0;
    while (c < size) {
      if (!row[c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < size && row[c]) c += 1;
      const runWidth = c - start;
      parts.push(`M${start + quietZone},${r + quietZone}h${runWidth}v1h-${runWidth}z`);
    }
  }
  return {
    viewBoxSize: size + quietZone * 2,
    pathD: parts.join(''),
    version,
    moduleCount: size,
  };
}
