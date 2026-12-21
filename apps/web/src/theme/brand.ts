/**
 * The Knecta brand tokens: Petrol & Copper. Petrol blue is the primary (trust,
 * enterprise data); copper is the accent (work in progress, highlights, the
 * logo's hub). The structure (one primary, one accent, a neutral ground) is the
 * Hexactra Console's. Every colour the app draws comes from here, through the
 * MUI theme; components never hard-code one. Contrast is WCAG AA in both modes
 * (docs/UX-DESIGN-SYSTEM.md, "Colour").
 */
export const BRAND = {
  light: {
    primary: '#155e95',
    primaryLight: '#3d82b8',
    primaryDark: '#0e4570',
    accent: '#c2410c',
    accentDark: '#9a3412',
    background: '#f5f7fa',
    surface: '#ffffff',
    text: '#101828',
    muted: '#556070',
    divider: '#e0e5ec',
    // Status colours: each takes white text at 5:1 or better (MUI's defaults for info and warning do not).
    info: '#0369a1',
    success: '#1e7a3c',
    warning: '#a15c07',
    error: '#c62828',
  },
  dark: {
    primary: '#6cb4e8',
    primaryLight: '#9acff2',
    primaryDark: '#3f93d0',
    accent: '#fb923c',
    accentDark: '#ea7a1e',
    background: '#0b1220',
    surface: '#141d2e',
    text: '#e8edf5',
    muted: '#a0aabb',
    divider: '#253047',
    // Status colours: each takes the dark ground as text at 6:1 or better.
    info: '#7dd3fc',
    success: '#4ade80',
    warning: '#fbbf24',
    error: '#f87171',
  },
} as const;

/**
 * Categorical series for charts that compare a handful of things (benchmark
 * arms), in the fixed order they are assigned: petrol, copper, then four hues
 * apart from both and from the status colours. Each reads at 3:1 or better on
 * the surface of its mode. `neutral` is the grey of a control series.
 */
export const BRAND_SERIES = {
  light: { series: ['#155e95', '#c2410c', '#0f766e', '#7c3aed', '#be185d', '#4d7c0f'], neutral: '#6b7280' },
  dark: { series: ['#6cb4e8', '#fb923c', '#2dd4bf', '#a78bfa', '#f472b6', '#a3e635'], neutral: '#94a3b8' },
} as const;

/** The wordmark and heading face; body text stays Inter. */
export const DISPLAY_FONT = '"Space Grotesk", "Inter", "Helvetica Neue", Arial, sans-serif';

/**
 * Twelve domain colours (Domains and Overview views of the business graph,
 * epic #202). Twelve hues cannot be told apart reliably, so a domain is never
 * shown by colour alone: every bubble and cluster carries its name. Light
 * values hold 3:1 or better against the light ground, dark values against the
 * dark ground (graphical objects, WCAG 1.4.11). Past twelve domains the
 * colours repeat.
 */
export const DOMAIN_PALETTE = {
  light: ['#1d6fb8', '#c2410c', '#15803d', '#7c3aed', '#b45309', '#0f766e', '#be185d', '#4d7c0f', '#b91c1c', '#0369a1', '#6d28d9', '#92400e'],
  dark: ['#60a5fa', '#fb923c', '#4ade80', '#c4b5fd', '#fbbf24', '#2dd4bf', '#f9a8d4', '#a3e635', '#f87171', '#7dd3fc', '#d8b4fe', '#fdba74'],
} as const;

/** The colour of the domain at `index` for a palette mode. */
export function domainColour(mode: 'light' | 'dark', index: number): string {
  const palette = DOMAIN_PALETTE[mode];
  return palette[((index % palette.length) + palette.length) % palette.length];
}
