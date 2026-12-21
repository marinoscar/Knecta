import { createTheme } from '@mui/material/styles';
import type { Components, Theme, ThemeOptions } from '@mui/material/styles';

import { BRAND, DISPLAY_FONT } from './brand';

export { BRAND, BRAND_SERIES, DISPLAY_FONT } from './brand';

type Mode = 'light' | 'dark';

/** Inter for text, 600-weight headings, an 8 px radius: the shell's base. */
const BASE_THEME: ThemeOptions = {
  typography: {
    fontFamily: '"Inter", "Roboto", "Helvetica", "Arial", sans-serif',
    h1: { fontWeight: 600 },
    h2: { fontWeight: 600 },
    h3: { fontWeight: 600 },
    h4: { fontWeight: 600 },
    h5: { fontWeight: 600 },
    h6: { fontWeight: 600 },
  },
  shape: { borderRadius: 8 },
};

/** No-uppercase 500-weight buttons, a soft card shadow, a flat AppBar with a hairline. */
function componentOverrides(mode: Mode): Components<Theme> {
  return {
    MuiButton: { styleOverrides: { root: { textTransform: 'none', fontWeight: 500 } } },
    MuiCard: {
      styleOverrides: {
        root: { boxShadow: mode === 'light' ? '0 2px 8px rgba(0, 0, 0, 0.1)' : '0 2px 8px rgba(0, 0, 0, 0.3)' },
      },
    },
    MuiAppBar: { styleOverrides: { root: { boxShadow: 'none', borderBottom: '1px solid' } } },
  };
}

/** The brand on top of the base: Space Grotesk display headings and the AppBar's hairline in the divider colour. */
function brandTypography(theme: Theme): Theme {
  const heading = { fontFamily: DISPLAY_FONT, fontWeight: 700, letterSpacing: '-0.01em' };
  return createTheme(theme, {
    typography: { h1: heading, h2: heading, h3: heading, h4: heading },
    components: {
      MuiAppBar: {
        styleOverrides: {
          root: {
            borderBottomColor: theme.palette.divider,
            // The rail sticks 64 px down and is `100dvh - 64px` tall, but the bar is its 64 px toolbar PLUS its 1 px
            // border: every page was 1 px taller than the window and scrolled by it. The toolbar gives the pixel back,
            // so the bar is 64 px with its border. Only where the rail is (from `sm`).
            [theme.breakpoints.up('sm')]: { '& > .MuiToolbar-root': { minHeight: 63 } },
          },
        },
      },
    },
  });
}

function knectaTheme(mode: Mode): Theme {
  const t = BRAND[mode];
  const onStatus = mode === 'light' ? '#ffffff' : t.background;
  const base = createTheme({
    ...BASE_THEME,
    palette: {
      mode,
      primary: { main: t.primary, light: t.primaryLight, dark: t.primaryDark, contrastText: mode === 'light' ? '#ffffff' : t.background },
      // Copper takes white text in light mode (5.2:1) and the dark ground in dark mode (7.5:1).
      secondary: { main: t.accent, dark: t.accentDark, contrastText: mode === 'light' ? '#ffffff' : t.background },
      background: { default: t.background, paper: t.surface },
      text: { primary: t.text, secondary: t.muted },
      divider: t.divider,
      // Explicit, so a filled status chip's text passes AA (white in light mode, the dark ground in dark mode).
      info: { main: t.info, contrastText: onStatus },
      success: { main: t.success, contrastText: onStatus },
      warning: { main: t.warning, contrastText: onStatus },
      error: { main: t.error, contrastText: onStatus },
    },
    components: componentOverrides(mode),
  });
  return brandTypography(base);
}

export const lightTheme = knectaTheme('light');
export const darkTheme = knectaTheme('dark');

export type ThemeMode = 'light' | 'dark' | 'system';
