// SQL syntax colours from the theme (issue #303). The library's `github` style
// failed WCAG AA contrast in the light theme (numbers, strings and comments
// under 4.5:1 on the code block's tinted ground). Each colour here is a theme
// token that meets AA as text on the surface of its mode (docs/UX-DESIGN-SYSTEM.md,
// "Colour"): petrol for keywords, copper for strings, success green for
// numbers, the muted text colour for comments. Colour is never the only
// signal: keywords are also bold, comments italic.
import type { Theme } from '@mui/material/styles';
import type { CSSProperties } from 'react';

export function sqlHighlightStyle(theme: Theme): Record<string, CSSProperties> {
  const light = theme.palette.mode === 'light';
  const keyword = light ? theme.palette.primary.dark : theme.palette.primary.main;
  const string = light ? theme.palette.secondary.dark : theme.palette.secondary.main;
  const number = theme.palette.success.main;
  const comment = theme.palette.text.secondary;
  return {
    hljs: { display: 'block', color: theme.palette.text.primary, background: 'transparent' },
    'hljs-keyword': { color: keyword, fontWeight: 600 },
    'hljs-built_in': { color: keyword },
    'hljs-type': { color: keyword },
    'hljs-literal': { color: keyword, fontWeight: 600 },
    'hljs-operator': { color: theme.palette.text.primary },
    'hljs-string': { color: string },
    'hljs-number': { color: number },
    'hljs-comment': { color: comment, fontStyle: 'italic' },
    'hljs-meta': { color: comment },
    'hljs-symbol': { color: string },
    'hljs-variable': { color: string },
    'hljs-template-variable': { color: string },
    'hljs-title': { color: keyword },
    'hljs-attr': { color: keyword },
  };
}
