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

const WICK_PATCH_MARKER = '/* iv-adaptive-wick */';
const AFTER_PAINT_MARKER = '/* iv-after-paint */';

function buildAdaptiveWickExpr(barWidthExpr, dprExpr) {
  return `((__ivBw,__ivDpr)=>{const __ivBase=Math.max(1,Math.floor(__ivDpr));return __ivBw>=19*__ivBase?__ivBase*3:__ivBw>=6*__ivBase?__ivBase*2:__ivBase;})(${barWidthExpr},${dprExpr})`;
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

  if (fs.existsSync(distDir)) {
    const files = fs.readdirSync(distDir);
    for (const file of files) {
      if (file.endsWith('.js') || file.endsWith('.mjs')) {
        if (patchFile(path.join(distDir, file))) {
          patchedCount++;
          console.log(`[patch-lwc] Successfully patched dist/${file}`);
        }
      }
    }
  }

  if (fs.existsSync(viteDepsDir)) {
    const files = fs.readdirSync(viteDepsDir);
    for (const file of files) {
      if (file.includes('lightweight-charts') && file.endsWith('.js')) {
        if (patchFile(path.join(viteDepsDir, file))) {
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
  patchAfterPaintHook,
  runPatchAll,
};

