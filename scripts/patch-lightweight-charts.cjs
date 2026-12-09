/**
 * Custom Patch for Lightweight Charts:
 * 1. Institutional Price Scale Step Harmonization ([2.5, 2, 2] -> [2, 2.5, 2])
 * 2. Adaptive Candlestick Wick Width & Parity Symmetry
 *    - Scales wick width proportionally to candle body width (1px tight zoom, 2px medium, 3px wide at 1x DPR)
 *    - Maintains odd/even parity with candle body width for exact centering
 *    - Prevents 1px YUV420 / LCD subpixel chroma loss that turns colored wicks dark grey (#5F5F5F)
 */

const fs = require('fs');
const path = require('path');

const distDir = path.resolve(__dirname, '../node_modules/lightweight-charts/dist');
const viteDepsDir = path.resolve(__dirname, '../node_modules/.vite/deps');
const buildAssetsDir = path.resolve(__dirname, '../dist/assets');

const WICK_PATCH_MARKER = '/* iv-adaptive-wick-v3 */';
const LEGACY_WICK_PATCH_MARKERS = ['/* iv-adaptive-wick-v2 */', '/* iv-adaptive-wick */'];
const SLIM_CANDLE_MARKER = '/* iv-slim-candle-v3 */';
const LEGACY_SLIM_CANDLE_MARKERS = ['/* iv-slim-candle-v2 */', '/* iv-slim-candle */'];
const AFTER_PAINT_MARKER = '/* iv-after-paint */';

function buildAdaptiveWickExpr(barWidthExpr, dprExpr) {
  return `((__ivBw,__ivDpr)=>Math.max(1,Math.round(__ivDpr)))(${barWidthExpr},${dprExpr})`;
}

function patchAfterPaintHook(content) {
  if (content.includes(AFTER_PAINT_MARKER)) {
    return { content, modified: false };
  }

  let next = content;
  let modified = false;

  if (next.includes('_private__drawImpl')) {
    const devPaintRegex = /this\._internal_paint\(invalidateMask\);/;
    if (devPaintRegex.test(next) && next.includes('_private__element')) {
      next = next.replace(
        devPaintRegex,
        `this._internal_paint(invalidateMask);\n        ${AFTER_PAINT_MARKER}this._private__element?.__ivAfterPaint?.();`,
      );
      modified = true;
    }
    return { content: next, modified };
  }

  const chartElMatch = next.match(
    /chartElement\(\)\{return this\.[a-zA-Z0-9_$]+\.([a-zA-Z0-9_$]+)\(\)\}/,
  );
  if (chartElMatch) {
    const elMethodName = chartElMatch[1];
    const elPropMatch = next.match(
      new RegExp(`${elMethodName}\\(\\)\\{return this\\.([a-zA-Z0-9_$]+)\\}`),
    );
    const prodDrawPaintRegex = /(this\.Rm\(([a-zA-Z_$]+)\)\})([a-zA-Z0-9_$]+\()/;
    if (elPropMatch && prodDrawPaintRegex.test(next)) {
      const elProp = elPropMatch[1];
      next = next.replace(
        prodDrawPaintRegex,
        (_, fullPrefix, maskVar, nextMethod) =>
          `this.Rm(${maskVar});${AFTER_PAINT_MARKER}this.${elProp}?.__ivAfterPaint?.()}${nextMethod}`,
      );
      modified = true;
    }
  }

  return { content: next, modified };
}

