import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAT_SCHEME } from './api-credentials';

/**
 * The page at /api/docs: Scalar API Reference (#809), served by Knecta alone.
 * The browser file is vendored in apps/api/vendor/scalar-api-reference; the
 * same relative path reaches it from src/ and from dist/.
 */
const VENDOR_DIR = join(__dirname, '..', '..', 'vendor', 'scalar-api-reference');

export const REFERENCE_PATH = '/api/docs';
const ASSETS_PATH = `${REFERENCE_PATH}/assets`;

/** What the page passes to `Scalar.createApiReference`. */
export const REFERENCE_CONFIG = {
  url: '/api/openapi.json',
  theme: 'none',
  layout: 'modern',

  // The personal access token is the first choice, and stays in the page's memory
  authentication: { preferredSecurityScheme: PAT_SCHEME },
  persistAuth: false,
  persistSelectedClient: false,

  // Nothing of the vendor's services: requests go straight to this API
  proxyUrl: '',
  telemetry: false,
  agent: { disabled: true },
  mcp: { disabled: true },
  hideOpenInAiLinks: true,
  hideClientButton: true,
  showDeveloperTools: 'never',
  externalUrls: { dashboardUrl: '', registryUrl: '', proxyUrl: '', apiBaseUrl: '' },

  defaultHttpClient: { targetKey: 'shell', clientKey: 'curl' },
  modelsSectionLabel: 'Schemas',
  // Properties in the order the schemas declare them
  orderSchemaPropertiesBy: 'preserve',
} as const;

/** The server is the page's own origin, known only in the browser: it makes the code samples complete. */
const INIT_SCRIPT = `Scalar.createApiReference('#knecta-api', {
  ...${JSON.stringify(REFERENCE_CONFIG)},
  servers: [{ url: window.location.origin }],
});
`;

/** Colours of one mode, from Petrol & Copper: BRAND and DOMAIN_PALETTE in apps/web/src/theme/brand.ts. */
interface Palette {
  text: string;
  muted: string;
  background: string;
  surface: string;
  divider: string;
  primary: string;
  primaryHover: string;
  onPrimary: string;
  accent: string;
  error: string;
  success: string;
  warning: string;
  info: string;
  purple: string;
}

const LIGHT: Palette = {
  text: '#101828',
  muted: '#556070',
  background: '#ffffff',
  surface: '#f5f7fa',
  divider: '#e0e5ec',
  primary: '#155e95',
  primaryHover: '#0e4570',
  onPrimary: '#ffffff',
  accent: '#c2410c',
  error: '#c62828',
  success: '#1e7a3c',
  warning: '#a15c07',
  info: '#0369a1',
  purple: '#7c3aed',
};

const DARK: Palette = {
  text: '#e8edf5',
  muted: '#a0aabb',
  background: '#0b1220',
  surface: '#141d2e',
  divider: '#253047',
  primary: '#6cb4e8',
  primaryHover: '#9acff2',
  onPrimary: '#0b1220',
  accent: '#fb923c',
  error: '#f87171',
  success: '#4ade80',
  warning: '#fbbf24',
  info: '#7dd3fc',
  purple: '#c4b5fd',
};

