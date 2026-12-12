#!/usr/bin/env node
// Renders every raster brand asset from the master SVGs in docs/brand/.
//
//   xvfb-run -a node scripts/brand/render-icons.mjs
//
// Needs Playwright with Chromium (`require('playwright')`) and the web app's
// installed fonts (`npm ci` at the repo root) for the wordmark and the
// banners. It is a dev-time tool, not a dependency of any workspace: run it
// after changing a master SVG and commit what it writes. The web app's
// favicon is copied from the masters too, so every surface comes from one
// source. Headful only, never headless: without a desktop, use `xvfb-run -a`.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BRAND = join(ROOT, 'docs', 'brand');
const read = (name) => readFileSync(join(BRAND, name), 'utf8');

// --- Fonts, embedded as data URLs so the page needs no network -----------------
const fontDirs = [join(ROOT, 'node_modules', '@fontsource'), join(ROOT, 'apps', 'web', 'node_modules', '@fontsource')];
const fontFile = (family, weight) => {
  for (const dir of fontDirs) {
    const file = join(dir, family, 'files', `${family}-latin-${weight}-normal.woff2`);
    if (existsSync(file)) return file;
  }
  throw new Error(`missing @fontsource/${family} ${weight}: run \`npm ci\` at the repo root first`);
};
const FONTS = [
  ['Space Grotesk', 'space-grotesk', 700],
  ['Inter', 'inter', 500],
];
const FONT_CSS = FONTS.map(
  ([name, family, weight]) =>
    `@font-face{font-family:'${name}';font-weight:${weight};src:url(data:font/woff2;base64,${readFileSync(fontFile(family, weight)).toString('base64')}) format('woff2')}`,
).join('');

// --- Sources -------------------------------------------------------------------
const appIcon = read('knecta-app-icon.svg');
// Heavier strokes for 16 and 32 px, where the regular icon blurs.
const appIconSmall = read('knecta-app-icon-small.svg');
// Full bleed: the platform masks it (maskable) or rounds it (iOS).
const maskable = read('knecta-icon-maskable.svg');
const square = read('knecta-icon-square.svg');
const mark = read('knecta-mark.svg');
const markDark = read('knecta-mark-dark.svg');
const mono = read('knecta-mark-mono.svg');
const monoIn = (color) => mono.replace('<svg ', `<svg style="color:${color}" `);

// --- Raster icons from one SVG ---------------------------------------------------
const icons = [
  // Web app
  { svg: appIcon, size: 192, out: 'apps/web/public/icons/icon-192.png' },
  { svg: appIcon, size: 512, out: 'apps/web/public/icons/icon-512.png' },
  { svg: maskable, size: 512, out: 'apps/web/public/icons/icon-maskable-512.png' },
  { svg: square, size: 180, out: 'apps/web/public/icons/apple-touch-icon.png' },
  { svg: appIconSmall, size: 32, out: 'apps/web/public/icons/favicon-32.png' },
  // Reference exports (docs/brand/png/)
  { svg: appIcon, size: 512, out: 'docs/brand/knecta-app-icon-512.png' },
  { svg: appIcon, size: 1024, out: 'docs/brand/png/knecta-app-icon-1024.png' },
  { svg: maskable, size: 1024, out: 'docs/brand/png/knecta-icon-maskable-1024.png' },
  { svg: mark, size: 512, out: 'docs/brand/png/knecta-mark-512.png' },
  { svg: mark, size: 1024, out: 'docs/brand/png/knecta-mark-1024.png' },
  { svg: markDark, size: 1024, out: 'docs/brand/png/knecta-mark-dark-1024.png' },
  { svg: monoIn('#101828'), size: 1024, out: 'docs/brand/png/knecta-mark-black-1024.png' },
  { svg: monoIn('#ffffff'), size: 1024, out: 'docs/brand/png/knecta-mark-white-1024.png' },
];

const vectors = [
  { from: 'knecta-app-icon-small.svg', out: 'apps/web/public/favicon.svg' },
  { from: 'knecta-icon-maskable.svg', out: 'apps/web/public/icons/maskable.svg' },
];

