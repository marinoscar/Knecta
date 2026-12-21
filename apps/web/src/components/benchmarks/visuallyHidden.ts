// Text for screen readers only (issue #303): extra context after a link's
// visible words, so the link's accessible name still starts with what is on
// screen (WCAG 2.5.3, axe `label-content-name-mismatch`). Lengths are strings:
// in `sx` a number up to 1 is a fraction.
export const visuallyHidden = {
  border: 0,
  clip: 'rect(0 0 0 0)',
  height: '1px',
  margin: '-1px',
  overflow: 'hidden',
  padding: 0,
  position: 'absolute',
  whiteSpace: 'nowrap',
  width: '1px',
} as const;