function patchAdaptiveWicks(content) {
  if (content.includes(WICK_PATCH_MARKER)) {
    return { content, modified: false };
  }

  let next = content;
  let modified = false;

  // Upgrade v1/v2 adaptive wick patch in-place to v3 razor-sharp 1px hairline wicks at all zoom levels
  const matchedLegacyMarker = LEGACY_WICK_PATCH_MARKERS.find((marker) => next.includes(marker));
  if (matchedLegacyMarker) {
    next = next
      .split(matchedLegacyMarker)
      .join(WICK_PATCH_MARKER)
      .split('{const __ivBase=Math.max(1,Math.floor(__ivDpr));return __ivBw>=19*__ivBase?__ivBase*3:__ivBw>=6*__ivBase?__ivBase*2:__ivBase;}')
      .join('Math.max(1,Math.round(__ivDpr))')
      .split('{const __ivBase=Math.max(1,Math.round(__ivDpr));return __ivBw>=22*__ivBase?__ivBase*2:__ivBase;}')
      .join('Math.max(1,Math.round(__ivDpr))');
    return { content: next, modified: next !== content };
  }

  // Development & Vite-bundled ESM format (_private__drawWicks / _private__barWidth)
  if (next.includes('_private__drawWicks')) {
    const devParityRegex =
      /if \(this\._private__barWidth >= 2\) \{\s*const wickWidth = Math\.floor\(horizontalPixelRatio\);\s*if \((?:\(wickWidth % 2\) !== \(this\._private__barWidth % 2\)|wickWidth % 2 !== this\._private__barWidth % 2)\) \{\s*this\._private__barWidth--;\s*\}\s*\}/;
    const devParityMatch = next.match(devParityRegex);
    const devWickRegex =
      /let wickWidth = Math\.min\(Math\.floor\(horizontalPixelRatio\), Math\.floor\(this\._private__data\._internal_barSpacing \* horizontalPixelRatio\)\);\s*wickWidth = Math\.max\(Math\.floor\(horizontalPixelRatio\), Math\.min\(wickWidth, this\._private__barWidth\)\);/;
    const devWickMatch = next.match(devWickRegex);

    if (devParityMatch && devWickMatch) {
      const parityExpr = buildAdaptiveWickExpr('this._private__barWidth', 'horizontalPixelRatio');
      next = next.replace(
        devParityRegex,
        `${WICK_PATCH_MARKER}\n        if (this._private__barWidth >= 2) {\n            const wickWidth = ${parityExpr};\n            if ((wickWidth % 2) !== (this._private__barWidth % 2)) {\n                this._private__barWidth--;\n            }\n        }`,
      );
      next = next.replace(
        devWickRegex,
        `let wickWidth = Math.min(${parityExpr}, Math.floor(this._private__data._internal_barSpacing * horizontalPixelRatio));\n        wickWidth = Math.max(Math.max(1, Math.floor(horizontalPixelRatio)), Math.min(wickWidth, this._private__barWidth));`,
      );
      modified = true;
    }
    return { content: next, modified };
  }

  // Production minified format (this.oS = _barWidth, this.qt.ml = _barSpacing)
  const prodParityRegex =
    /this\.oS>=2\)\{Math\.floor\(([a-zA-Z_$]+)\)%2!=this\.oS%2&&this\.oS--\}/;
  const prodWickRegex =
    /let ([a-zA-Z_$]+)="",([a-zA-Z_$]+)=Math\.min\(Math\.floor\(([a-zA-Z_$]+)\),Math\.floor\(this\.qt\.ml\*\3\)\);\2=Math\.max\(Math\.floor\(\3\),Math\.min\(\2,this\.oS\)\)/;

  const prodParityMatch = next.match(prodParityRegex);
  const prodWickMatch = next.match(prodWickRegex);

  if (prodParityMatch && prodWickMatch) {
    const dprParityVar = prodParityMatch[1];
    const colorVar = prodWickMatch[1];
    const wickVar = prodWickMatch[2];
    const dprDrawVar = prodWickMatch[3];

    const parityExpr = buildAdaptiveWickExpr('this.oS', dprParityVar);
    const drawExpr = buildAdaptiveWickExpr('this.oS', dprDrawVar);

    next = next.replace(
      prodParityRegex,
      `this.oS>=2){${WICK_PATCH_MARKER}${parityExpr}%2!=this.oS%2&&this.oS--}`,
    );
    next = next.replace(
      prodWickRegex,
      `let ${colorVar}="",${wickVar}=Math.min(${drawExpr},Math.floor(this.qt.ml*${dprDrawVar}));${wickVar}=Math.max(Math.max(1,Math.floor(${dprDrawVar})),Math.min(${wickVar},this.oS))`,
    );
    modified = true;
  }

  return { content: next, modified };
}

