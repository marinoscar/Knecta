/**
 * The Knecta brand tokens: the same palette as the Hexactra Console, so the two
 * apps read as one family. Every colour the app draws comes from here, through
 * the MUI theme; components never hard-code one.
 */
export const BRAND = {
  light: {
    primary: '#4b4be8',
    primaryLight: '#7a7af0',
    primaryDark: '#2e2ea8',
    accent: '#ff6b4a',
    accentDark: '#c2412a',
    background: '#f6f6fb',
    surface: '#ffffff',
    text: '#12131c',
    muted: '#5a5e72',
    divider: '#e3e4ef',
  },
  dark: {
    primary: '#8c8cff',
    primaryLight: '#b3b3ff',
    primaryDark: '#6262e0',
    accent: '#ff8a6e',
    accentDark: '#ff6b4a',
    background: '#0d0e17',
    surface: '#181a28',
    text: '#ecedf7',
    muted: '#a3a7bd',
    divider: '#2a2d42',
  },
} as const;

/** The wordmark and heading face; body text stays Inter. */
export const DISPLAY_FONT = '"Space Grotesk", "Inter", "Helvetica Neue", Arial, sans-serif';