// --- Pages with the wordmark: lockups, the README banner, the social image -------
const EDGES = 'M34 24V96M34 60L86 28M34 60L86 92';
const NODES = [
  [34, 24],
  [34, 96],
  [86, 28],
  [86, 92],
];
const SCHEMES = {
  light: { bg: '#f5f7fa', line: '#155e95', hub: '#c2410c', text: '#101828', muted: '#556070' },
  dark: { bg: '#0b1220', line: '#6cb4e8', hub: '#fb923c', text: '#e8edf5', muted: '#a0aabb' },
};
const markSvg = (s, size) =>
  `<svg viewBox="0 0 120 120" width="${size}" height="${size}"><path d="${EDGES}" fill="none" stroke="${s.line}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>${NODES.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="11" fill="${s.line}"/>`).join('')}<circle cx="34" cy="60" r="14" fill="${s.hub}"/></svg>`;
const page = (body, w, h, s) =>
  `<html><head><style>${FONT_CSS}*{margin:0;box-sizing:border-box}body{width:${w}px;height:${h}px;background:${s ? s.bg : 'transparent'};font-family:'Inter',sans-serif}.wm{font-family:'Space Grotesk';font-weight:700;letter-spacing:-0.03em;line-height:1}</style></head><body>${body}</body></html>`;

const TAGLINE = 'Ask your databases in plain English. Get answers you can trace.';
const SUBLINE = 'Semantic models · ontologies · data agent · self-hosted';

const lockup = (s) =>
  `<div style="display:flex;align-items:center;gap:32px;padding:40px 56px">${markSvg(s, 160)}<div class="wm" style="font-size:136px;color:${s.text}">knecta</div></div>`;
const banner = (s) => `
  <div style="height:100%;display:flex;align-items:center;gap:72px;padding:0 96px;border-bottom:6px solid ${s.line}">
    ${markSvg(s, 220)}
    <div style="display:flex;flex-direction:column;gap:22px">
      <div class="wm" style="font-size:132px;color:${s.text}">knecta</div>
      <div style="font-size:34px;font-weight:500;color:${s.text}">${TAGLINE}</div>
      <div style="font-size:24px;font-weight:500;color:${s.muted}">${SUBLINE}</div>
    </div>
  </div>`;
const social = (s) => `
  <div style="height:100%;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:40px;text-align:center;padding:0 80px">
    <div style="display:flex;align-items:center;gap:32px">${markSvg(s, 200)}<div class="wm" style="font-size:150px;color:${s.text}">knecta</div></div>
    <div style="font-size:34px;font-weight:500;color:${s.text}">${TAGLINE}</div>
    <div style="font-size:26px;font-weight:500;color:${s.muted}">${SUBLINE}</div>
  </div>`;

const pages = [
  { html: page(lockup(SCHEMES.light), 820, 240), w: 820, h: 240, out: 'docs/brand/png/knecta-lockup.png', transparent: true },
  { html: page(lockup(SCHEMES.dark), 820, 240), w: 820, h: 240, out: 'docs/brand/png/knecta-lockup-dark.png', transparent: true },
  { html: page(banner(SCHEMES.light), 1600, 440, SCHEMES.light), w: 1600, h: 440, out: 'docs/brand/knecta-banner.png' },
  { html: page(banner(SCHEMES.dark), 1600, 440, SCHEMES.dark), w: 1600, h: 440, out: 'docs/brand/knecta-banner-dark.png' },
  { html: page(social(SCHEMES.light), 1280, 640, SCHEMES.light), w: 1280, h: 640, out: 'docs/brand/png/knecta-social-preview.png' },
  { html: page(social(SCHEMES.dark), 1280, 640, SCHEMES.dark), w: 1280, h: 640, out: 'docs/brand/png/knecta-social-preview-dark.png' },
];

// --- Render --------------------------------------------------------------------------
const ensureDir = (out) => {
  const target = join(ROOT, out);
  mkdirSync(dirname(target), { recursive: true });
  return target;
};

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch({ headless: false });
const tab = await browser.newPage();

for (const { svg, size, out } of icons) {
  const sized = svg.replace('<svg ', `<svg width="${size}" height="${size}" `);
  await tab.setViewportSize({ width: size, height: size });
  await tab.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
  writeFileSync(ensureDir(out), await tab.locator('svg').screenshot({ omitBackground: true }));
  console.log(`wrote ${out} (${size}px)`);
}

for (const { html, w, h, out, transparent } of pages) {
  await tab.setViewportSize({ width: w, height: h });
  await tab.setContent(html);
  await tab.evaluate(() => document.fonts.ready);
  writeFileSync(ensureDir(out), await tab.screenshot({ omitBackground: Boolean(transparent), clip: { x: 0, y: 0, width: w, height: h } }));
  console.log(`wrote ${out} (${w}x${h})`);
}
await browser.close();

for (const { from, out } of vectors) {
  copyFileSync(join(BRAND, from), ensureDir(out));
  console.log(`copied ${out}`);
}
