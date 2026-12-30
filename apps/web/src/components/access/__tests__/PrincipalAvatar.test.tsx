import { getContrastRatio, ThemeProvider } from '@mui/material/styles';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { darkTheme, lightTheme } from '../../../theme';
import { PrincipalAvatar } from '../PrincipalParts';

/** The drawn colours of the avatar's text or icon and of its circle, as the browser computes them. */
function contrastOf(theme: typeof lightTheme, group: boolean) {
  const { container } = render(
    <ThemeProvider theme={theme}>
      <PrincipalAvatar name="Sofía Hernández" group={group} />
    </ThemeProvider>,
  );
  const avatar = container.querySelector('.MuiAvatar-root')!;
  const mark = group ? avatar.querySelector('svg')! : avatar;
  if (!group) expect(avatar.textContent).toBe('SH');
  // The icon draws in the colour it inherits, so it must not set one of its own.
  if (group) expect(getComputedStyle(mark).fill).toMatch(/^currentcolor$/i);
  const { color, backgroundColor } = getComputedStyle(avatar);
  return getContrastRatio(color, backgroundColor);
}

describe.each([
  ['light', lightTheme],
  ['dark', darkTheme],
] as const)('PrincipalAvatar in the %s theme', (_mode, theme) => {
  it('draws the initials at 4.5:1 or better', () => {
    expect(contrastOf(theme, false)).toBeGreaterThanOrEqual(4.5);
  });

  it('draws the group icon at 3:1 or better', () => {
    expect(contrastOf(theme, true)).toBeGreaterThanOrEqual(3);
  });
});
