import { describe, it, expect } from 'vitest';
import { alpha } from '@mui/material/styles';
import { lightTheme, darkTheme } from '../../theme';

type Styles = Record<string, Record<string, unknown>>;

describe.each([
  ['light', lightTheme],
  ['dark', darkTheme],
] as const)('%s theme scrollbars', (mode, theme) => {
  const styles = theme.components?.MuiCssBaseline?.styleOverrides as unknown as Styles;

  it('sets color-scheme to the mode', () => {
    expect(styles.html.colorScheme).toBe(mode);
  });

  it('draws the thumb in a tone of the text colour', () => {
    expect(styles['*::-webkit-scrollbar-thumb'].backgroundColor).toBe(alpha(theme.palette.text.primary, 0.5));
    expect(styles['*::-webkit-scrollbar-thumb:hover'].backgroundColor).toBe(alpha(theme.palette.text.primary, 0.65));
  });

  it('keeps the standard properties behind the guard, so Chromium uses the pseudo-elements', () => {
    expect(styles['@supports not selector(::-webkit-scrollbar)']['*']).toEqual({
      scrollbarWidth: 'thin',
      scrollbarColor: `${alpha(theme.palette.text.primary, 0.5)} transparent`,
    });
    expect(styles['*']).toBeUndefined();
  });
});