function patchSlimCandleWidth(content) {
  if (content.includes(SLIM_CANDLE_MARKER)) {
    return { content, modified: false };
  }

  let next = content;
  let modified = false;

  // Upgrade v1/v2 slim-candle patch in-place to v3 (slightly slimmer candlestick body with clean breathing room)
  const matchedLegacySlim = LEGACY_SLIM_CANDLE_MARKERS.find((marker) => next.includes(marker));
  if (matchedLegacySlim) {
    next = next
      .split(matchedLegacySlim)
      .join(SLIM_CANDLE_MARKER)
      .split('const barSpacingSpecialCaseCoeff = 2;')
      .join('const barSpacingSpecialCaseCoeff = 3;')
      .split('const barSpacingReducingCoeff = 0.42;')
      .join('const barSpacingReducingCoeff = 0.34;')
      .split('const barSpacingReducingCoeff = 0.28;')
      .join('const barSpacingReducingCoeff = 0.34;')
      .replace(/return Math\.floor\([23]\*([a-zA-Z_$]+)\);const ([a-zA-Z_$]+)=1-\.(?:42|28)\*/g, 'return Math.floor(3*$1);const $2=1-.34*');
    return { content: next, modified: next !== content };
  }

  // Development & ESM bundles (optimalCandlestickWidth)
  const devRegex =
    /const barSpacingSpecialCaseCoeff = 3;([\s\S]{0,400}?)const barSpacingReducingCoeff = 0\.2;/;
  if (devRegex.test(next)) {
    next = next.replace(
      devRegex,
      `${SLIM_CANDLE_MARKER} const barSpacingSpecialCaseCoeff = 3;$1const barSpacingReducingCoeff = 0.34;`,
    );
    modified = true;
    return { content: next, modified };
  }

  // Production minified bundles
  const prodRegex =
    /if\(([a-zA-Z_$]+)>=2\.5&&\1<=4\)return Math\.floor\(3\*([a-zA-Z_$]+)\);const ([a-zA-Z_$]+)=1-\.2\*Math\.atan\(Math\.max\(4,\1\)-4\)\/\(\.5\*Math\.PI\)/;
  if (prodRegex.test(next)) {
    next = next.replace(
      prodRegex,
      `${SLIM_CANDLE_MARKER}if($1>=2.5&&$1<=4)return Math.floor(3*$2);const $3=1-.34*Math.atan(Math.max(4,$1)-4)/(.5*Math.PI)`,
    );
    modified = true;
  }

  return { content: next, modified };
}

function patchFile(fullPath) {
  if (!fs.existsSync(fullPath)) return false;
  let content = fs.readFileSync(fullPath, 'utf-8');
  let modified = false;

  if (content.includes('[2.5, 2, 2]')) {
    content = content.replace(/\[2\.5,\s*2,\s*2\]/g, '[2, 2.5, 2]');
    modified = true;
  }
  if (content.includes('[2.5,2,2]')) {
    content = content.replace(/\[2\.5,2,2\]/g, '[2,2.5,2]');
    modified = true;
  }

  const wickResult = patchAdaptiveWicks(content);
  if (wickResult.modified) {
    content = wickResult.content;
    modified = true;
  }

  const slimResult = patchSlimCandleWidth(content);
  if (slimResult.modified) {
    content = slimResult.content;
    modified = true;
  }

  const afterPaintResult = patchAfterPaintHook(content);
  if (afterPaintResult.modified) {
    content = afterPaintResult.content;
    modified = true;
  }

  if (modified) {
    fs.writeFileSync(fullPath, content, 'utf-8');
    return true;
  }
  return false;
}

function runPatchAll() {
  let patchedCount = 0;

  let distPatchedCount = 0;

  if (fs.existsSync(distDir)) {
    const files = fs.readdirSync(distDir);
    for (const file of files) {
      if (file.endsWith('.js') || file.endsWith('.mjs')) {
        if (patchFile(path.join(distDir, file))) {
          patchedCount++;
          distPatchedCount++;
          console.log(`[patch-lwc] Successfully patched dist/${file}`);
        }
      }
    }
  }

  if (fs.existsSync(viteDepsDir)) {
    const files = fs.readdirSync(viteDepsDir);
    for (const file of files) {
      if (file.includes('lightweight-charts') && file.endsWith('.js')) {
        const fullViteFile = path.join(viteDepsDir, file);
        if (distPatchedCount > 0) {
          // Invalidate pre-bundled Vite dep cache whenever dist/ was upgraded (esbuild strips comment markers)
          try {
            fs.unlinkSync(fullViteFile);
            console.log(`[patch-lwc] Invalidated stale .vite/deps/${file}`);
          } catch {
            // Non-fatal
          }
        } else if (patchFile(fullViteFile)) {
          patchedCount++;
          console.log(`[patch-lwc] Successfully patched .vite/deps/${file}`);
        }
      }
    }
  }

  if (fs.existsSync(buildAssetsDir)) {
    const files = fs.readdirSync(buildAssetsDir);
    for (const file of files) {
      if (file.endsWith('.js')) {
        if (patchFile(path.join(buildAssetsDir, file))) {
          patchedCount++;
          console.log(`[patch-lwc] Successfully patched dist/assets/${file}`);
        }
      }
    }
  }

  console.log(`[patch-lwc] Institutional price scale patch applied to ${patchedCount} files.`);
  return patchedCount;
}

if (require.main === module) {
  runPatchAll();
}

module.exports = {
  patchFile,
  patchAdaptiveWicks,
  patchSlimCandleWidth,
  patchAfterPaintHook,
  runPatchAll,
};