const variables = (p: Palette) => `
  --scalar-color-1: ${p.text};
  --scalar-color-2: ${p.muted};
  --scalar-color-3: ${p.muted};
  --scalar-color-accent: ${p.primary};
  --scalar-background-1: ${p.background};
  --scalar-background-2: ${p.surface};
  --scalar-background-3: ${p.divider};
  --scalar-background-accent: color-mix(in srgb, ${p.primary} 14%, transparent);
  --scalar-border-color: ${p.divider};
  --scalar-link-color: ${p.primary};
  --scalar-link-color-hover: ${p.primaryHover};
  --scalar-button-1: ${p.primary};
  --scalar-button-1-hover: ${p.primaryHover};
  --scalar-button-1-color: ${p.onPrimary};
  --scalar-color-red: ${p.error};
  --scalar-color-danger: ${p.error};
  --scalar-color-green: ${p.success};
  --scalar-color-yellow: ${p.warning};
  --scalar-color-alert: ${p.warning};
  --scalar-color-orange: ${p.accent};
  --scalar-color-blue: ${p.info};
  --scalar-color-purple: ${p.purple};
  --scalar-sidebar-background-1: ${p.surface};
  --scalar-sidebar-border-color: ${p.divider};
  --scalar-sidebar-color-1: ${p.text};
  --scalar-sidebar-color-2: ${p.muted};
  --scalar-sidebar-color-active: ${p.primary};
  --scalar-sidebar-item-hover-background: ${p.divider};
  --scalar-sidebar-item-hover-color: ${p.text};
  --scalar-sidebar-item-active-background: color-mix(in srgb, ${p.primary} 14%, transparent);
  --scalar-sidebar-search-background: ${p.background};
  --scalar-sidebar-search-border-color: ${p.divider};
  --scalar-sidebar-search-color: ${p.muted};
`;

const STYLES = `:root {
  --scalar-font: "Inter", "Roboto", "Helvetica Neue", Arial, sans-serif;
  --scalar-font-code: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
:root:has(body.dark-mode) { color-scheme: dark; }
/* The vendor's links in the sidebar and the request window */
a[href*="//scalar.com"], a[href*="//www.scalar.com"] { display: none; }
body { margin: 0; background: ${LIGHT.background}; }
@media (prefers-color-scheme: dark) { body:not(.light-mode) { background: ${DARK.background}; } }
/* Two levels deep, to win over the vendor's own .light-mode and .dark-mode, which cards carry too */
:root .light-mode {${variables(LIGHT)}}
:root .dark-mode {${variables(DARK)}}
`;

const version = (JSON.parse(readFileSync(join(VENDOR_DIR, 'vendor.json'), 'utf8')) as { version: string }).version;
const hashed = (name: string, extension: string, content: string) =>
  `${ASSETS_PATH}/${name}-${createHash('sha256').update(content).digest('hex').slice(0, 12)}.${extension}`;

/** Addresses of the page's files. Each changes with its content, so a browser may keep it for good. */
export const REFERENCE_ASSETS = {
  bundle: `${ASSETS_PATH}/scalar-${version}.js`,
  init: hashed('init', 'js', INIT_SCRIPT),
  styles: hashed('knecta', 'css', STYLES),
} as const;

export interface ReferenceAsset {
  path: string;
  type: string;
  body: Buffer;
}

export function loadReferenceAssets(): ReferenceAsset[] {
  const script = 'text/javascript; charset=utf-8';
  return [
    { path: REFERENCE_ASSETS.bundle, type: script, body: readFileSync(join(VENDOR_DIR, 'standalone.js')) },
    { path: REFERENCE_ASSETS.init, type: script, body: Buffer.from(INIT_SCRIPT) },
    { path: REFERENCE_ASSETS.styles, type: 'text/css; charset=utf-8', body: Buffer.from(STYLES) },
  ];
}

/**
 * Own origin only, no inline script and no eval. Inline styles are allowed
 * because the browser file needs them: it adds style elements, one of them
 * without a nonce, and style attributes.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * No element may have the id `api-reference`: the browser file would start a
 * second reference there by itself, with the vendor's defaults. The favicon is
 * the web app's.
 */
export const REFERENCE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Knecta API reference</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="stylesheet" href="${REFERENCE_ASSETS.styles}">
</head>
<body>
<div id="knecta-api"></div>
<noscript>The API reference needs JavaScript. The OpenAPI document is at <a href="/api/openapi.json">/api/openapi.json</a>.</noscript>
<script src="${REFERENCE_ASSETS.bundle}"></script>
<script src="${REFERENCE_ASSETS.init}"></script>
</body>
</html>
`;
