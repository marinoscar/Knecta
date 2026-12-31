# Knecta UX Design System

**Status:** adopted · **Palette:** Petrol & Copper · **Reference implementation:** `marinoscar/knecta` (`main`); web in `apps/web/src/{theme,ui,config,components/{shell,settings,navigation,auth}}`, CLI in `tools/app/src/{utils,interactive}`.

This is the single specification of how Knecta looks and behaves, in the web app and in the CLI. You can hand this one file to another Knecta repository (same stack: React 18, MUI 5, react-router 6, Vite, Vitest; CLI in Node, commander, inquirer, chalk). People can read it. Coding agents can follow it. Every token, prop, path and route below was read from the reference code. Where code is shown, it is copy-paste ready.

**Contents**

0. [How to use this document](#0-how-to-use-this-document)
1. [Principles](#1-principles)
2. [Colour (Petrol & Copper)](#2-colour-petrol--copper)
3. [Typography, shape, spacing, elevation, motion](#3-typography-shape-spacing-elevation-motion)
4. [Theme code and fonts](#4-theme-code-and-fonts)
5. [Brand mark and wordmark](#5-brand-mark-and-wordmark)
6. [App shell](#6-app-shell)
7. [Settings and administration UX](#7-settings-and-administration-ux)
8. [Page kit components](#8-page-kit-components)
9. [Page patterns](#9-page-patterns)
10. [Status vocabulary and wording](#10-status-vocabulary-and-wording)
11. [Accessibility](#11-accessibility)
12. [CLI design system](#12-cli-design-system)
13. [Screenshots: how to regenerate](#13-screenshots-how-to-regenerate)
14. [Implementation plan for another repo](#14-implementation-plan-for-another-repo)
15. [Review checklist](#15-review-checklist-definition-of-done)
16. [File map](#16-file-map)
- [Appendix: what users notice compared with the old UI](#appendix-what-users-notice-compared-with-the-old-ui)

---

## 0. How to use this document

### For people

Each section starts with a short **What and why**. Then comes the **Contract**: the exact values. Then **Do / Don't**. Read §1 to §6 once to get the feel. Open the later sections when you build or review something.

| You are... | Read |
|---|---|
| Applying the design to another repo | §0, §14 (plan), then the sections each story names |
| Building a new page | §8 (kit), §9 (patterns), §10 (wording) |
| Adding a settings or admin page | §7.5 (add a card) |
| Choosing a colour | §2. Never pick a hex inside a component |
| Changing the CLI | §12 |
| Reviewing a PR | §15 |
| Updating screenshots | §13 |

### For coding agents

1. **Read order:** §1 → §2 → §4 → §6 → §7 → §8 → §9 → §12 → §14. Then do the story you were given (§14), one at a time.
2. **Match values exactly.** Do not invent colours, spacing, props, routes, copy or icon names. If a value you need is not here, copy the pattern of the nearest value that is, and say so in your report.
3. **Do not change behaviour.** Keep existing routes, API calls, permission names and test ids unless a story says so.
4. **Use the file map (§16)** to find the reference file for every item. When this document and the reference code disagree, the code wins. Report the mismatch.
5. **Run the stories in this order:** 1 theme and fonts → 2 brand → 3 page kit → 4 app shell → 5 settings hubs, admin console and routes → 6 list pages → 7 detail, full-bleed and auth pages → 8 CLI → 9 sweep → 10 About page. After each story: typecheck and the full test suite must pass, and you report the exact result lines.
6. **Prerequisites of the target repo:** React 18, MUI 5 (`@mui/material`, `@mui/icons-material`), react-router 6, Vite, Vitest + React Testing Library. On MUI 6 or later, replace `PaperProps` and `primaryTypographyProps` with their `slotProps` forms. Icons: `@mui/icons-material` only.

**Lineage.** The structure (theme base, app shell, page kit, settings hub, responsive rules) is ported from the Hexactra Console, so both products behave the same. The colours are Knecta's own (Petrol & Copper), so the two products are not confused.

---

## 1. Principles

**What and why.** These eight rules explain most decisions below. When two options both look fine, pick the one that follows them.

1. **One source of colour.** Every colour comes from the MUI theme, which comes from one `BRAND` constant. Components never hard-code a hex. Exceptions: third-party brand marks (Google and Microsoft sign-in buttons) and the code-block syntax theme.
2. **Colour is never the only signal.** Status chips always carry an icon and a word.
3. **One navigation surface at any width.** A rail from 600 px up, a bottom bar below. Never both, never neither.
4. **The shell owns the viewport.** Pages never set `100vh` themselves, except full-bleed pages through the documented formula (§6.8).
5. **Pages compose the kit.** A page is `PageContainer` → `PageHeader` → content. No page re-implements a header, empty state, error banner or confirmation.
6. **Every destructive action asks once**, through `useConfirm()`.
7. **Works on a phone.** Every page is checked at 360, 390, 768, 900, 1024 and 1440 px. Touch targets are at least 44 px below `sm`.
8. **WCAG AA.** Text contrast is at least 4.5:1 in both modes. All pairs in §2.3 are measured.

Two more rules for settings (§7): **one registry declares every settings card** (the hub, the rail, the app bar title and the route guard all read it), and **the app bar's back arrow goes up one level, never `navigate(-1)`**.

---

## 2. Colour (Petrol & Copper)

**What and why.**

- **Petrol blue (primary)** is the trust colour of enterprise data platforms, deepened so it does not look generic. It marks the main action, the active navigation item, links and focus rings.
- **Copper (accent)** is warm and physical, a nod to the assets and pipelines Knecta connects to. Use it sparingly: the logo hub, an occasional highlight.
- **Cool neutral ground:** a slightly blue grey, so white (or deep navy) cards lift off the page without heavy shadows.
- **Dark mode** is a full mode with its own values, not an inversion.

<table>
<tr>
<td align="center"><b>Light</b><br><img src="ux/screenshots/web-home-desktop-light.png" width="420" alt="Home, desktop, light mode"></td>
<td align="center"><b>Dark</b><br><img src="ux/screenshots/web-home-desktop-dark.png" width="420" alt="Home, desktop, dark mode"></td>
</tr>
<tr>
<td align="center"><img src="ux/screenshots/web-home-phone-light.png" width="200" alt="Home, phone, light mode"></td>
<td align="center"><img src="ux/screenshots/web-home-phone-dark.png" width="200" alt="Home, phone, dark mode"></td>
</tr>
</table>

### 2.1 Contract: tokens

Source: `apps/web/src/theme/brand.ts`. Values are exact.

| Role | `BRAND` key | Light | Dark | MUI palette key |
|---|---|---|---|---|
| Primary | `primary` | `#155e95` | `#6cb4e8` | `primary.main` |
| Primary, lighter | `primaryLight` | `#3d82b8` | `#9acff2` | `primary.light` |
| Primary, darker | `primaryDark` | `#0e4570` | `#3f93d0` | `primary.dark` |
| Text on primary | (derived) | `#ffffff` | `#0b1220` | `primary.contrastText` |
| Accent (copper) | `accent` | `#c2410c` | `#fb923c` | `secondary.main` |
| Accent, darker | `accentDark` | `#9a3412` | `#ea7a1e` | `secondary.dark` |
| Text on accent | (derived) | `#ffffff` | `#0b1220` | `secondary.contrastText` |
| Page background | `background` | `#f5f7fa` | `#0b1220` | `background.default` |
| Surface (cards, bars, rail) | `surface` | `#ffffff` | `#141d2e` | `background.paper` |
| Text | `text` | `#101828` | `#e8edf5` | `text.primary` |
| Secondary text | `muted` | `#556070` | `#a0aabb` | `text.secondary` |
| Hairlines, borders | `divider` | `#e0e5ec` | `#253047` | `divider` |
| Status: in progress | `info` | `#0369a1` | `#7dd3fc` | `info.main` |
| Status: done | `success` | `#1e7a3c` | `#4ade80` | `success.main` |
| Status: partial | `warning` | `#a15c07` | `#fbbf24` | `warning.main` |
| Status: failed | `error` | `#c62828` | `#f87171` | `error.main` |
| Text on any status colour | (derived) | `#ffffff` | `#0b1220` | `*.contrastText` |

**Chart series** (`BRAND_SERIES` in `theme/brand.ts`, read with `theme.palette.mode`): for charts that compare a handful of things, such as benchmark arms or the helpful and not right ratings of Answers Insights (§9.7k). Assigned in this fixed order, each 3:1 or better on its mode's surface; `neutral` is a control series. A series colour never carries a status meaning, and a chart always has a legend or direct labels.

| Series | Light | Dark |
|---|---|---|
| 1 (petrol) | `#155e95` | `#6cb4e8` |
| 2 (copper) | `#c2410c` | `#fb923c` |
| 3 (teal) | `#0f766e` | `#2dd4bf` |
| 4 (violet) | `#7c3aed` | `#a78bfa` |
| 5 (rose) | `#be185d` | `#f472b6` |
| 6 (lime) | `#4d7c0f` | `#a3e635` |
| `neutral` (control) | `#6b7280` | `#94a3b8` |

"Derived" text colour = `#ffffff` in light mode and the mode's `background` (`#0b1220`) in dark mode.

### 2.2 Semantic roles

| Need | Use | Never |
|---|---|---|
| The one main action on a page | `Button variant="contained"` (primary) | copper |
| Links, selected state, active nav, focus ring | `primary.main` | a new blue |
| Brand highlight (logo hub) | `secondary.main` | warning or error meaning |
| Something is running | `StatusChip` live tone → `info` | a spinner colour of your own |
| Done, partial, failed | `success`, `warning`, `error` through `StatusChip` or `Alert` | decoration |
| Selected row, soft chip, hover tint | `alpha(theme.palette.primary.main, 0.08–0.18)` | a new hex |
| Disabled text | `text.disabled` | grey hexes |
| Rail group labels | `text.disabled` | |

### 2.3 Measured contrast (WCAG 2.x)

Computed from the tokens above (re-measured for this document).

| Pair | Light | Dark |
|---|---|---|
| Text on background | 16.5:1 | 15.9:1 |
| Secondary text on surface | 6.4:1 | 7.2:1 |
| Secondary text on background | 5.9:1 | 8.0:1 |
| Primary on surface (links, outlined buttons) | 6.8:1 | 7.5:1 |
| Text on primary button | 6.8:1 | 8.3:1 |
| Text on accent button | 5.2:1 | 8.3:1 |
| Text on info / success / warning / error | 5.9 / 5.4 / 5.2 / 5.6 : 1 | 11.2 / 10.7 / 11.2 / 6.8 : 1 |

MUI's default `info` (`#0288d1`) and `warning` (`#ed6c02`) fail AA with white text. That is why the status colours are set explicitly. Do not remove them.

### 2.4 Do / Don't

- Do read colours from `theme.palette` (`sx={{ color: 'text.secondary' }}`, `theme.palette.primary.main`).
- Do test both modes. Use the theme toggle in the app bar.
- Don't write a hex or `rgb()` in a component. Exceptions are listed in §1, rule 1.
- Don't use copper for a primary action, a warning or an error.
- Don't use a status colour to decorate.
- Don't use a gradient or a wash (§3.4).

### 2.5 Acceptance checks

- [ ] `grep -rnE "#[0-9a-fA-F]{6}|rgb\(" apps/web/src --include=*.tsx` shows only the sanctioned exceptions.
- [ ] Every pair a new screen uses is in §2.3 or has been measured at 4.5:1 or better.

---

## 3. Typography, shape, spacing, elevation, motion

**What and why.** Two typefaces: Inter for everything you read, Space Grotesk for page titles and the wordmark. Space Grotesk gives titles a distinct, technical feel. A single 8 px corner radius, flat bars and outlined cards keep the surface calm.

### 3.1 Typography contract

| Use | Face | Weight | Notes |
|---|---|---|---|
| Body, UI, tables | **Inter** | 400 / 500 / 600 | MUI `fontFamily`: `"Inter", "Roboto", "Helvetica", "Arial", sans-serif` |
| `h1`–`h4` (page titles, hero numbers) | **Space Grotesk** | 700 | `letterSpacing: '-0.01em'` |
| `h5`, `h6` (card and section titles) | Inter | 600 | |
| Wordmark `knecta` | Space Grotesk | 700 | lowercase, `-0.02em`, `1.3rem`, line height 1 |
| Hub group labels | Inter | 600 | `variant="overline"`, `letterSpacing: '0.1em'`, rail uses `0.65rem`, 700, `0.08em`, uppercase |
| Rail caption (collapsed) | Inter | 400 | `0.625rem`, line height 1.2 |
| Code, YAML, SQL | system monospace | 400 | |

- Fonts are **self-hosted** (`@fontsource/inter`, `@fontsource/space-grotesk`). There is no Google Fonts call at runtime, so a strict CSP (`font-src 'self'`) works.
- Page title: `h4` rendered as `<h1>`, `1.625rem` on phone, `2.125rem` from `sm`. This is done inside `PageHeader`. Card titles: `h6` rendered as `<h2>` so the document outline is correct. Hub card names use `subtitle1` rendered as `<h3>`.
- Buttons: sentence case, no uppercase (`textTransform: 'none'`), weight 500.
- Display face is exported as `DISPLAY_FONT` from `theme/brand.ts`:
  `'"Space Grotesk", "Inter", "Helvetica Neue", Arial, sans-serif'`.

### 3.2 Shape and spacing contract

| Property | Value |
|---|---|
| Base radius | 8 px (`shape.borderRadius`). Rail rows use `borderRadius: 1` (8 px) |
| Chips | MUI default (pill) |
| Bottom sheet | 16 px top corners |
| Spacing unit | 8 px (MUI). Page sections: `spacing={{ xs: 2, sm: 3 }}` |
| Page container vertical padding | `{ xs: 2, sm: 3, md: 4 }` (no side gutters: `<main>` pads 24 px) |
| Header bottom margin | `{ xs: 2, sm: 3 }` |

### 3.3 Elevation contract

| Surface | Value |
|---|---|
| Cards | `variant="outlined"` by default. Theme card shadow: `0 2px 8px rgba(0,0,0,.1)` light, `.3` dark |
| App bar | flat: `boxShadow: none`, 1 px bottom border in `divider`, `elevation 0` |
| Rail | surface colour, 1 px right border in `divider`, no shadow |
| Phone bottom bar | `Paper elevation={3}` |
| Menus and dialogs | MUI defaults |

### 3.4 No gradients

No gradients, no washes and no left-border "accent" cards. A surface stands out through its border, its background (`background.paper`) and its space.

### 3.5 Motion and states

- Transitions use MUI defaults. Layout transitions are never longer than `shorter`. The rail's width transition is turned off under `@media (prefers-reduced-motion: reduce)`.
- Hover: MUI defaults. No lift or scale on cards. A clickable card may tint its border to primary.
- Focus: always visible. Rail rows, the brand button and the rail toggle draw a 2 px primary outline (`outlineOffset: -2` inside rows, `2` on the brand button).
- Disabled: MUI defaults. Prefer hiding over disabling when the user can never enable the control.
- Loading: skeleton on first load only (§8.7). Spinners only for full-screen auth transitions.

### 3.6 Scrollbars

Scrollbars are styled once, for the page and every scrolling panel: `scrollbarStyles` in `apps/web/src/theme/index.ts`, a `MuiCssBaseline` override (§4.3). No component styles its own scrollbar.

- A 10 px bar whose thumb reads 6 px, rounded, on a transparent track, with no arrow buttons.
- The thumb is 50% of the text colour (3.3:1 or better on the ground and on the surface in both modes), 65% on hover and 80% while dragged.
- `color-scheme` follows the mode, so native controls do too.
- Firefox gets `scrollbar-width: thin` and `scrollbar-color`, behind `@supports not selector(::-webkit-scrollbar)`.
- Where a browser draws overlay scrollbars and ignores these rules (phones), nothing changes. A desktop browser that honours `::-webkit-scrollbar` draws this bar instead of the system's overlay one (macOS included), so it is always visible there.

---

## 4. Theme code and fonts

**What and why.** The theme is one small file of tokens plus one file that builds the light and dark MUI themes. Copy both unchanged. Everything else reads the theme.

### 4.1 Dependencies

```bash
npm install -w apps/web @fontsource/inter@^5 @fontsource/space-grotesk@^5
```

`src/main.tsx`, at the very top (before React imports):

```ts
// Self-hosted brand fonts: Inter for text, Space Grotesk for the wordmark and headings.
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/space-grotesk/700.css';
```

### 4.2 `src/theme/brand.ts`

```ts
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

/** The wordmark and heading face; body text stays Inter. */
export const DISPLAY_FONT = '"Space Grotesk", "Inter", "Helvetica Neue", Arial, sans-serif';
```

### 4.3 `src/theme/index.ts`

```ts
import { alpha, createTheme } from '@mui/material/styles';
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

/** Thin, rounded scrollbars for the page and every scrolling panel (§3.6). */
function scrollbarStyles(theme: Theme) {
  const thumb = alpha(theme.palette.text.primary, 0.5);
  const thumbHover = alpha(theme.palette.text.primary, 0.65);
  const thumbActive = alpha(theme.palette.text.primary, 0.8);
  return {
    html: { colorScheme: theme.palette.mode },
    '*::-webkit-scrollbar': { width: 10, height: 10 },
    '*::-webkit-scrollbar-track': { backgroundColor: 'transparent' },
    '*::-webkit-scrollbar-corner': { backgroundColor: 'transparent' },
    '*::-webkit-scrollbar-button': { display: 'none' },
    // A 10 px bar with a 2 px transparent border: the thumb reads 6 px wide.
    '*::-webkit-scrollbar-thumb': {
      backgroundColor: thumb,
      borderRadius: 8,
      border: '2px solid transparent',
      backgroundClip: 'content-box',
    },
    '*::-webkit-scrollbar-thumb:hover': { backgroundColor: thumbHover },
    '*::-webkit-scrollbar-thumb:active': { backgroundColor: thumbActive },
    // Firefox. In Chromium the standard properties would replace the pseudo-elements above, hence the guard.
    '@supports not selector(::-webkit-scrollbar)': {
      '*': { scrollbarWidth: 'thin', scrollbarColor: `${thumb} transparent` },
    },
  };
}

/** The brand on top of the base: Space Grotesk display headings, the AppBar's hairline in the divider colour, the scrollbars. */
function brandTypography(theme: Theme): Theme {
  const heading = { fontFamily: DISPLAY_FONT, fontWeight: 700, letterSpacing: '-0.01em' };
  return createTheme(theme, {
    typography: { h1: heading, h2: heading, h3: heading, h4: heading },
    components: {
      MuiCssBaseline: { styleOverrides: scrollbarStyles(theme) },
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
      // Copper takes white text in light mode (5.2:1) and the dark ground in dark mode (8.3:1).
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
```

### 4.4 Theme mode

- Modes: `light | dark | system`. Stored in `localStorage` under `theme_mode` (`ThemeContext.tsx`). `system` follows `prefers-color-scheme`.
- Two places change it: the toggle in the app bar (`aria-label="toggle theme"`, `Brightness4` in light mode, `Brightness7` in dark mode) and the Appearance settings card (§7), which offers Light, Dark and System as a `ToggleButtonGroup`.
- Mount `<ThemeProvider theme={theme}>` and `<CssBaseline />` once at the top of the routes.

### 4.5 Acceptance checks

- [ ] The app renders in both modes with the colours of §2.
- [ ] `h1`–`h4` render in Space Grotesk, body text in Inter.
- [ ] The page and its scrolling panels show the scrollbars of §3.6 in both modes.
- [ ] No hex remains in `src/theme/` outside `brand.ts` and the two `#ffffff` literals in `index.ts`.
- [ ] Fonts load from your own origin (check the Network tab: no `fonts.googleapis.com`).

---

## 5. Brand mark and wordmark

**What and why.** The mark is a "K" drawn as a small knowledge graph: a spine, two branches, four leaf nodes and a copper hub where they meet. It says "connected data" without a clip-art database. The wordmark is lowercase `knecta`.

<table>
<tr>
<td align="center"><img src="ux/screenshots/web-login-password-desktop-dark.png" width="420" alt="Login card with the brand lockup, dark"></td>
<td align="center"><img src="ux/screenshots/web-login-password-phone-dark.png" width="200" alt="Login on a phone, dark"></td>
</tr>
</table>

### 5.1 Web contract

File: `apps/web/src/components/navigation/BrandLogo.tsx`. Exports `BrandMark({ size = 28 })` and `BrandLogo({ label = 'Knecta' })`.

- Grid: `viewBox="0 0 120 120"`.
- Edges: one path, `M34 24V96M34 60L86 28M34 60L86 92`, stroke 10, round caps and joins, `fill="none"`, stroke = `theme.palette.primary.main`.
- Four leaf nodes, radius 11, fill = primary: (34,24), (34,96), (86,28), (86,92).
- Hub: (34,60), radius 14, fill = `theme.palette.secondary.main` (copper).
- The mark is `aria-hidden` and `focusable="false"`.
- Lockup: mark (28 px) + 8 px gap (`gap: 1`) + wordmark `knecta`, Space Grotesk 700, `1.3rem`, `letter-spacing -0.02em`, colour `text.primary`.
- The lockup is `role="img" aria-label="Knecta"`. Inside the app bar it sits in a button named **"Knecta home"** that goes to `/`.
- The mark reads its colours from the theme, so it follows light and dark automatically.

```tsx
const EDGES_PATH = 'M34 24V96M34 60L86 28M34 60L86 92';
const NODES: ReadonlyArray<[number, number]> = [[34, 24], [34, 96], [86, 28], [86, 92]];

export function BrandMark({ size = 28 }: { size?: number }) {
  const theme = useTheme();
  const stroke = theme.palette.primary.main;
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} aria-hidden="true" focusable="false">
      <path d={EDGES_PATH} fill="none" stroke={stroke} strokeWidth={10} strokeLinecap="round" strokeLinejoin="round" />
      {NODES.map(([cx, cy]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={11} fill={stroke} />)}
      <circle cx={34} cy={60} r={14} fill={theme.palette.secondary.main} />
    </svg>
  );
}
```

### 5.2 CLI contract

The CLI draws the same mark in Unicode Braille (`tools/app/src/utils/brand-mark.ts`, generated by `tools/app/scripts/render-brand-mark.mjs` from the same grid, stroke and radii). Two sizes: `large` (7 rows) and `small` (5 rows). See §12.3 for the banner.

### 5.3 Do / Don't

- Do use `BrandLogo` in the app bar and `AuthCard`. Do use `BrandMark` alone only where there is no room for the word.
- Don't recolour the hub, stretch the mark, add a box around it or write the wordmark in capitals.
- Don't edit `brand-mark.ts` by hand. Change the script and run it.

---

## 6. App shell

**What and why.** The shell is the frame around every signed-in page: a top bar, one navigation surface (a rail on tablet and desktop, a bottom bar on a phone) and the page area. People always know where they are, and a page never has to think about navigation.

<table>
<tr>
<td align="center"><b>Desktop, expanded rail</b><br><img src="ux/screenshots/web-home-desktop-dark.png" width="420" alt="Expanded rail on desktop, dark"></td>
<td align="center"><b>Phone, bottom bar</b><br><img src="ux/screenshots/web-home-phone-dark.png" width="200" alt="Bottom bar on a phone, dark"></td>
</tr>
</table>

### 6.1 Anatomy

```
┌───────────────────────────────────────────────────────────┐
│ App bar (sticky, 64 px): logo · · · · · theme ◐  avatar ▾ │
├──────┬────────────────────────────────────────────────────┤
│ Rail │ <main>  p: 3 (24 px), pb: { xs: 10, sm: 3 }       │
│ 56 / │   PageContainer → PageHeader → content            │
│ 220  │                                                    │
│ ──── │                                                    │
│ pins │                                                    │
└──────┴────────────────────────────────────────────────────┘
Phone (< 600 px): no rail; fixed bottom bar (56 px) instead.
```

Files: `components/shell/ShellLayout.tsx` (frame), `ShellAppBar.tsx`, `ShellNavigationRail.tsx`, `ShellBottomNav.tsx`, `ShellUserMenu.tsx`, `ShellWorkInProgress.tsx`, `navigation.ts` (the table), `mainVariant.ts`, `railPreference.ts`, `useVisibleDestinations.ts`, `index.ts`.

### 6.2 Breakpoints: the coupled gates

| Width | MUI key | Navigation | Rail |
|---|---|---|---|
| < 600 px | `xs` | Bottom bar (56 px) | none |
| 600–1199 px | `sm`, `md` | Rail | always collapsed: 56 px, icon over a `0.625rem` caption, tooltip with the full label |
| ≥ 1200 px | `lg`+ | Rail | expanded 220 px by default; a toggle collapses it (saved in `localStorage` key `knecta.railCollapsed`) |

Other breakpoints used in the kit: `md` (900 px) switches lists from cards to a table (`useBreakpoint().isDesktop`), and the settings hub from one to three card columns.

**The coupled gates.** These move together:

1. `ShellLayout` mounts the rail at `useMediaQuery(theme.breakpoints.up('sm'))`.
2. It mounts the bottom bar at the exact complement (`!showRail`).
3. `<main>` clears the bottom bar with `pb: { xs: 10, sm: 3 }`.
4. `ShellAppBar` uses `down('sm')` for the compact drill-down (§7.7), and `SettingsHub` uses `down('sm')` for list vs grid (§7.3).

Change one and you must change all. The navigation surface is chosen by **mounting**, not by CSS hiding, so there are never two at once.

### 6.3 The navigation table

All surfaces (rail, bottom bar, More sheet, user menu) draw from one declarative table, `NAVIGATION` in `navigation.ts`. Add, rename or gate a destination there only.

```ts
export interface ShellDestination {
  key: string;            // stable id and active-state value
  label: string;          // expanded rail, More sheet, user menu, accessible name
  compactLabel: string;   // collapsed rail and phone bar
  Icon: SvgIconComponent;
  path: string;
  permission?: string;    // hidden unless the viewer has it
  adminOnly?: boolean;    // hidden unless the viewer is an admin
  onlyWithItems?: {...};  // hidden from a person who can neither create nor reach one
  pinned?: boolean;       // foot of the rail, last on the phone
  group?: 'build';        // drawn under the group's label (DESTINATION_GROUP_LABELS)
}
```

The rail reads top to bottom: **Home** and **Chats** (asking), then the **Build** group (Connections, Semantic models, Ontologies, Data import), then **Settings** and **Administration** at the foot. "Data Agent" is called **Chats** in the navigation only; the feature, its page titles, the API and the docs keep the name Data Agent.

| Key | Label | Compact | Icon (`@mui/icons-material`) | Path | Visible when |
|---|---|---|---|---|---|
| `home` | Home | Home | `HomeOutlined` | `/` | always |
| `agent` | Chats | Chats | `ChatBubbleOutline` | `/agent` | `data_agent:read` |
| `connections` *(build)* | Connections | Connections | `StorageOutlined` | `/connections` | can create or reaches one |
| `semantic-models` *(build)* | Semantic models | Models | `AccountTreeOutlined` | `/semantic-models` | `semantic_models:read`, and can create or reaches one |
| `ontologies` *(build)* | Ontologies | Ontologies | `HubOutlined` | `/ontologies` | `ontologies:read` |
| `data-imports` *(build)* | Data import | Import | `FileUploadOutlined` | `/data-imports` | `data_imports:read`, and can create or has one |
| `settings` *(pinned)* | Settings | Settings | `SettingsOutlined` | `/settings` | always |
| `admin` *(pinned)* | Administration | Admin | `AdminPanelSettingsOutlined` | `/admin/settings` | admin (`adminOnly`) |

**Hidden without reach** (#1385). The conditions "can create or reaches one" come from one `GET /api/home/summary` per page load (`useVisibleDestinations.ts`). The browser remembers the last answer, so nothing moves on the next load. Hiding is not a refusal: a typed address opens the empty list. Administrators see everything at once.

There is **one** admin destination, **Administration**. Users, allowlist, LLM providers and system settings are cards inside it (§7), not separate navigation items.

Other fields of the navigation object:

```ts
export const NAVIGATION: ShellNavigation = {
  destinations: [/* the table above */],
  destinationRoutes: { home: ['/'], agent: ['/agent'], connections: ['/connections'],
    'semantic-models': ['/semantic-models'], ontologies: ['/ontologies'],
    'data-imports': ['/data-imports'], settings: ['/settings'], admin: ['/admin'] },
  homePath: '/',
  bottomBarOrder: ['home', 'agent', 'ontologies'], // phone priority
  settingsSurfaces: [ /* admin first, then user settings: drill-down titles */ ],
  console: { prefix: '/admin', sections: ADMIN_SECTIONS, back: { label: 'Back to Knecta', path: '/' } },
};
```

### 6.4 Active destination resolution

`resolveActiveDestination(pathname)` returns the key of the destination whose route prefix is the **longest** owner of the path. `/` owns only itself (`owns('/', p)` is `p === '/'`); any other prefix owns itself and its children on a segment boundary (`/agent` owns `/agent/ch-1`, not `/agents`). Returns `null` for a path no destination owns (nothing is drawn active). Because `admin` owns `/admin`, the Administration item stays active on every admin card page.

Visibility is decided by one function, `isDestinationVisible(destination, hasPermission, isAdmin)`; `useVisibleDestinations()` applies it. Every surface uses it.

Groups are drawn by `groupDestinations(destinations)`, which splits the visible destinations into runs that share a `group`. A group with no visible destination yields no run, so its label is never drawn over nothing.

### 6.5 App bar

- Sticky, `color="default"`, surface background, `elevation 0`, divider hairline.
- Left: the brand button (`aria-label="Knecta home"`, goes to `/`, focus outline 2 px primary, offset 2).
- Right: theme toggle (`IconButton`, `aria-label="toggle theme"`), then "N running" while the person's own work runs (§6.8a), then the user menu.
- No hamburger: the rail is always there from `sm` up and the bottom bar below it.
- **Compact drill-down** (below `sm`, on a settings route only): the brand is replaced by a **Back** arrow (`aria-label="Back"`) and the page title (`h6`, weight 600, `noWrap`). The theme toggle is hidden there; "N running" and the avatar stay. See §7.7.

### 6.6 Rail

<table>
<tr>
<td align="center"><b>Collapsed (768 px tablet)</b><br><img src="ux/screenshots/web-rail-collapsed-tablet-dark.png" width="300" alt="Collapsed rail on a tablet"></td>
<td align="center"><b>Console mode (admin, expanded)</b><br><img src="ux/screenshots/web-admin-hub-desktop-dark.png" width="460" alt="Console rail with Back to Knecta and grouped admin cards, dark"></td>
</tr>
</table>

Contract (`ShellNavigationRail.tsx`):

- `<nav>`; `aria-label="Main navigation"` (or `"Console navigation"` in console mode).
- Width `RAIL_WIDTH_EXPANDED = 220`, `RAIL_WIDTH_COLLAPSED = 56`. Surface background, 1 px right border in `divider`, `position: sticky`, `top: 64`, `height: calc(100dvh - 64px)` (with a `100vh` fallback), scrolls inside itself, `overflowX: hidden`.
- Expanded = `lg` and up **and** not collapsed by the user. Between 600 and 1199 px it is always collapsed, whatever the saved preference.
- Preference: `useRailPreference()` reads and writes `localStorage` key `knecta.railCollapsed` (`'true'` or `'false'`). Absent means expanded. A default is never written back. A storage error is ignored.
- Row (`RailRow`): `ListItemButton` as a router link, `selected` when active, `aria-current="page"`, `aria-label` = full label, `borderRadius: 1`. Selected row = MUI `selected` background, primary-coloured icon and caption; other rows use `text.secondary`.
- Collapsed row: icon (`fontSize="small"`) over a `0.625rem` caption (`compactLabel`), centred; wrapped in a tooltip (`placement="right"`) with the full label. Long captions are ellipsised (visible in the tablet screenshot: "Connec...", "Ontolog...").
- Expanded row: icon (40 px column) and label (`body2`, no wrap).
- **Build group.** Expanded: a small group label "Build" (the console rail's subheader style: `0.65rem`, weight 700, uppercase, `text.disabled`) above the first `build` destination. It is a `ListSubheader`, not a link, and names its list (`aria-labelledby`). Collapsed: a `Divider` in its place (56 px cannot hold the label); the list keeps `aria-label="Build"`. No label or divider when the viewer has no build destination.
- Pinned destinations (Settings, Administration) sit at the foot under a `Divider`, in a list with `aria-label="Settings and administration"`.
- Toggle (desktop only, `lg`+): a small `IconButton` at the bottom under a divider; `ChevronLeft` when expanded (`aria-label="Collapse navigation"`), `ChevronRight` when collapsed (`aria-label="Expand navigation"`), `aria-expanded` set.
- Width transition: `shorter`, off under `prefers-reduced-motion`.

**Console mode.** On a route under `navigation.console.prefix` (`/admin`) **and** with the rail expanded, the rail swaps its content:

1. A **Back to Knecta** row (`ArrowBack` icon, goes to `/`).
2. A divider.
3. The visible cards of `ADMIN_SECTIONS`, grouped under their group labels (People & access, AI, Platform), one row per card with the card's own icon and title.
4. The active row is the card whose `path` is the **longest** prefix of the current path.

Cards are filtered by the same function as the hub (`visibleSettingsSections`), so the rail never lists a card the hub would hide. A card without a `path` or with `disabled` is not drawn. Collapsed, the rail stays the normal rail (56 px cannot hold card titles), with Administration active.

### 6.7 Phone bottom bar and More sheet

<table>
<tr>
<td align="center"><b>Bar with More active</b><br><img src="ux/screenshots/web-settings-hub-phone-dark.png" width="200" alt="Bottom bar: Home, Chats, Ontologies, More"></td>
<td align="center"><b>More sheet</b><br><img src="ux/screenshots/web-phone-more-sheet-phone-dark.png" width="200" alt="The More bottom sheet"></td>
</tr>
</table>

Contract (`ShellBottomNav.tsx`):

- `Paper elevation={3}`, `position: fixed`, bottom, `zIndex: theme.zIndex.appBar`. Inside it a `BottomNavigation` (56 px) with `showLabels`, `aria-label="Main navigation"`.
- **At most 4 actions** (`DEFAULT_MAX_ITEMS = 4`), including More. Five labelled tabs do not fit at 360 px.
- Order (`orderForBottomBar`): the keys in `bottomBarOrder` first (`home`, `agent`, `ontologies`), then the rest in table order, **pinned items last**.
- If more destinations are visible than the limit, the bar draws the first **3** and a **More** action (`MoreHoriz` icon, `aria-label="More destinations"`, `aria-haspopup="dialog"`). With 4 or fewer visible destinations there is no More.
- Tab label = `compactLabel`; the accessible name = the full `label`.
- More opens a bottom `Drawer`: 16 px top corners, `maxHeight: 70vh`, bottom padding `env(safe-area-inset-bottom)`, a "More" subtitle (`subtitle2`, an `h2`), then the remaining destinations (icon, full label, `selected` + `aria-current` when active), the build ones under the same "Build" group label as the rail (a list named by it) and the pinned ones after a divider. Choosing one closes the sheet.
- Active state: the destination's tab is selected if it is in the bar; **More** is selected if the active destination is in the sheet; nothing is selected (value `false`) on a route no destination owns.
- Example for an admin: bar = Home, Chats, Ontologies, More; sheet = Build: Connections, Semantic models, Data import; then Settings, Administration. For a viewer without admin rights the sheet lacks Administration.

### 6.8 User menu and full-bleed main

<table>
<tr>
<td align="center"><b>User menu</b><br><img src="ux/screenshots/web-user-menu-desktop-dark.png" width="460" alt="User menu open on Connections"></td>
<td align="center"><b>Full-bleed chat (phone)</b><br><img src="ux/screenshots/web-agent-phone-dark.png" width="200" alt="Data Agent full-bleed on a phone, dark"></td>
</tr>
</table>

**User menu** (`ShellUserMenu.tsx`): a 32 px `Avatar` button (`aria-label="Account menu"`; initials, or the profile image). The menu (`minWidth 200`, anchored bottom right) shows: name (`subtitle2`, "No name set" if empty) and email, a divider, **every visible destination except Home** (icon + full label), a divider, **Logout**. It renders nothing without a signed-in user.

**Commit line:** the last row of the menu, below Logout, is a small caption with the short commit this web bundle was built from (`buildInfo.commitShort`, from `config/buildInfo.ts`), or "Not recorded" when the build did not record one. For a viewer who may see the About card (`system_settings:read`, decided with the same `canSeeCard` as the hub) it is a link to `/admin/settings/about`; for everyone else it is plain text. It is one line, so an operator can tell which build a person is looking at without opening a page. See §9.7d.

**Main variants** (`mainVariant.ts`):

| Variant | When | Behaviour |
|---|---|---|
| `padded` (default) | every ordinary page | `<main>` pads 24 px (`p: 3`) |
| `full-bleed` | chat (Data Agent), canvases | the page calls `useShellMainVariant('full-bleed')`; `<main>` drops its padding and becomes a flex column |

The variant is reset when the page unmounts. The bottom padding that clears the phone bar applies in both variants.

A full-bleed page fills the window exactly and only its inner region scrolls. Use the constants from `ui/bottomBar.ts` (`APP_BAR_HEIGHT = 64`, `BOTTOM_BAR_HEIGHT = 56`, `SAFE_AREA_BOTTOM = 'env(safe-area-inset-bottom, 0px)'`, `aboveBottomBar(gap)`). The inner region's scrollbar comes from the theme (§3.6):

```ts
// DataAgentPage.tsx: phone app bar = theme toolbar height (56) + the bar's 1 px border
const phoneAppBar = `${(typeof theme.mixins.toolbar.minHeight === 'number' ? theme.mixins.toolbar.minHeight : BOTTOM_BAR_HEIGHT) + 1}px`;
sx={{
  height: {
    xs: `calc(100dvh - ${phoneAppBar} - ${BOTTOM_BAR_HEIGHT}px - ${SAFE_AREA_BOTTOM})`,
    sm: `calc(100dvh - ${APP_BAR_HEIGHT}px)`,
  },
  flex: 'none', minHeight: 0, minWidth: 0, overflow: 'hidden',
  mb: -3, // take back <main>'s bottom padding
}}
```

### 6.8a Work in progress

`ShellWorkInProgress.tsx`: the signed-in person's own background work, on every page (`GET /api/jobs/mine`; mock 9 in `docs/ux/mocks/long-running-work/`). It is part of the shell, not a destination: nothing in `NAVIGATION`.

- **Button** before the avatar: outlined pill, "3 running"; below `sm` the icon and the number only, 44 px high. Its accessible name is "3 running, show work in progress". Hidden while nothing runs, also when something finished today; it stays while the panel is open, so the last job ends in front of the person.
- **Panel:** a popover (400 px) under the button; below `sm` a full-width bottom sheet. It is a `dialog` named "Work in progress" that holds lists of links, not a `menu`: its rows have several lines and two headed lists. Tab moves through it; Escape or Close gives the focus back to the button.
- **A running job:** what it does, the percentage, what it works on, a thin bar and the step line ("Step 2 of 6 · Describe tables and fields").
- **Finished today:** what ended since the start of today in the person's time zone, last ended first: an icon, the outcome and the name, and the time; or, for work that ended short, the next action ("Try again", "Continue", "See why").
- **Every row is one link**, at least 44 px high, to the page that shows the job. The action is part of that link and starts nothing by itself.
- **Reading it** (`hooks/useMyJobs.ts`): `usePolling` every 5 s while something runs or the panel is open, else every 60 s, and not in a hidden tab. It also asks when the panel opens and when a request answers 202, or 201 outside the Data Agent (`services/workStarted.ts`, called by the API client), so the button appears as soon as a page starts work.
- **Failures are quiet.** The header never shows an error and keeps the last count. After 3 failed polls the open panel shows the connection notice (§9.9). Job types that the API could not read give one line at the foot: "Some work could not be listed right now."
- **Words:** `components/shell/workInProgressText.ts`. A new kind of job gets its words there; one it does not know reads "Working".

![The Work in progress panel under the header button, with three running jobs and what finished today, dark](ux/screenshots/web-work-in-progress-desktop-dark.png)

Screenshots: `work-in-progress`, `work-in-progress-button` and `work-in-progress-incomplete` in `scripts/ux-screens/web.mjs`.

### 6.9 Do / Don't

- Do add destinations only in `NAVIGATION`. Do gate with `permission` or `adminOnly`.
- Do keep the four coupled gates together (§6.2).
- Don't render the rail and the bottom bar together, hide one with CSS, or add a hamburger or a drawer.
- Don't compare paths in a surface to decide "active": call `resolveActiveDestination`.
- Don't use `100vh` in a page. Use the variant and the constants.

### 6.10 Acceptance checks

- [ ] At 1440 px: expanded rail. At 768 px: collapsed rail. At 390 px: bottom bar. Never two surfaces.
- [ ] A viewer without a permission does not see that destination in the rail, the bar, the sheet or the user menu.
- [ ] Nested routes (`/semantic-models/m-1`) keep their parent active; `/admin/settings/users` keeps Administration active.
- [ ] The collapse choice persists across reloads; the 600–1199 px rail ignores it.
- [ ] No page scrolls by 1 px (the app bar is 64 px including its border from `sm` up).
- [ ] On `/admin/*` at 1440 px the rail shows Back to Knecta and the grouped cards.

---

## 7. Settings and administration UX

**What and why.** Settings used to be one long page with tabs. Now there are two **hubs**: **Settings** (`/settings`) for the person, and **Administration** (`/admin/settings`) for admins. A hub is a searchable, grouped set of cards. Each card opens its own page. People find a setting by name, pages stay short, and a new setting is one entry in a list. Both hubs are the same component with a different list.

<table>
<tr>
<td align="center"><b>Settings hub, desktop</b><br><img src="ux/screenshots/web-settings-hub-desktop-dark.png" width="420" alt="Settings hub on desktop"></td>
<td align="center"><b>Settings hub, phone</b><br><img src="ux/screenshots/web-settings-hub-phone-dark.png" width="200" alt="Settings hub on a phone as a drill-down list"></td>
</tr>
</table>

### 7.1 The registry (one declaration, four readers)

Files: `components/settings/registry.ts` (types and helpers), `config/userSettingsSections.ts`, `config/adminSections.ts` (the data). The hub, the console rail, the app bar's drill-down title and the route guard **all read the same arrays and call the same helpers**, so they cannot disagree about what exists and who may see it. `registry.ts` imports nothing from the app (types only) to avoid import cycles; the section files import only icons and types.

```ts
export interface SettingsCardDef {
  title: string;
  description: string;
  Icon: ElementType;              // an @mui/icons-material component
  path?: string;                  // no path = declared but not routed: drawn inert
  permission?: string | string[]; // an array needs ANY ONE; [] admits nobody
  adminOnly?: boolean;
  disabled?: boolean;             // drawn as "Coming soon", never clickable
  alwaysShow?: boolean;           // visible whatever the permissions (still subject to search)
}
export interface SettingsSectionDef { label: string; cards: SettingsCardDef[] }
export type CanSeeCard = (card: SettingsCardDef) => boolean;
```

Helpers (all exported from `registry.ts`):

| Helper | Signature | Behaviour |
|---|---|---|
| `cardPermissionGranted` | `(permission, hasPermission) => boolean` | none = allowed; string = need it (`''` = allowed); array = any one; `[]` = nobody |
| `cardVisibility` | `(hasPermission, isAdmin) => CanSeeCard` | `alwaysShow` → true; `adminOnly && !isAdmin` → false; else `cardPermissionGranted` |
| `visibleSettingsSections` | `(sections, can, query = '') => SettingsSectionDef[]` | filters cards by `can` and by a case-insensitive **title** match of `query`; drops empty sections |
| `settingsCardForPath` | `(sections, pathname) => SettingsCardDef \| null` | the card with the **longest** `path` that owns the pathname on a segment boundary |
| `settingsPageTitle` | `(sections, hubPath, hubTitle, pathname) => string \| null` | `null` if not under the hub; the card title, or `hubTitle` for the hub or an unregistered child |
| `settingsCard` | `(sections, path) => SettingsCardDef` | the card routed exactly at `path`; **throws** if none (a page names its own card) |

Hook: `useCanSeeCard()` builds `CanSeeCard` from `usePermissions()` (`hasPermission`, `isAdmin`). Every settings surface asks this one function.

### 7.2 The two registries (current content)

User settings (`USER_SETTINGS_SECTIONS`; hub `/settings`, title "Settings", subtitle "Your profile, appearance and AI preferences."):

| Group | Card | Description | Icon | Path | Gate |
|---|---|---|---|---|---|
| Account | Profile | Your display name, picture and time zone. | `PersonOutline` | `/settings/profile` | none |
| Account | Appearance | Light, dark or follow your system. | `PaletteOutlined` | `/settings/appearance` | none |
| Account | Sign-in and security | How you sign in to Knecta, and where you are signed in. | `SecurityOutlined` | `/settings/security` | none (own account only) |
| Account | Access tokens | Personal access tokens for the API, CLI and scripts. | `KeyOutlined` | `/settings/tokens` | none (own tokens only) |
| AI | AI model | The model your new questions start with. | `SmartToyOutlined` | `/settings/ai-model` | none; the card shows only with two or more models |
| AI | AI usage | The tokens you used and your daily limit. | `BarChartOutlined` | `/settings/ai-usage` | none (shows only the viewer's own figures) |
| AI | Connected apps | AI apps you allowed to use your account, such as ChatGPT, Claude or Copilot. | `LinkOutlined` | `/settings/connected-apps` | none (acts only on the viewer's own grants) |

Administration (`ADMIN_SECTIONS`; hub `/admin/settings`, title "Administration", subtitle "Users, access, AI providers and platform settings."):

| Group | Card | Description | Icon | Path | Gate |
|---|---|---|---|---|---|
| People & access | Users | Add people, see how each one signs in, and help someone who is locked out. | `PeopleOutline` | `/admin/settings/users` | `users:read` **and** admin |
| People & access | Groups | Teams you share ontologies, semantic models, connections and AI models with. | `GroupsOutlined` | `/admin/settings/groups` | `users:read` (changes need `users:write`) |
| People & access | Access review | Everything that can be shared, its owner and who can reach it. | `PolicyOutlined` | `/admin/settings/access-review` | `rbac:manage` (the switches need `system_settings:write`) |
| People & access | Allowlist | The email addresses allowed to sign in. | `PlaylistAddCheckOutlined` | `/admin/settings/allowlist` | `allowlist:read` |
| People & access | Authentication | Sign-in methods and password rules. | `LockPersonOutlined` | `/admin/settings/authentication` | `system_settings:read` (saving the password rules needs `system_settings:write`; the password switch is the super administrator's) |
| AI | LLM providers | The AI providers, their models and who can use each model. | `MemoryOutlined` | `/admin/settings/llm-providers` | `llm_providers:read` **and** admin |
| AI | Agent configuration | Per-provider model parameters for the Data Agent and the Semantic Model Agent. | `TuneOutlined` | `/admin/settings/agents` | `system_settings:read` |
| AI | Semantic models | How semantic models are generated. | `SchemaOutlined` | `/admin/settings/semantic-models` | `system_settings:read` (saving needs `system_settings:write`) |
| AI | Ontology Doctor | When check-ups of the ontologies run, and their limits. | `MonitorHeartOutlined` | `/admin/settings/ontology-doctor` | `system_settings:read` (saving needs `system_settings:write`) |
| AI | Value index | Let the Data Agent match filter terms to the values columns store. | `ManageSearchOutlined` | `/admin/settings/value-index` | `system_settings:read` (saving needs `system_settings:write`) |
| AI | Deep research | Set the limits of a researched report with evidence. | `TravelExploreOutlined` | `/admin/settings/deep-research` | `system_settings:read` (saving needs `system_settings:write`) |
| AI | Web search | Let the Data Agent search the web for outside context. | `PublicOutlined` | `/admin/settings/web-search` | `system_settings:read` (saving needs `system_settings:write`) |
| AI | AI clients (MCP) | Let ChatGPT, Claude and Copilot connect over MCP, and manage their OAuth clients. | `ExtensionOutlined` | `/admin/settings/ai-clients` | `oauth_clients:read` |
| AI | Benchmarks | Measure the Data Agent and the ontology behind it. | `FactCheckOutlined` | `/admin/settings/benchmarks` | `benchmarks:read` (Run checks, New benchmark and Install need `benchmarks:run`; Install also `ontologies:write`) |
| AI | Answers | See what people asked, check the answers and save the good ones as verified queries. | `QuestionAnswerOutlined` | `/admin/settings/answers` | `data_agent:diagnostics` (the Settings tab also `system_settings:read`) |
| AI | AI usage | Tokens by person, feature, model and token type. | `BarChartOutlined` | `/admin/settings/ai-usage` | `ai_usage:read` (**Set daily cap** on the page of one person needs `users:write`) |
| AI | Token budgets | Daily token caps and how long usage is kept. | `SpeedOutlined` | `/admin/settings/token-budgets` | `system_settings:read` (saving needs `system_settings:write`) |
| Platform | Interface | Interface options for every user. | `DashboardCustomizeOutlined` | `/admin/settings/interface` | `system_settings:read` |
| Platform | Sample data | Install Adventure Works to try Knecta, and remove it again. | `DatasetOutlined` | `/admin/settings/sample-data` | `system_settings:read` (installing and removing need the write and delete permissions of the routes) |
| Platform | Change history | How long Knecta keeps the versions of semantic models and business ontologies. | `HistoryOutlined` | `/admin/settings/change-history` | `system_settings:read` (saving needs `system_settings:write`) |
| Platform | API reference | Show or hide the documentation of the API. | `ApiOutlined` | `/admin/settings/api-reference` | `system_settings:read` (saving needs `system_settings:write`) |
| Platform | About | Which commit of the source code is deployed here. | `InfoOutlined` | `/admin/settings/about` | `system_settings:read` |

Why LLM providers needs admin **and** `llm_providers:read`: every role can read the enabled providers (the chat's model picker), so the admin page also needs the admin role, as its edits need `llm_providers:write`. Why Users needs `adminOnly` too: keep the card list and the API in agreement (`GET /api/users` enforces `users:read`).

**Rule for new admin cards:** the card's `permission` must be the permission the page's API enforces, so the hub never shows a card whose page would deny the viewer.

### 7.3 The hub component

File: `components/settings/SettingsHub.tsx`. Props: `{ sections: readonly SettingsSectionDef[]; title: string; subtitle?: string }`. Nothing in it names a surface.

Layout (top to bottom): `PageContainer` (default width) → `PageHeader` (title, subtitle) → search field → one `<section>` per visible group (an `overline` heading rendered as `<h2>`, then the cards).

- **Search:** `TextField size="small"`, placeholder and accessible name `Search settings`, search icon at the start, a **clear** button (`aria-label="Clear settings search"`) only when there is text. Width 100% on phone, max 420 px from `sm`. No debounce (the list is in memory). It matches card **titles** only.
- **No match:** a `role="status"` line: `No settings match “{query}”.`
- **A group with no visible cards is not drawn** (no bare headers).
- **From `sm` (600 px) up: card grid.** `Grid` with `xs=12 sm=6 md=4` (1, 2, then 3 columns). Each card is an outlined `Card` with a `CardActionArea` holding: icon (40 px, primary), title (`subtitle1`, `<h3>`, weight 600), description (`body2`, secondary text). Cards are equal height.
- **Below `sm`: drill-down list.** A `List` of rows (min height 48 px, divider under each): primary icon (small), title, then a `ChevronRight`. Descriptions are not shown on a phone.
- **Inert card** (`disabled` or no `path`): grid card at 60% opacity with a **Coming soon** chip and `aria-disabled="true"`; list row disabled with the same chip.

<table>
<tr>
<td align="center"><b>Admin hub, dark</b><br><img src="ux/screenshots/web-admin-hub-desktop-dark.png" width="420" alt="Administration hub, desktop, dark"></td>
</tr>
<tr>
<td align="center"><img src="ux/screenshots/web-admin-hub-phone-dark.png" width="200" alt="Administration hub, phone, dark"></td>
</tr>
</table>

### 7.4 Card page frame

**What and why.** Every card page looks the same: a header with the card's title and description, a link back to its hub, then the form.

File: `components/settings/SettingsPage.tsx`.

```tsx
<SettingsPage
  card={settingsCard(SECTIONS, '/settings/appearance')}   // title + description come from the registry
  back={{ to: '/settings', label: 'Settings' }}
  width="narrow"                                          // default; use 'wide' for admin tables
  meta={<>...status line...</>}                           // under the title
  primary={...}>                                          // optional PageAction
  {children}
</SettingsPage>
```

- Renders `PageContainer width` → `PageHeader title={card.title} subtitle={card.description} back=...`.
- **On a phone the `back` link is omitted.** The app bar already shows a back arrow and the title; two ways back on a small screen look like two destinations.
- Width: `narrow` for user forms, `wide` for admin tables. System-settings pages default to `wide`.

Frames that wrap it (all in `pages/`):

| Frame | For | Adds |
|---|---|---|
| `pages/settings/UserSettingsFrame.tsx` | Profile, Appearance, AI model | `useUserSettings()`, `CardSkeleton rows={2}` on first load, `ErrorBanner`, save feedback; passes `{ settings, isSaving, update…, succeed, fail }` to its child |
| `pages/admin/AdminSettingsPage.tsx` | Users, Allowlist, LLM providers | an outlined `Paper` (`p: { xs: 2, sm: 3 }`, `minWidth: 0`) around the page, left out with `panel={false}` when the page has cards of its own (LLM providers); `primary` is the page's main action; exports `ADMIN_BACK = { to: '/admin/settings', label: 'Administration' }` |
| `pages/admin/SystemSettingsFrame.tsx` | Agent configuration, Semantic models, Ontology Doctor, Value index, Deep research, Web search, Token budgets, Interface, API reference, Change history | `useSystemSettings()`, skeleton, `ErrorBanner`, read-only notice, "Last updated by" line, save feedback, an outlined `Paper` (`panel={false}` for a page with cards of its own: Change history); passes `{ settings, disabled, save, saveAgentConfig }` |

A card page is tiny:

```tsx
// pages/settings/AppearanceSettingsPage.tsx
export default function AppearanceSettingsPage() {
  return (
    <UserSettingsFrame path="/settings/appearance">
      {({ settings, isSaving, updateTheme, succeed, fail }) => (
        <ThemeSettings
          currentTheme={settings.theme}
          disabled={isSaving}
          onThemeChange={async (theme) => {
            try { await updateTheme(theme); succeed('Theme updated'); }
            catch (err) { fail(err, 'Failed to update theme'); }
          }}
        />
      )}
    </UserSettingsFrame>
  );
}
```

<table>
<tr>
<td align="center"><b>Appearance, desktop</b><br><img src="ux/screenshots/web-settings-appearance-desktop-dark.png" width="420" alt="Appearance card page, desktop"></td>
<td align="center"><b>Appearance, phone</b><br><img src="ux/screenshots/web-settings-appearance-phone-dark.png" width="200" alt="Appearance card page, phone, with app-bar drill-down"></td>
</tr>
<tr>
<td align="center"><b>Users</b><br><img src="ux/screenshots/web-admin-users-desktop-dark.png" width="420" alt="Administration, Users, dark"></td>
<td align="center"><b>LLM providers</b><br><img src="ux/screenshots/web-admin-llm-providers-desktop-dark.png" width="420" alt="Administration, LLM providers"></td>
</tr>
</table>

### 7.5 How to add a settings card (step by step)

1. **Pick the registry.** A per-person setting goes in `config/userSettingsSections.ts`; an admin setting goes in `config/adminSections.ts`. Pick or add a group (`label`).
2. **Add the card** to the group's `cards`: `title` (sentence case, short), `description` (one sentence, ends with a full stop), `Icon` (an outlined `@mui/icons-material` icon), `path` (under the hub path), and the gate: `permission` = the permission the page's API enforces; add `adminOnly: true` if the page is admin-only.
3. **Create the page** in `pages/settings/` or `pages/admin/`. Wrap it in the right frame (`UserSettingsFrame`, `AdminSettingsPage` or `SystemSettingsFrame`) with `path="<the card path>"`. The title, description and back link come from the registry; do not retype them.
4. **Lazy-load and route it** in `App.tsx`: `const XPage = lazy(() => import('./pages/…/XPage'));` and `<Route path="…" element={<XPage />} />`. Admin routes go **inside** the `RequireSettingsCard` layout route (§7.9).
5. **Save feedback:** use `succeed('…')` and `fail(err, '…')` from `useSaveFeedback` (§7.8). Never write your own snackbar.
6. **Nothing else to wire.** The hub, search, console rail row, app-bar drill-down title and route guard pick the card up from the registry.
7. **Test:** the hub lists the card for a permitted viewer and hides it for another; the URL redirects to the hub for the viewer who may not see it.

Do / Don't:
- Do give every card a `path` that starts with its hub path (the longest-prefix helpers rely on it).
- Don't register a card with `path` but without a route (it would 404 to the fallback). Use no `path` (or `disabled: true`) for "Coming soon".
- Don't copy permission strings into the page. The registry is the single source.

### 7.6 Permissions model

- The **hub** and the **`RequireSettingsCard` guard** read the same card permissions through the same `useCanSeeCard()` check. The hub never shows a card whose page would deny the viewer, and a hidden card's page is not reachable by typing the URL.
- Visibility, in order: `alwaysShow` → visible. `adminOnly` and the viewer is not admin → hidden. Otherwise the `permission` gate: none = visible; string = needs it; array = needs any one; empty array = nobody.
- **`adminOnly` plus `permission` means both** (e.g. LLM providers: admin AND `llm_providers:read`).
- The guard is a **layout route**:

| Where the viewer is | Card visible | Result |
|---|---|---|
| A card page | yes (and not `disabled`) | the page (`<Outlet />`) |
| A card page | no, or `disabled` | redirect (replace) to the hub, or to `fallbackPath` (default `/`) if the hub shows nothing |
| The hub | at least one card visible | the hub |
| The hub | nothing visible | redirect (replace) to `fallbackPath` |

```tsx
<RequireSettingsCard sections={ADMIN_SECTIONS} hubPath={ADMIN_HUB_PATH} fallbackPath="/" />
```

- Only the admin routes are wrapped today. The user cards have no gate, so their routes are plain routes. If you add a gated user card, wrap those routes in `<RequireSettingsCard sections={USER_SETTINGS_SECTIONS} hubPath={USER_SETTINGS_HUB_PATH} />`.
- The UI is a convenience. The API enforces the same permissions on every endpoint.

### 7.7 Console-mode rail and compact drill-down

**Console mode** (desktop): see §6.6. Under `/admin` with the expanded rail, the rail lists "Back to Knecta" and the admin cards by group, so an admin can jump between cards without returning to the hub.

**Compact drill-down** (below `sm`): there is no rail, so the hub **is** the navigation and the app bar shows where you are.

| On phone, at... | App bar shows | Back arrow goes to |
|---|---|---|
| `/settings` | "Settings" | `/` (home) |
| `/settings/appearance` | "Appearance" | `/settings` |
| `/admin/settings` | "Administration" | `/` |
| `/admin/settings/users` | "Users" | `/admin/settings` |
| any other route | the brand lockup, theme toggle, avatar | n/a |

Implementation: `resolveDrillDown(surfaces, pathname, homePath)` in `shell/navigation.ts` returns `{ title, upPath }` or `null`. `NAVIGATION.settingsSurfaces` lists the surfaces most specific first (admin, then user settings). **Up one level, never `navigate(-1)`:** history-relative back breaks when the user arrived by a deep link, a redirect or an OAuth callback, and "back" would leave the app. The title is resolved without a permission check (the route guard denies an unpermitted page, and naming the page the user is on leaks nothing).

### 7.8 Save feedback and read-only state

- `useSaveFeedback()` returns `{ succeed(message), fail(error, fallback), feedback }`. Render `feedback` once in the page. It draws a success snackbar (3 s) and an error snackbar (5 s, `Alert severity="error"`, closable). `fail` shows the error's own message if it has one, else the fallback.
- Copy: success = past tense, short ("Theme updated", "Profile updated", "Settings saved"). Failure = "Failed to …".
- **Read-only (system settings).** `SystemSettingsFrame` computes `canWrite = hasPermission('system_settings:write')`. Without it the page still renders (the viewer has `system_settings:read`), `disabled` is passed to every control, and the header shows: *"Read-only: you can view these settings but not change them."* If `settings.updatedBy` exists it also shows *"Last updated by {email} on {date}"* (`body2`, secondary text, `overflowWrap: anywhere`). `disabled` is also true while a save is in flight.
- First load: `CardSkeleton rows={2}`. Load error: `ErrorBanner`.

### 7.9 Route table (settings, admin and old addresses)

All inside `<Route element={<ConfirmProvider><ProtectedRoute /></ConfirmProvider>}>` → `<Route element={<ShellLayout />}>` in `App.tsx`.

| Path | Page | Guard | Notes |
|---|---|---|---|
| `/settings` | `UserSettingsHubPage` | none | hub; redirects the old anchors below |
| `/settings/profile` | `ProfileSettingsPage` | none | |
| `/settings/appearance` | `AppearanceSettingsPage` | none | |
| `/settings/security` | `SignInSecurityPage` | none | password, linked single sign-on accounts, sessions |
| `/settings/tokens` | `AccessTokensPage` | none | personal access tokens |
| `/settings/ai-model` | `AiModelSettingsPage` | none | `/settings/ai-provider` redirects here |
| `/settings/ai-usage` | `AiUsageSettingsPage` | none | The viewer's own tokens and daily limit (§9.7o); the period lives in the address |
| `/settings/connected-apps` | `ConnectedAppsPage` | none | list of the viewer's grants, MCP URL with copy |
| `/admin/settings` | `AdminSettingsHubPage` | `RequireSettingsCard` | hub |
| `/admin/settings/users` | `UsersPage` | `RequireSettingsCard` | The row menu's "Set daily token cap" opens `DailyTokenCapDialog` |
| `/admin/settings/groups` | `GroupsPage` | `RequireSettingsCard` | |
| `/admin/settings/access-review` | `AccessReviewPage` | `RequireSettingsCard` | The filters and the page are in the address |
| `/admin/settings/allowlist` | `AllowlistPage` | `RequireSettingsCard` | |
| `/admin/settings/authentication` | `AuthenticationPage` | `RequireSettingsCard` | sign-in methods, password rules, first administrator |
| `/admin/settings/llm-providers` | `LlmProvidersPage` | `RequireSettingsCard` | |
| `/admin/settings/agents` | `AgentConfigPage` | `RequireSettingsCard` | |
| `/admin/settings/semantic-models` | `SemanticModelSettingsPage` | `RequireSettingsCard` | |
| `/admin/settings/ontology-doctor` | `OntologyDoctorSettingsPage` | `RequireSettingsCard` | |
| `/admin/settings/value-index` | `ValueIndexSettingsPage` | `RequireSettingsCard` | |
| `/admin/settings/deep-research` | `DeepResearchSettingsPage` | `RequireSettingsCard` | |
| `/admin/settings/web-search` | `WebSearchSettingsPage` | `RequireSettingsCard` | the "Allow web search" switch |
| `/admin/settings/ai-clients` | `AiClientsPage` | `RequireSettingsCard` | Access switches, OAuth clients, Connect a client |
| `/admin/settings/benchmarks` | `BenchmarksPage` | `RequireSettingsCard` | Component checks, answer benchmarks, suites; polls every 5 s while work is live |
| `/admin/settings/benchmarks/suites/:key` | `BenchmarkSuitePage` | `RequireSettingsCard` (Benchmarks card) | Suite layers, changes from factory, benchmarks on the suite, Restore factory settings |
| `/admin/settings/benchmarks/new` | `NewBenchmarkPage` | `RequireSettingsCard` (Benchmarks card); the form needs `benchmarks:run` | Configure and start a benchmark with its estimate (§9.7g) |
| `/admin/settings/benchmarks/:id` | `BenchmarkDetailPage` | `RequireSettingsCard` (Benchmarks card) | One benchmark: summary, leaderboard, charts, questions, trials (§9.7h) |
| `/admin/settings/benchmarks/:id/compare/:baseline` | `BenchmarkComparePage` | `RequireSettingsCard` (Benchmarks card); Set as baseline needs `benchmarks:run` | Deltas against a baseline, fixed and broken questions (§9.7i) |
| `/admin/settings/benchmarks/:id/trials/:trialId` | `BenchmarkTrialPage` | `RequireSettingsCard` (Benchmarks card); the full trace needs `data_agent:read` | One trial: checks, SQL, grounding, model calls (§9.7j) |
| `/admin/settings/answers` | `AnswersPage` | `RequireSettingsCard` (Answers card) | What people asked about one ontology and how each answer went, and the settings tab (§9.7k); ontology, tab, period, filters and page live in the address |
| `/admin/settings/answers/:ontologyId/:messageId` | `AnswerPage` | `RequireSettingsCard` (Answers card) | One answer (§9.7l) |
| `/ontologies/:id/answers/:messageId` | `OntologyAnswerPage` | none on the route; the page needs `ontologies:write` | The same page from the ontology's Review tab (§9.7l); not an admin page |
| `/admin/settings/diagnostics` | redirect | | Old address: goes to `/admin/settings/answers` and keeps the query string |
| `/admin/settings/ai-usage` | `AiUsagePage` | `RequireSettingsCard` | The tokens of every person and their export (§9.7n); filters and page live in the address |
| `/admin/settings/ai-usage/users/:userId` | `AiUsagePersonPage` | `RequireSettingsCard` | The tokens of one person against their daily cap (§9.7n) |
| `/admin/settings/token-budgets` | `TokenBudgetsPage` | `RequireSettingsCard` | The default daily token cap, the warning level and how long usage is kept (`docs/specs/AI-USAGE.md`) |
| `/admin/settings/interface` | `InterfaceSettingsPage` | `RequireSettingsCard` | |
| `/admin/settings/sample-data` | `SampleDataPage` | `RequireSettingsCard` | §9.7m |
| `/admin/settings/change-history` | `ChangeHistoryPage` | `RequireSettingsCard` | How long versions are kept, what is always kept and what is stored (§9.7p; `docs/specs/CHANGE-HISTORY.md`) |
| `/admin/settings/api-reference` | `ApiReferenceSettingsPage` | `RequireSettingsCard` | |
| `/admin/settings/about` | `AboutPage` | `RequireSettingsCard` | §9.7d |
| `/admin` | redirect → `/admin/settings` | | old address (`replace`) |
| `/admin/users` | redirect → `/admin/settings/users` | | old address (`replace`) |
| `/admin/settings/feature-flags` | redirect → `/admin/settings/web-search` | | removed card (`replace`) |
| `/admin/settings/advanced` | redirect → `/admin/settings` | | removed card (`replace`) |
| `/settings#theme` | redirect → `/settings/appearance` | | old tab anchor, handled in `UserSettingsHubPage` |
| `/settings#profile` | redirect → `/settings/profile` | | old tab anchor |
| `*` | redirect → `/` | | fallback |

Public routes: `/login`, `/auth/callback`, `/forgot-password`, `/share/:shareToken`, `/oauth/error`, and (development only) `/testing/login`. `/activate` (device activation), `/change-password` and `/oauth/consent` are protected but outside the shell.

### 7.10 Do / Don't

- Do declare a card once in the registry and let every surface read it.
- Do keep card titles short; the search matches titles only.
- Do send people back one level with the hub link (or the app bar arrow on a phone).
- Don't build tabs for settings. Add a card. The one exception is the **Settings** tab of Answers (§9.7k): a feature's switches beside what they switch, saved with `system_settings:write`.
- Don't gate in the page only. The registry `permission` is the guard; the API is the authority.
- Don't call `navigate(-1)` for "back" on a settings page.

### 7.11 Acceptance checks

- [ ] `/settings` and `/admin/settings` use the same `SettingsHub` component.
- [ ] A viewer without `allowlist:read` does not see the Allowlist card in the hub or the console rail, and `/admin/settings/allowlist` redirects to the hub.
- [ ] A non-admin with `llm_providers:read` does not see LLM providers.
- [ ] Searching "prov" shows only matching cards and drops empty groups; a no-match search shows the status line.
- [ ] At 390 px the hub is a list, the app bar shows a back arrow and the page title, and the card page has no "← Settings" link.
- [ ] The old addresses and anchors in §7.9 redirect.
- [ ] Without `system_settings:write` the system pages show the read-only line and disabled controls.

---

## 8. Page kit components

**What and why.** The small building blocks that pages compose. They keep every page's header, list, empty state, error and confirmation identical, and they make the phone layout automatic. Import everything from `src/ui/index.ts`.

```ts
export { PageContainer, type PageWidth } from './PageContainer';
export { PageHeader, PRIMARY_ICON_MAX_LABEL, type PageAction, type PageActionChoice, type PageHeaderProps } from './PageHeader';
export { StatusChip, STATUS_COLOR, STATUS_ICON, isLive, isTerminal, statusLabel, type KnownStatus } from './StatusChip';
export { ConfirmDialog, ConfirmProvider, useConfirm, type Confirm, type ConfirmOptions } from './ConfirmDialog';
export { EmptyState } from './EmptyState';
export { ErrorBanner } from './ErrorBanner';
export { CATCHES_UP, ConnectionNotice } from './ConnectionNotice';
export { JobStatusCompact } from './JobStatusCompact';
export { StepProgressCard, type ProgressStep } from './StepProgressCard';
export { CardSkeleton, ListSkeleton } from './Skeletons';
export { ResponsiveList, WINDOW_CHUNK, type Column, type ListSelection, type ResponsiveListProps } from './ResponsiveList';
export { useBreakpoint, type Breakpoint } from './useBreakpoint';
export { APP_BAR_HEIGHT, BOTTOM_BAR_HEIGHT, SAFE_AREA_BOTTOM, aboveBottomBar } from './bottomBar';
export { YamlCodeEditor, type YamlLineMark } from './YamlCodeEditor';
export { SqlCodeEditor, type SqlLineMark } from './SqlCodeEditor';
// Numbers from data (§8.15): formatNumberValue, formatNumberCell, exactValueOf, fallbackFormat
// Dates and times (§8.14): the formatters of './time', the zone store and math of './timeZone'
export { DateTime } from './DateTime';
export { RelativeTime } from './RelativeTime';
export { TimeZoneNote } from './TimeZoneNote';
```

### 8.1 `PageContainer`

Purpose: the centred column of a page. `width` maps to the MUI Container `maxWidth`.

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `width` | `'narrow' \| 'default' \| 'wide'` | `'default'` | `sm` (600) / `md` (900) / `lg` (1200) |
| `children` | `ReactNode` | | |

It is a `Container` with `disableGutters` and `py: { xs: 2, sm: 3, md: 4 }`, `minWidth: 0`. `narrow`: forms and settings cards. `default`: wizards, text detail pages, the hubs. `wide`: lists, dashboards, admin tables.

```tsx
<PageContainer width="wide"><PageHeader title="Connections" />…</PageContainer>
```

Don't add side gutters (the shell pads 24 px) and don't nest containers.

### 8.2 `PageHeader` and `PageAction`

```ts
interface PageAction {
  key: string; label: string;
  Icon?: ElementType;                 // an @mui/icons-material component
  onClick?: () => void; to?: string;  // give one of them; `to` renders a router link
  color?: 'primary'|'secondary'|'inherit'|'error'|'warning'|'success'|'info';
  disabled?: boolean;
  hidden?: boolean;                   // not rendered (viewer lacks permission)
  tooltip?: string;                   // why it is disabled, or what it does
  menu?: PageActionChoice[];          // the action opens a menu of choices (Export → JSON, CSV)
  renderMenu?: (menu: PageActionMenu) => ReactNode;  // or a menu of its own, for what a flat list cannot hold
}
interface PageActionChoice { key: string; label: string; onClick?: () => void; to?: string; disabled?: boolean }
interface PageActionMenu { id: string; anchorEl: HTMLElement | null; open: boolean; onClose: () => void }
interface PageHeaderProps {
  title: ReactNode;                   // the page's <h1>; wraps, never truncates
  subtitle?: ReactNode;               // secondary text under the title
  back?: { to: string; label: string };  // "← Label" link above the title
  actions?: PageAction[];             // secondary: outlined buttons (`lesser` ones in "More"); "More" (⋮) menu on a phone
  primary?: PageAction;               // the one contained button
  variant?: 'h4' | 'h5' | 'h6';       // default 'h4'; smaller for long titles
  children?: ReactNode;               // chips or a meta line under the title
}
```

Behaviour:

- `back` is a real link (router `Link`), min height 44 px on phone. Never `navigate(-1)`.
- `primary` on a phone: an icon button (44×44) beside the title if it has an `Icon` and its label is at most `PRIMARY_ICON_MAX_LABEL` (12) characters; otherwise a full-width contained button (min height 44) under the header.
- `actions` from `sm`: outlined buttons left of the primary. On a phone: one `IconButton aria-label="More"` (`MoreVert`) opening a menu (items min height 44; `color: 'error'` items are red).
- An action with `lesser: true` is of less use than the others. With two or more of them, they are in the same "More" menu from `sm` up too, after the other buttons; one alone stays a button. Use it when the actions do not fit in one row at 1440 px. An ontology keeps **Import business model**, **Rebuild** and **Delete** there, a semantic model **Validate against Ossie**, **Import** and **Delete**; **Share** and **Export** stay buttons.
- Use `hidden: true` for an action the viewer may not use. Do not render a disabled button that can never be enabled.
- An action with `menu` is an outlined button with a drop-down arrow (`aria-haspopup="menu"`) opening its choices; an empty `menu` disables it. On a phone each choice is its own "More" item, "Export · JSON".
- An action with `renderMenu` has the same button and opens the menu it renders (**Export** of AI usage, §9.7n). On a phone it is one "More" item, and its menu opens at the More button.

```tsx
<PageHeader
  title="Connections"
  subtitle="Manage your database connection configurations"
  primary={{ key: 'new', label: 'New connection', Icon: AddIcon, to: '/connections/new', hidden: !canWrite }}
/>
```

Visible in every page screenshot in §9.

### 8.3 `ResponsiveList`

Purpose: **every list page uses it**. A table from `md` (900 px) up, a stack of cards below.

```ts
interface Column<T> {
  key: string; header: ReactNode; render: (item: T) => ReactNode;
  hideBelow?: 'lg' | 'xl';              // hide the column below this breakpoint (values stay on the card)
  align?: 'left' | 'right' | 'center'; width?: number | string;
  grow?: boolean;                       // this column grows/wraps instead of the first
}
interface ResponsiveListProps<T> {
  items: readonly T[]; columns: Column<T>[];
  renderCard: (item: T) => ReactNode;   // one item below md
  getKey: (item: T) => string;
  isHighlighted?: (item: T) => boolean; // a table row that stands out: something is happening to it
  onRowClick?: (item: T) => void;       // row click or Enter on a focused row
  selection?: ListSelection;            // { selected: Set<string>, onToggle, onToggleAll, disabledReason? }
  footer?: ReactNode;                   // pagination, "load more", a count
  'aria-label'?: string; getLabel?: (item: T) => string;
  windowAfter?: number;                 // window long lists in chunks of WINDOW_CHUNK (25)
}
```

- Table: sticky header, `size="small"`, first column grows (or the one with `grow`), others `nowrap`, a container that scrolls sideways so the page never does. Rows are focusable and open with Enter when `onRowClick` is set; clicks on controls inside a row (buttons, links, checkboxes) do not open the row.
- Cards: `<ul>` of `renderCard(item)`, 12 px gap; with `selection`, a 44 px checkbox beside each card and a "Select all" row.
- Low-value columns (Last tested, Updated, Created) get `hideBelow: 'lg'`; their values still appear on the card.
- A list of items a person can share has the columns **Owner** and **Access** (§9.1). A detail that is read together with the name, such as the host and database of a connection, is a second line under the name, not a column.
- Paging is the caller's: put `TablePagination` in `footer`. Below `md` a pagination footer wraps and does not scroll sideways.

### 8.4 `StatusChip`

`{ status: string; size?: 'small' | 'medium' }` (default `small`). One table maps every backend status to a tone, a colour and an icon; the label is the humanised status ("in_progress" → "In progress"). An ontology being deleted shows `deleting` (live tone) or `deletion_stopped` (failed tone, label "Deletion stopped"). An unknown status renders a default chip with its raw text and no icon. Full mapping in §10.1. Helpers: `statusLabel`, `isLive` (live or waiting), `isTerminal` (done, partial, failed, stopped), `STATUS_COLOR`, `STATUS_ICON`.

```tsx
<StatusChip status={model.status} />
```

Never colour a status any other way. A new backend status is added to the table in `StatusChip.tsx`, not styled in a page.

### 8.5 `EmptyState`

`{ Icon?: ElementType; title: string; body?: ReactNode; action?: PageAction; secondary?: PageAction }`. Centred, `role="status"`, 48 px icon at 70% opacity, title as `h6`-sized text, optional contained button (min height 44 on phone). `secondary` is another way to the same end: an outlined button beside the main one (on Semantic Models, **From a file** beside **New semantic model**). The two wrap on a narrow screen.

- Two kinds per list: **nothing yet** (with the create action) and **no matches** (with "Clear filters").
- Show it only after the first load finishes, so an empty list never flashes.

```tsx
<EmptyState Icon={StorageOutlined} title="No connections yet" body="Add one to start modelling."
  action={{ key: 'new', label: 'New connection', to: '/connections/new' }} />
```

### 8.6 `ErrorBanner`

`{ error: string | null; onRetry?: () => void; onClose?: () => void }`. An error `Alert` with `role="alert"`, bottom margin 16 px, and a **Retry** button when `onRetry` is given. Renders nothing for `null`. Every failed load or mutation uses it. No raw `Alert`s in pages.

**What a failed request says** (`services/http.ts`). The banner shows the `ApiError`'s message, never the browser's own text:

| Failure (`ApiError.kind`) | Sentence |
|---|---|
| No answer: the request was rejected or its body broke off (`network`) | "Knecta could not be reached. Check your connection and try again." |
| 502, 503 or 504 with no JSON `code` (`unavailable`), or the request's time limit ran out (`timeout`) | "Knecta did not answer in time. It may still be working; try again in a moment." |
| A success whose body is not JSON (`http`) | "Knecta sent an answer this page could not read. Reload the page and try again." |
| Any other error answer that gives no message (`http`; a 401 says "Unauthorized") | "Knecta could not complete the request. Try again in a moment." |

A JSON error answer keeps its own message and code. A `GET` that got no answer is sent once more after 500 ms; no other method is.

A new request, including a stream, upload or download, goes through `api` or `fetchWithSession` (with `errorFromResponse` for a non-2xx response), never a raw `fetch`: they give these errors and refresh the session on a 401.

### 8.7 `ListSkeleton` / `CardSkeleton`

`{ rows?: number }` (default 3). `role="status" aria-label="Loading" aria-busy="true"`. `ListSkeleton` draws 48 px rounded bars; `CardSkeleton` draws outlined cards with three text lines.

- **First load only.** Later refetches keep the content visible and dim it (`opacity: 0.6`) or show a thin `LinearProgress`. Never blank a loaded list.
- Spinners (`LoadingSpinner fullScreen`) are only for full-screen auth transitions and lazy-route fallbacks.

### 8.8 `useConfirm` / `ConfirmProvider` / `ConfirmDialog`

<table>
<tr><td align="center"><img src="ux/screenshots/web-confirm-dialog-desktop-dark.png" width="460" alt="Confirm dialog for deleting a connection"></td></tr>
</table>

```ts
interface ConfirmOptions {
  title: string;            // a question
  body?: ReactNode;         // what will happen, one or two sentences
  confirmLabel?: string;    // default "Confirm"; repeat the verb: "Delete"
  cancelLabel?: string;     // default "Cancel"
  destructive?: boolean;    // error-coloured confirm button; initial focus on Cancel
  requireText?: string;     // the user must type this word or name first; case counts, outer spaces do not
  size?: 'xs' | 'sm';       // default 'xs'; 'sm' for a body that is a list
  alternative?: { text: ReactNode; label: string; onSelect: () => void }; // a gentler way out under the body
}
type Confirm = (options: ConfirmOptions) => Promise<boolean>; // true on confirm; false on Cancel, Escape, backdrop; never rejects

const confirm = useConfirm();
if (await confirm({ title: 'Delete this connection?', body: 'A connection that a semantic model uses cannot be deleted.',
                    confirmLabel: 'Delete', destructive: true })) await remove(id);
```

- `ConfirmProvider` is mounted **once** around the protected routes (`App.tsx`: `<ConfirmProvider><ProtectedRoute /></ConfirmProvider>`). `useConfirm()` throws without it, so tests wrap the page in one.
- One question at a time: asking again while a dialog is open answers the earlier one `false`. Unmounting answers a pending question `false`.
- Choosing `alternative` closes the dialog (the answer is `false`) and runs `onSelect` ("Switch off instead" of deleting an ontology).
- Dialog: `maxWidth` from `size` (default `xs`), `fullWidth`. On a phone the buttons stack full width (Cancel under the confirm button, 44 px high) and the dialog goes full-screen **only** if its body does not fit the viewport.
- Never use `window.confirm` or a hand-built delete dialog.
- Giving access to everyone asks too: "Share with everyone?", "Everyone who can sign in to this Knecta will see it.", **Share with everyone** (not destructive). Any other change of access is saved without a question, because it can be taken back in the same place.

### 8.9 `useBreakpoint`

`{ isPhone (< 600 px), isTablet (600–899), isDesktop (≥ 900) }`, from the theme's breakpoints, never the user agent. Where `matchMedia` is missing (a test that did not mock it) the window reads as desktop. Tests use `mockViewportWidth` from `src/__tests__/utils/viewport.ts`.

### 8.10 `bottomBar.ts`

`APP_BAR_HEIGHT = 64`, `BOTTOM_BAR_HEIGHT = 56`, `SAFE_AREA_BOTTOM`, and `aboveBottomBar(gap = 0)` → `{ xs: 'calc(56px + gap + safe-area)', sm: 'calc(gap + safe-area)' }`. Anything pinned to the bottom of the window (a sticky action bar, a floating button) takes its `bottom` from `aboveBottomBar`, so no page carries its own magic number.

### 8.11 `AuthCard` (`components/auth/AuthCard.tsx`)

`{ title?: ReactNode; subtitle?: ReactNode; icon?: ReactNode; maxWidth?: number (420); children }`. A card centred on `background.default` (min height `100dvh`, padding 16 px) with the brand lockup on top, an optional decorative `icon` between the lockup and the title (Forgot password), an `h4`-styled `<h1>` title (same responsive size as `PageHeader`), an optional subtitle and the children. Used by `LoginPage`, `AuthCallbackPage`, `ActivateDevicePage`, `ForgotPasswordPage`, `ChangePasswordPage`, `OAuthConsentPage` and `OAuthErrorPage`. Provider sign-in buttons keep their own brand colours (the sanctioned hex exception).

### 8.12 Password fields and checklists

- **`PasswordField`** (`components/auth/`): a `TextField` with a show and hide toggle (44 px target, `aria-pressed`). `autoComplete` is required: `current-password` to sign in, `new-password` to choose one, so password managers fill or save it.
- **`PasswordRuleChecklist`** (`components/auth/`) and **`PasswordChecklist`** with its `StrengthBar` (`components/account-security/`): the live rules under a new password. Each rule has an icon and words, never colour alone.
- **A check the browser cannot make** (a common password, a rule only the server knows) reads "(checked when you save)", never a tick. A refusal from the server (400 `PASSWORD_POLICY`) marks that rule as not met.
- **`AdminPasswordField`** (`components/account-security/`): the password an administrator sets for someone else (Add user, Set a new password). Typed or filled by **Generate** (the server's random source).
- **A password shown once** is shown in clear with a copy button and a notice that it is visible only now. It lives in the dialog's component state only and is cleared on close; nothing stores, logs or re-displays it.

### 8.13 `StepProgressCard`, `JobStatusCompact`, `ConnectionNotice`

The progress of work that runs in the background: its card, its compact list form and the amber "Connection lost." notice. Rules in [§9.9](#99-long-running-work).

### 8.14 Dates and times: `ui/time.ts`, `DateTime`, `RelativeTime`, `TimeZoneNote`

**Every date the web app shows goes through `ui/time.ts`**, in the display zone: the profile time zone, else the browser's (`TimeZoneSync` feeds it from the signed-in user). No component calls `toLocale*`, `Intl.DateTimeFormat`, `Intl.RelativeTimeFormat` or the local getters and setters of a `Date`; `src/__tests__/architecture/date-formatting.test.ts` fails when one does. Formats, `formatRelative` cases and zone math: [`specs/TIME-ZONES.md`, "The shared time module"](specs/TIME-ZONES.md#the-shared-time-module).

- **A moment in a list or card:** `<RelativeTime value prefix? />` ("5 min ago", "yesterday 17:40"). **A fixed date:** `<DateTime value format="dateTime"|"date"|"time" />`. **A next or planned moment:** `format="dayTime"` ("tomorrow 06:00").
- Both show the local and UTC time in a tooltip on hover, focus and tap. Inside a link or a button pass `interactive={false}`: the two lines are then the `title`.
- **A string built outside React** (a chart label, a file name) uses a formatter (`formatFileDay` for a file name), and the component that shows it calls `useDisplayTimeZone()`.
- **A calendar day** (`YYYY-MM-DD`, such as a UTC usage day) is written with `formatCalendarDay`, which never converts it. Dates that are values of warehouse data are not converted either.
- **Over a list of times:** `<TimeZoneNote />` names the zone and links to the profile.
- Durations and countdowns are not dates and keep their own helpers.

### 8.15 Numbers from data: `ui/numberFormat.ts`

A number that comes from a result (a year, a total, a share) is written in its **column's format**, which the API works out ([`specs/NUMBER-FORMATS.md`](specs/NUMBER-FORMATS.md)). The browser's language decides the separators. Counters of the interface (rows, tokens, answers) are not data and stay `toLocaleString()`.

| Kind | Shown as | Side |
|---|---|---|
| `year` | `2023` | left, header included: a label |
| `code` | `10452` | left, header included: a label |
| `count` | `12,450` | right |
| `amount` | `12,480,350.75`, `$12,480,350.75` | right |
| `percent` | `12.5%` | right |
| `unit` | `40.5 kg` | right |
| `number` | `0.0342`, `1,234.57` | right |

- **Numbers use tabular figures**, and every cell of a column has the same number of decimals. Work the format out once per column, not per cell.
- **A column without a format** (a chat stored before formats) takes `fallbackFormat(name, values)`: a year or code by name **and** values, else decimals by size. Never a guessed percent, amount or unit.
- **A value of 1e15 or more, or text that is not a number, is shown as it is.**
- **The exact value:** when the text is rounded or has `%`, a currency or a unit, the cell has a tooltip with the raw value and the accessible name "<shown>, exact value <raw>" (`exactValueOf`). Such cells of a table share **one** tab stop; the arrow keys move between them.
- **Display only:** sorting, Copy and Download CSV use the raw value.
- **The live preview writes each cell as the final table does** (`NULL` for no value, where the table shows a dash).

```tsx
import { fallbackFormat, formatNumberCell } from '../../ui';
const format = column.format ?? fallbackFormat(column.name, values);
formatNumberCell(value, format);
```

**Charts** use the formats the API puts on the chart (`valueFormat`, a series' `format`, `xFormat` of a scatter):

- **Axis labels are short:** `compactNumber` writes 10,000 and more as `14M`, keeps a currency symbol and `%`, leaves a unit out and never shortens a year or code. `tickLabeller` adds decimals (at most 4) until no two ticks read the same, else writes them in full.
- **The full value** is in the tooltip and in the Table view, written as in the result table, with the exact value as above. Scatter tooltips name both numbers.
- **The value axis is as wide as its longest label** needs (45 to 120 px), so no label is cut.
- **Changing the chart type keeps the formats.** A chart without them (stored before) takes `fallbackFormat` over its values.

<table>
<tr>
<td align="center"><b>Line chart, desktop, dark</b><br><img src="ux/screenshots/web-agent-chart-line-desktop-dark.png" width="420" alt="A line chart of net sales by month with axis labels in millions and the full value in the tooltip, dark"></td>
<td align="center"><img src="ux/screenshots/web-agent-chart-line-phone-dark.png" width="200" alt="The same line chart on a phone, dark, with no axis label cut"></td>
</tr>
</table>

**Setting a format** (`components/semantic-models/authoring/NumberFormatInput.tsx`, #1489; mocks `ux/mocks/number-formats/`). One titled section for every editor: **Kind** (Automatic first), then only what the kind takes, then an **Example** box that follows each change. "How the value is stored" has no default: until it is chosen the group is marked, the example says why it is missing, and Save is off with the reason beside it. Two inputs share a row only where the section has room for both.

![The Number format section in the metric editor](ux/screenshots/web-semantic-model-number-format-metric-desktop-dark.png)

---

## 9. Page patterns

**What and why.** Seven page shapes cover the whole app. Pick the one that fits and fill in the kit. Each pattern shows the layout, then the rules.

### 9.1 List page (Connections, Semantic models, Ontologies, Data imports)

```
PageContainer wide
  PageHeader  title · one-line subtitle · primary "New <thing>" (hidden without write permission)
  Filter row  search + selects; stacks on phone
  ErrorBanner (Retry)
  ListSkeleton  first load
  ResponsiveList  StatusChip column · row click opens detail · pagination in footer
  EmptyState  "nothing yet" (create action) | "no matches" (Clear filters)
```

A new thing with a long form, such as a connection, has its own page (`/connections/new`, `PageContainer narrow`, `back` to where the person came from); editing a connection stays in a dialog. Row actions (test, edit, delete) are icon buttons with `aria-label="Delete connection {name}"` (and `Test connection …`, `Edit connection …`) plus a tooltip. Delete goes through `useConfirm`.

When a new thing can start in two ways, the dialog asks first, with two radio cards (icon, name, one sentence; the whole card is the target), and shows only the fields of the chosen way. "New ontology" is the example (`CreateOntologyDialog.tsx`, #1229).

<table>
<tr>
<td align="center"><b>New ontology, desktop</b><br><img src="ux/screenshots/web-ontology-new-business-desktop-dark.png" width="420" alt="New ontology dialog with From the business chosen, dark"></td>
<td align="center"><b>New ontology, phone</b><br><img src="ux/screenshots/web-ontology-new-business-phone-dark.png" width="200" alt="New ontology dialog on a phone, dark"></td>
</tr>
</table>

<table>
<tr>
<td align="center"><b>Connections, desktop</b><br><img src="ux/screenshots/web-connections-linked-desktop-dark.png" width="420" alt="Connections table with one row highlighted, dark"></td>
<td align="center"><b>Connections, phone</b><br><img src="ux/screenshots/web-connections-linked-phone-dark.png" width="200" alt="Connections as cards with one highlighted, dark"></td>
</tr>
<tr>
<td align="center"><b>Semantic models, dark</b><br><img src="ux/screenshots/web-semantic-models-desktop-dark.png" width="420" alt="Semantic models, dark"></td>
<td align="center"><b>Empty list, two ways to start, dark</b><br><img src="ux/screenshots/web-semantic-models-empty-desktop-dark.png" width="420" alt="Empty Semantic Models list with New semantic model and From a file, dark"></td>
</tr>
<tr>
<td align="center"><b>Ontologies, desktop</b><br><img src="ux/screenshots/web-ontologies-desktop-dark.png" width="420" alt="Ontologies, desktop"></td>
<td align="center"><b>Ontologies, phone</b><br><img src="ux/screenshots/web-ontologies-phone-dark.png" width="200" alt="Ontologies, phone"></td>
</tr>
<tr>
<td align="center" colspan="2"><b>Data imports</b><br><img src="ux/screenshots/web-data-imports-desktop-dark.png" width="460" alt="Data imports list"></td>
</tr>
</table>

**Owner and access** (connections, semantic models, ontologies, #1383; mock `access-control/04-ontologies-private.png`; `components/access/`). Two columns, **Owner** ("You" for your own) and **Access** (a chip, §10.1), and a filter **Owner**: All, Mine, Shared with me. The filters of a list wrap onto a second line when the window is too narrow for one, so the page never scrolls sideways. A phone card shows both under the name. An action the person may not use is hidden, never disabled. An empty filter result says that nothing matches, not that nothing exists.

**Share dialog** (#1383; mocks `03-share-connection.png`, `05-share-ontology.png`, `06-share-semantic-model.png`, `14-share-ontology-phone.png`; `ShareDialog.tsx`). Opened by **Share** in the header or the row, for the owner only. From top to bottom: person or group, level and **Add** in one row; **People with access** with the owner first; one row per person or group with its level and a remove button; **Everyone else** under a line; a note that says what the levels mean for this item. Each change is saved at once and confirmed in a snackbar; one that fails puts the row back and says why in the dialog. **Done** only closes. Below `sm` it is full screen, person and level take a row each, and every control is at least 44 px high.

<table>
<tr>
<td align="center"><b>Ontologies, owner and access</b><br><img src="ux/screenshots/web-access-ontologies-desktop-dark.png" width="420" alt="Ontologies list with owner and access columns, dark"></td>
<td align="center"><b>The same on a phone</b><br><img src="ux/screenshots/web-access-ontologies-phone-dark.png" width="200" alt="Ontologies as cards with access chip and owner, dark"></td>
</tr>
<tr>
<td align="center"><b>Share dialog</b><br><img src="ux/screenshots/web-access-share-ontology-desktop-dark.png" width="420" alt="Share dialog of an ontology, dark"></td>
<td align="center"><b>The same on a phone</b><br><img src="ux/screenshots/web-access-share-ontology-phone-dark.png" width="200" alt="Share dialog on a phone, full screen, dark"></td>
</tr>
</table>

**Groups** (Administration, #1384; mocks `01-groups.png`, `02-new-group.png`; `components/admin/groups/`). One panel: search and **New group** in one row, then Name with the description under it, Members with the count and the first names, and Edit and Delete as icon buttons. One dialog creates and edits; members are chips with a search. Delete asks first, says how many items are shared with the group and links to them.

**Access review** (Administration, #1384; mocks `12-access-review.png`, `13-change-owner.png`, `15-access-review-phone.png`; `components/admin/access-review/`). A panel with the two switches, each with its name, one sentence and the word On or Off beside it. Below it a panel with the filters (kept in the address), one line that says administrators are not counted, and the table. Access is written as "Finance analysts · Can use", one line each, at most five, then "and 3 more"; the Private chip when nobody has any. **Manage** is a small menu with Share and Change owner. An AI model (#1392) has no owner: "-" in the table, no owner on a card, and only Share in its menu. The default model always shows "Everyone · Can use". **Export** is in the header, under More on a phone. Below `sm` the filters are stacked and each item is a card.

<table>
<tr>
<td align="center"><b>Access review</b><br><img src="ux/screenshots/web-access-review-desktop-dark.png" width="420" alt="Access review with two switches, filters and the table of items, dark"></td>
<td align="center"><b>Groups</b><br><img src="ux/screenshots/web-access-groups-desktop-dark.png" width="420" alt="Groups with members and actions, dark"></td>
</tr>
<tr>
<td align="center"><b>Change owner</b><br><img src="ux/screenshots/web-access-change-owner-desktop-dark.png" width="420" alt="Change owner dialog, dark"></td>
<td align="center"><b>New group on a phone</b><br><img src="ux/screenshots/web-access-new-group-phone-dark.png" width="200" alt="New group dialog on a phone, full screen, dark"></td>
</tr>
</table>

### 9.2 Detail page (Semantic model, Ontology, Data import)

`PageContainer wide` (or none for a canvas such as the ontology graph) → `PageHeader` with `back` (to the list), title, description as `subtitle`, `StatusChip` (and meta chips) as `children`, `primary` = the main verb (e.g. "Run import"), `actions` = Export and **Delete** (`color: 'error'`, permission-gated via `hidden`, confirmed, then navigate to the list). Loading: `CardSkeleton`. A 404: `ItemNotFound` (below), never the API's message. Any other failure: `ErrorBanner` with Retry. Tabs: `variant="scrollable" allowScrollButtonsMobile`. The semantic model page addresses its tabs by URL (`/semantic-models/:id/:tab`) and shows a review progress card above them; the Metrics tab opens a detail panel (side panel on desktop, full screen on a phone). See `docs/specs/SEMANTIC-MODELS.md`, "SemanticModelDetailPage". A model over several connections names them in a header line, offers a **Connection** filter on Datasets and an **Across connections** filter on Relationships, and marks a link between two connections with a chip of words and an icon, never colour alone.

**The path from a connection to an answer** (#1508, #1509; `components/shell/{DataFlow.tsx,flowText.ts}`). The four parts have one name, question and sentence each, in `FLOW` (`flowText.ts`); page headers (`flowSubtitle`), empty lists and home read them, so no screen writes its own. `DataFlow` draws them as an ordered list in two forms:

- **Full** (ontology page, `OntologyDataFlow.tsx`): "How it fits together, with <concept> as the example", four cards with question, sentence, an example and a count, then "What do you want to change?" with one link per kind of change. The example is a concept with data and a key, chosen in code, never a data value. **Hide this** / **Show how it fits together** is remembered per person in the browser; without a choice it is closed on a phone. Nothing is read while it is hidden.
- **Strip** (semantic model page, `SemanticModelFlow.tsx`): one line with "you are here", the ontologies that use the model, **Rebuild <name>** for one that is out of date, and on each table the concepts it gives data to.

<table>
<tr>
<td align="center"><b>Ontology</b><br><img src="ux/screenshots/web-ontology-detail-flow-desktop-dark.png" width="420" alt="How it fits together on the ontology page, dark"></td>
<td align="center"><b>Semantic model</b><br><img src="ux/screenshots/web-semantic-model-flow-desktop-dark.png" width="420" alt="The strip on the semantic model page, dark"></td>
</tr>
</table>

**Page not found** (#1385; mock `access-control/09-no-access.png`; `components/access/ItemNotFound.tsx`). One page for every item with a page of its own, and for the pages under it: "Page not found", one sentence, and a button to the list. The text is the same for an unknown id and for an item that is not shared with the person, so do not add a name, a kind or a reason.

<table>
<tr>
<td align="center"><b>Page not found</b><br><img src="ux/screenshots/web-access-not-found-desktop-dark.png" width="420" alt="Page not found, dark"></td>
<td align="center"><b>The same on a phone</b><br><img src="ux/screenshots/web-access-not-found-phone-dark.png" width="200" alt="Page not found on a phone, dark"></td>
</tr>
</table>

**Semantic model without its connection** (#1383; mock `access-control/11-edit-without-connection.png`; `components/access/WarehouseAccess.tsx`). The one page where actions a person may not use stay visible: an info `Alert` under the header says what is possible, which connection is missing and whom to ask, and each action that reads the data source is disabled with the reason in its tooltip (`WarehouseAction`). In an editor the names and texts stay editable; the formula, join and query are read-only.

<table>
<tr>
<td align="center"><b>Without the connection</b><br><img src="ux/screenshots/web-access-model-without-connection-desktop-dark.png" width="420" alt="Semantic model page with a banner that names the missing connection, dark"></td>
<td align="center"><b>The same on a phone</b><br><img src="ux/screenshots/web-access-model-without-connection-phone-dark.png" width="200" alt="The same page on a phone, dark"></td>
</tr>
</table>

**Instructions for AI** (semantic model, Overview tab, #1223; `components/semantic-models/overview/AiInstructionsCard.tsx`). The second card of the tab, below **Context**: the model's own instructions and examples, which the Data Agent reads. It is not **Context**, and the form says so.

- **Reading:** instructions, then examples as a list; with nothing written, a sentence says what to write. **Edit** only with `semantic_models:write`.
- **Editing:** in the card, two labelled text areas (characters and estimated tokens under the instructions; examples one per line), then **Save** and **Cancel**. Save is off until something changed; Cancel asks before discarding a change.
- **Stale or refused save:** the typed text stays. A stale version offers **Reload**; a refused document lists its problems.
- **After a save:** "Saved as version N", and per out-of-date ontology the same notice as after a history restore, with **Rebuild ontology** (`components/ontologies/build/OutOfDateOntologyNotice.tsx`). When the API could not tell, a warning says so.

**Review order** (semantic model, #1350). **Review first** on the Overview tab (`components/semantic-models/overview/ReviewFirstCard.tsx`) lists at most five elements that need review, each a link with one line of where it comes from and why, then **Start the review**, for a person who may edit the model. The Datasets, Relationships and Metrics tabs have an **Order** select (Review first, the default, or Name), a **No source beyond names** checkbox and, in each row, a caption that says where the element comes from. The words are in `review/reviewReasons.ts`; a reason code gets its phrase there, never in a screen. Controls are 44 px high.

**Context button** (semantic models). Text that the AI reads for an action is opened by a small outlined pill labelled **Context** (32 px high, 44 px on a phone) placed next to that action: the page header, a suggestion panel, a confirm dialog. A copper dot, also said in the accessible name, means the text was changed for this request only. Its dialog reads first and edits on **Edit**, and asks whether an edit is for this request or saved for everyone. Reuse `ContextButton`; do not build another. See `docs/guides/SEMANTIC-MODEL-REVIEW.md`.

**Where this comes from** (semantic model element panels, #1348; `components/semantic-models/review/WhereFrom.tsx`, words in `provenanceText.ts`). A labelled block in the dataset detail and in the field, relationship and metric panels: one line per source, each a small secondary-coloured icon and plain words (a note, a document and its pages, a view, a SQL file or past queries with "seen in N", the database's declaration, the data). Skeleton lines while the names load; no block when nothing is known. A line that can be opened is a text button, 44 px high below `md`; a source that was removed says so and opens nothing. It opens a read-only **section dialog** (`ContextSectionDialog`): the line as title, the section heading, the text as plain text with its line breaks (never Markdown or HTML), **Close**; full screen on a phone, the scroll area focusable; a gone section is an information message, a failed read an `ErrorBanner` with Retry. In a list, say it in one short secondary line, as the run report does.

**Context card** (semantic model, Overview tab, first card, #1341; mocks `semantic-model-context-and-evidence/07-model-with-context.png` and `08-model-without-context.png`; `components/semantic-models/context/ContextCard.tsx`). A card headed **Context**, with a copper outline and a light petrol tint from the theme, and **Edit context** as its button.

- **With context:** one sentence on what it is and whether a run read it; **Your notes** in a framed monospace box (12 lines, then **Show all notes**); **Your files** as the editor's file rows, read only (six, then **Show all**); who edited last, the date and a link to History.
- **Empty:** a dashed, transparent card: "No context yet", **Add files** and **Add context**.
- **After a save:** new lines of the notes are in copper (marked up as inserted text). While new versions from an update wait, an info `Alert` says how many and a button opens them: one goes straight to the compare view, several to a list first.
- **Phone:** buttons are full width and at least 44 px high.

**Impact step** (the context dialog's step between the editor and the save, #1341; mock `10-what-the-change-affects.png`; `ContextImpactStep.tsx`). Title **Save context**. A heading says what the change affects and takes the focus; a card lists each change (kind, file name, the datasets and metrics by name, five changes and twelve names before "more"); then three radio cards, **Update only what it affects** (default), **Save only**, **Rebuild the whole model**, offering only those that can be done; a line on what is kept and that an update uses tokens; **Back**, and **Save** or **Save and update**. Use this shape when a save can rebuild other things: say what is affected before anything is written.

**Context read by a run** (#1339; mock `semantic-model-context-and-evidence/13-run-report.png`; `components/semantic-models/runs/EvidenceReport.tsx`). The run report has one card **What the agent read** (tables, notes, files, parts of files, then a sentence saying whether every step read all of it) followed in the same card by the query history of each connection (#1349), the views and the SQL files, and one card **What it could not use** (of the context, one sentence each: files not read with the reason, in the warning colour; parts that did not fit, per step; parts about tables that are not in the run; and, when Knecta could not list the other tables, that every step may have read parts about them, with the reason; then the views and SQL files, each with its reasons). Between them, **What it built and checked** (#1350, `RunReportBlocks.tsx`). Counts only; a file that cannot be named is "A file". The run's first step is **Read your context**. The size meter of a context says what will happen: every step reads all of it, or, for a large one, each step reads the notes, the general parts and the parts about its tables; a typed text too large for one call of a known window is an `ErrorBanner`, and the wizard cannot go past the step Context or start; with an unknown window a long typed text only shows a warning `Alert`. Administration > Semantic models shows the two shares as percentages.

**Your files** (the context editor, mocks `semantic-model-context-and-evidence/02-context.png` and `09-edit-context.png`). Under **Your notes**, a section titled **Your files** with **Add files** on the heading line; files can be dropped on the section (on a phone, tap only, and no drop hint). One row per file: file icon, name in bold, then size (pages for a PDF, else words, else bytes) and, not on a phone, who added it. State: while under way a live line ("Waiting to upload", "Uploading N%", "Waiting to be read", "Reading page n of m"); then a `StatusChip` **Read**, **Read in part** (with how many pages hold no text), **Cannot be read** (with one plain sentence per reason) or **Not uploaded** (with the error and **Try again** when retrying can help). A file newly added to a saved context carries a copper **New** chip. **Remove** is a word button, on a phone a close icon, 44 px. Save is disabled while a file is under way and says so.

**Dataset from a query** (`components/semantic-models/authoring/dataset/query/`). A two-step dialog, Query then Dataset: the SQL editor with **Insert a table**, **Format** and **Ask AI**, the tables the query reads, and after **Test query** the tabs Result, Checks and Columns. In the dataset editor, "Test query" says its outcome under the buttons, in a live region next to **View results**, and the result (or the error) scrolls into view when the test ends. Behaviour: `docs/specs/SEMANTIC-MODELS.md`, "Testing a dataset query".

![A tested dataset query in the New dataset from a query dialog, with its first rows and hidden email values, dark](ux/screenshots/web-semantic-model-query-dataset-tested-desktop-dark.png)
*A passed test: read-only chips, the tables read, and the first rows with the sensitive column hidden.*

<table>
<tr>
<td align="center"><b>Semantic model detail</b><br><img src="ux/screenshots/web-semantic-model-detail-desktop-dark.png" width="420" alt="Semantic model detail"></td>
</tr>
<tr>
<td align="center"><b>Semantic model, Metrics review, dark</b><br><img src="ux/screenshots/web-semantic-model-metrics-desktop-dark.png" width="420" alt="Metrics review with the metric panel, dark"></td>
</tr>
<tr>
<td align="center"><b>Metrics list, phone, dark</b><br><img src="ux/screenshots/web-semantic-model-metrics-list-phone-dark.png" width="200" alt="Metrics list on a phone, dark"></td>
<td align="center"><b>Metric panel, phone, dark</b><br><img src="ux/screenshots/web-semantic-model-metrics-phone-dark.png" width="200" alt="Metric panel full screen on a phone, dark"></td>
</tr>
<tr>
<td align="center"><b>Ontology detail, dark</b><br><img src="ux/screenshots/web-ontology-detail-desktop-dark.png" width="420" alt="Ontology detail, dark"></td>
</tr>
<tr>
<td align="center"><b>Ontology detail, phone, dark</b><br><img src="ux/screenshots/web-ontology-detail-phone-dark.png" width="200" alt="Ontology detail on a phone, dark"></td>
</tr>
<tr>
<td align="center"><b>Mapping view, dark</b><br><img src="ux/screenshots/web-ontology-mapping-desktop-dark.png" width="420" alt="Mapping view, dark"></td>
<td align="center"><b>Physical view, dark</b><br><img src="ux/screenshots/web-ontology-physical-desktop-dark.png" width="420" alt="Physical view, dark"></td>
</tr>
<tr>
<td align="center"><b>Selected concept, dark</b><br><img src="ux/screenshots/web-ontology-highlight-desktop-dark.png" width="420" alt="A selected concept with its neighbours lit and the rest faded, dark"></td>
</tr>
</table>

**Ontology build** (ontology detail, #695; `components/ontologies/build/OntologyBuildCard.tsx`; every word in `buildText.ts`). Its card sits above the tabs; the card, its list form and the polling are the shared ones of [§9.9](#99-long-running-work). Particular to a build:

- A completed build shows no card; if it skipped its search steps for lack of an embedding provider, the page shows one info line and the chip stays Ready. A `partial` or `failed` one keeps it, with a warning or error border, what is missing and one sentence with a next action per error code (never the raw code).
- A partial build offers **Retry from step N** and **Open the graph**. A failed one offers **Try again** and **Delete**, and the header then hides **Rebuild** and **Delete**. Retry, try again and delete need their permission (`ontologies:write`, `ontologies:delete`). A build started on the page moves the focus to the card.
- In a list, a running build shows the percentage, a thin bar and the step under the chip; a partial or failed one, one line. Delete is blocked while a build runs: the button stays focusable (`aria-disabled`) and its tooltip says "You can delete it when the build ends". An ontology that is not ready shows "–" for its counts.
- A failed ontology keeps its tabs; the Graph tab is an `EmptyState`, "No graph was built". Node and relationship chips show only when `ready`.

![The build progress card at step 2 of 5 with a percentage, a bar and the five named steps, dark](ux/screenshots/web-ontology-build-running-desktop-dark.png)
*The build progress card while a first build runs.*

**Ontology deletion** (#751; `components/ontologies/deletion/`; words in `deletionText.ts`). The same card ([§9.9](#99-long-running-work)) replaces the tabs: the header keeps the chip and who started it; a stopped one offers **Continue deleting** and **Back to Ontologies**. On the list, a row being deleted is highlighted, with chip, percentage, bar and step. The confirmation (`DeleteOntologyBody.tsx`) opens at once with skeletons, then the counts, and works without them.

Screenshots (`web-<name>-<desktop|phone>-<light|dark>.png`): `ontology-delete-confirm`, `ontology-delete-confirm-no-counts`, `ontologies-deleting`, `ontology-delete-running`, `ontology-delete-stopped`, `ontologies-deleted`, `semantic-model-in-use`.

<table>
<tr><td align="center"><b>Deletion confirmation, dark</b><br><img src="ux/screenshots/web-ontology-delete-confirm-desktop-dark.png" width="420" alt="Confirm dialog with what is deleted and what stays, dark"></td><td align="center"><b>Deletion progress, phone, dark</b><br><img src="ux/screenshots/web-ontology-delete-running-phone-dark.png" width="200" alt="Deletion progress on a phone, dark"></td></tr>
<tr><td align="center"><b>Semantic model in use, dark</b><br><img src="ux/screenshots/web-semantic-model-in-use-desktop-dark.png" width="420" alt="A semantic model that ontologies use is not deleted, dark"></td><td align="center"><b>Stopped deletion, dark</b><br><img src="ux/screenshots/web-ontology-delete-stopped-desktop-dark.png" width="420" alt="A stopped deletion, dark"></td></tr>
</table>

**History tab** (semantic model, #1173; `components/history/`; see `docs/specs/CHANGE-HISTORY.md`, "The screens"). `HistoryList` shows the recorded versions, newest first, and needs only the read permission. It takes the layer (`{ layer: 'model' | 'business', id }`), so a business ontology shows the same list. Top to bottom: the filters Person, Kind of change, Period (last 90 days unless changed) and an element search, all kept in the address; `TimeZoneNote`; the list; the pager; and one line that says where history starts and what is kept. "What changed" is one sentence built from codes and counts (`versionSentence.ts`): a new action needs its sentence there. Chips are outlined words: "Current", "Before import", "Before restore", "Ontology built", "Pinned: name". Below `md` the versions are cards; below `sm` the three selects move into a **Filters** sheet and the search stays on the page.

![The History tab of a semantic model with filters, the time zone line and eight versions with what changed, who, when and how many elements, dark](ux/screenshots/web-semantic-model-history-desktop-dark.png)
*The version list, with the current version highlighted.*

<table>
<tr>
<td align="center"><b>Versions as cards, phone, dark</b><br><img src="ux/screenshots/web-semantic-model-history-phone-dark.png" width="200" alt="Versions as cards on a phone, dark"></td>
<td align="center"><b>Filters sheet, phone, dark</b><br><img src="ux/screenshots/web-semantic-model-history-filters-phone-dark.png" width="200" alt="Filters of the version list in a sheet on a phone, dark"></td>
</tr>
</table>

Each row has **View**, and the header **Compare two versions**; both only read, so everyone who sees the list has them.

**Version, comparison and element history** (#1174; the same folder). Three pages under the History tab, each with a back link to it. Every view takes the layer and its addresses (`HistoryPaths`), so a business ontology mounts the same ones.

- **One version** (`VersionView`): who and when, with UTC beside it; the sentence and the chips of the list; **Pin this version** with a name (write permission only; **Unpin** asks first). Left, the elements in two groups, "Changed in this version" and "Affected, not changed"; right, the open element with its diff, **History of this metric** and "Used by, today". A count that is not known says so and is never shown as none.
- **Two versions compared** (`CompareView`): two version selects with a swap button, a sentence with the counts, and the same list and element.
- **One element** (`ElementHistoryView`): its versions as a timeline, beside a comparison of one of them with the current version. The panels of the Datasets, Relationships and Metrics tabs link here.

**Diff view** (`DiffView`): one element before and after, field by field. Use it wherever two states of an element are compared.

- Texts, formulas, queries and lists are compared line by line, in two panes headed "Formula · version 47" and "Formula · version 48". Below `sm` they are stacked, before first. `layout="single"` puts both sides in one pane.
- A removed line has the error tint, "−" and the hidden word "Removed"; an added one the success tint, "+" and "Added". Never colour alone.
- Review status and check are their usual chips, before and after with an arrow; when they did not change they are shown once.
- More than 10 lines in a row without a change are folded, with **Show every line**. At most 400 lines are drawn at once, with **Show more lines**. When more than a million pairs of lines would have to be compared, the changed part is shown whole and a sentence says so (`lineDiff.ts`).
- When nothing that can be shown differs, a sentence says so: "This metric reads the same in both."

Below `md` the list of elements opens from **All N elements**, and the comparison of an element from **Compare with current**; below `sm` both are full-screen sheets.

![One version of a semantic model: the changed metric with its formula and description before and after, the metric whose check went back, and what uses it, dark](ux/screenshots/web-semantic-model-version-desktop-dark.png)
*One version, with the diff view.*

![The timeline of one metric beside the comparison of version 47 with the current version, dark](ux/screenshots/web-semantic-model-element-history-desktop-dark.png)
*One element through time.*

<table>
<tr>
<td align="center"><b>Two versions compared, dark</b><br><img src="ux/screenshots/web-semantic-model-compare-desktop-dark.png" width="420" alt="Two versions compared, with a dataset query and its folded lines, dark"></td>
<td align="center"><b>One version, phone, dark</b><br><img src="ux/screenshots/web-semantic-model-version-phone-dark.png" width="200" alt="One version on a phone, before above after, dark"></td>
<td align="center"><b>Comparison sheet, phone, dark</b><br><img src="ux/screenshots/web-semantic-model-element-history-compare-phone-dark.png" width="200" alt="A version of a metric compared with the current one in a sheet on a phone, dark"></td>
</tr>
</table>

**Restore** (#1175; the same folder). Everything that restores opens a preview first (`RestoreElementDialog`, `RestoreModelDialog`; full screen below `sm`), and nothing is written before its button is pressed. `useRestore` holds the open preview and what the last restore did; a page places its `dialog` and `notice`. Needs the write permission: without it no restore is shown.

- **Where it starts:** "Restore this metric" on the page of a version (as it was before or after that change), "Restore this one" in the history of an element, "Restore the whole model to version N" on the page of a version, and **Restore** on a row marked "Before import". None is offered for how the element is now, or from a version where it was not there.
- **Preview:** the version it comes from, "What will change" (`DiffView`, now against then) or "Changes that will be undone" with the counts per kind, "What else it touches", a reason, and "Restore as version N". A whole restore has a warning button, and **Open version N** for a person who wants single elements only.
- **What else it touches:** one row each, an outlined word and a sentence (`restoreText.ts`). A check that did not run or did not finish says so. Verified queries are never called valid here: a restore does not validate them.
- **Refused:** the reason in plain words, with what to do first, and the button off. **Changed meanwhile:** the preview is made again and says so; nothing is restored without a new click. **No answer:** it says that it is not known whether it was stored, with **Look again**.
- **After it** (`RestoredNotice`, above the page, takes the focus): the new version with **Undo**, a warning per ontology that is out of date with **Rebuild ontology** (`OutOfDateOntologyNotice`; asks first), and the verified queries with **Validate now**, each then "Passed", "Disabled" or "Not validated". Rebuilding and validating need `ontologies:write`; others read who can do it. Undo opens a preview of the version before. An element that was not there before has no Undo, because no version can bring back its absence: the notice names what a person can do in the web app: reject it, clear the context, remove a relationship in the YAML of its concept, or, for a concept or a mapping, restore the whole business ontology to the version before.

![The preview of restoring a metric: the formula, description and synonyms now and then, and what else it touches, dark](ux/screenshots/web-semantic-model-restore-element-desktop-dark.png)
*What a restore would do.*

![After a restore: the new version with Undo, an ontology to rebuild and two verified queries, one passed and one disabled, dark](ux/screenshots/web-semantic-model-restored-validated-desktop-dark.png)
*After it, with the verified queries validated.*

<table>
<tr>
<td align="center"><b>The whole model, dark</b><br><img src="ux/screenshots/web-semantic-model-restore-whole-desktop-dark.png" width="420" alt="The preview of restoring a whole model, with the versions it undoes and the counts per kind, dark"></td>
<td align="center"><b>Preview, phone, dark</b><br><img src="ux/screenshots/web-semantic-model-restore-element-phone-dark.png" width="200" alt="The preview of a restore on a phone, full screen, dark"></td>
<td align="center"><b>Refused, phone, dark</b><br><img src="ux/screenshots/web-semantic-model-restore-refused-phone-dark.png" width="200" alt="A restore that cannot be done, with the reason, on a phone, dark"></td>
</tr>
</table>

**History tab of an ontology** (#1176; `components/ontologies/business/BusinessHistoryPanel.tsx`, `VersionPanel.tsx`). The same list, pages and restore, for the business layer. **View** opens a drawer from the right (640 px, full width below `sm`) that groups the version by concept: the name with "Added", "Changed" or "Deleted", the restore and history buttons, then Definition, Mapping and Relationships in `DiffView layout="single"`. When several concepts changed, they are listed first. The preview of a deleted concept has a switch for the relationships of other concepts; turning it makes the preview again.

![The History tab of an ontology with six versions of the business layer, dark](ux/screenshots/web-ontology-history-desktop-dark.png)
*The versions of the business layer.*

<table>
<tr>
<td align="center"><b>A deleted concept, dark</b><br><img src="ux/screenshots/web-ontology-history-deleted-desktop-dark.png" width="420" alt="The panel of a deleted concept over the version list, dark"></td>
<td align="center"><b>A changed concept, dark</b><br><img src="ux/screenshots/web-ontology-history-changed-desktop-dark.png" width="420" alt="The panel of a concept whose description changed, dark"></td>
</tr>
<tr>
<td align="center"><b>Restore preview, dark</b><br><img src="ux/screenshots/web-ontology-history-restore-desktop-dark.png" width="420" alt="The preview of restoring a deleted concept, with the switch for the relationships of other concepts, dark"></td>
<td align="center"><b>After it, dark</b><br><img src="ux/screenshots/web-ontology-history-restored-desktop-dark.png" width="420" alt="The list after a concept was restored as a new version, dark"></td>
</tr>
</table>

**Doctor tab** (ontology detail, OD.8; `components/ontologies/doctor/`; see `docs/specs/ONTOLOGY-DOCTOR.md`, "Web"). The last tab, after History, for `ontologies:read`; its badge counts the breaking findings of the last check-up and is absent at 0. Top to bottom: a pill bar (Diagnosis, History, Schedule, Export), the verdict card with the run buttons (`ontologies:write`), four cards "What was examined", severity filters, and the findings grouped by business concept ("Whole ontology" last). A finding card puts the recommended treatment, with one button, beside the finding from `md` and under it below. A severity is a `StatusChip`, so it always has its word.

**Full examination** (OD.10) stands under **Run check-up** with a hint about its cost and time, and always asks through `useConfirm`, also when a treatment starts it. A running check-up of either tier shows the step card (`DoctorProgressCard`, words in `doctorProgressText.ts`), whose counted steps are relationships, metrics and verified queries; **Stop the check-up** asks first. A failed or cancelled one opened from History shows the step it stopped at. A quick check-up keeps its findings while the model is the same, and each says "Found by the full examination on" its date. When the model changed, the Semantic model card says that those results are older than the model. A failed poll: [§9.9](#99-long-running-work).

<table>
<tr>
<td align="center"><b>Doctor tab, dark</b><br><img src="ux/screenshots/web-ontology-doctor-desktop-dark.png" width="420" alt="Ontology Doctor diagnosis, dark"></td>
<td align="center"><b>Doctor tab, phone, dark</b><br><img src="ux/screenshots/web-ontology-doctor-phone-dark.png" width="200" alt="Ontology Doctor diagnosis on a phone, dark"></td>
</tr>
</table>

**Export a diagnosis** (OD.12; `DoctorExportButton`, `DoctorExportSection`). **Export report** above the findings opens a menu with JSON and Markdown and downloads the check-up on the screen. The **Export** pill (`&view=export`, optional `&run=<id>`; opened from a past check-up it keeps that one, and **Diagnosis** leads back to it) has **Download JSON**, **Copy JSON** and **Download Markdown**, says what the file holds and keeps a sample of the JSON collapsed. Only a completed check-up can be exported. One export runs at a time, and a snackbar says how it ended: too many exports, a check-up without a result and a missing clipboard each have their own words.

<table>
<tr>
<td align="center"><b>Export, dark</b><br><img src="ux/screenshots/web-ontology-doctor-export-desktop-dark.png" width="420" alt="Export section of the Ontology Doctor, dark"></td>
<td align="center"><b>Export, phone, dark</b><br><img src="ux/screenshots/web-ontology-doctor-export-phone-dark.png" width="200" alt="Export section of the Ontology Doctor on a phone, dark"></td>
</tr>
</table>

**One finding** (OD.9; `DoctorFindingDetail`, `?section=doctor&finding=<id>`, optional `&run=<id>` for a check-up other than the latest). Opened from **See details** or **See impact and treatment** on a card; **Back to the diagnosis** keeps the severity filter. Under a header (severity chip, concept, domain, layer, first seen, title) there are two columns from `lg` and one below it:

- **What changed in the source** (warehouse findings only): one box per object with its word, Removed, New, Changed, Not visible or Not readable. A single rename candidate is called "likely a rename", always as a suggestion the person confirms.
- **What it affects, layer by layer**: one row per kind of element (fields, relationships, metrics, concepts, verified queries, stored values) with its count and state in words. Each name links to its own screen, when the reader may open it. The findings this one explains appear as a sentence under the element they are about. A list shows its first 20 entries, then **Show all**. On a breaking finding of the latest check-up that names a dataset, field, column, relationship or metric, the last row is **Data Agent, until treated** (OD.17): what happens to questions that need it, as far as the reader may know the switch. While the switch is off, a reader with `system_settings:read` gets a link **Open the settings**.
- **Recommended treatment**: numbered steps from `treatmentSteps.ts`. Step 1 is the recommended action, with the only filled button. After it come, as the action needs them, proving the relationship again, rebuilding the ontology and a check-up to confirm. **Other options** stand under the steps. A step whose permission the reader lacks says who can do it instead of showing a button.
- **Review and apply remap** (OD.16; step 1 of a likely rename) opens `RemapFieldDialog` over the finding, with the suggested column chosen and its preview. It stays open after **Apply** with what is left to do, until the person closes it or chooses **Run a check-up** (a quick one, with `ontologies:write`). When several fields read the missing column the button is **Open the table**, because two fields cannot be pointed at the same column.

A finding has a new id in every check-up. When one ends while the page is open, the page finds the same finding again and says that it is still there, or that the check-up no longer lists it. It calls the finding treated only when that check-up tested it again (`retested.ts`); otherwise it says which check-up confirms it. An unknown id shows an `EmptyState` with a link back. A grant statement is copied, never shown, because it can name the login of the connection.

<table>
<tr>
<td align="center"><b>One finding, dark</b><br><img src="ux/screenshots/web-ontology-doctor-finding-desktop-dark.png" width="420" alt="One Doctor finding with its impact and treatment steps, dark"></td>
<td align="center"><b>One finding, phone, dark</b><br><img src="ux/screenshots/web-ontology-doctor-finding-phone-dark.png" width="200" alt="One Doctor finding on a phone, dark"></td>
</tr>
<tr>
<td align="center"><b>Remap from a finding, dark</b><br><img src="ux/screenshots/web-ontology-doctor-remap-desktop-dark.png" width="420" alt="The remap dialog over a Doctor finding, dark"></td>
<td align="center"><b>Remap from a finding, phone, dark</b><br><img src="ux/screenshots/web-ontology-doctor-remap-phone-dark.png" width="200" alt="The remap dialog on a phone, dark"></td>
</tr>
</table>

**History** (OD.11; `DoctorHistory`, `?section=doctor&view=history`, `&page=<n>`). Every check-up kept, newest first, 50 per page: when, type, started by (a person, "Schedule", "Model edit by Javier Castillo"), breaking, degraded, unknown, result and, from `lg`, duration. Below `md` each one is a card. A check-up that failed or was cancelled shows a dash, never 0. A row opens that check-up; the latest and a running one open the Diagnosis.

**A past check-up** (`DoctorPastRun`, `?section=doctor&run=<id>`). The same diagnosis as it was recorded, under the banner "You are viewing a past check-up" with **Go to the latest**. It offers nothing that runs or changes something: no run buttons, no acknowledgements, and a treatment keeps its text and links but no action button. It shows no next check-up. **Export report** stays, because it only reads, and exports the check-up on the screen. Links to a finding and the **Export** pill keep `run`.

**New and acknowledged findings** (OD.11). A finding that the check-up before did not have carries a **New** chip. Acknowledged ones leave the list and the counts and stand in **Acknowledged · n**, closed, under the last concept. On the page of a finding of the latest check-up, `DoctorAcknowledgement` (`ontologies:write`) offers **Acknowledge and snooze** for 1, 7 (default), 14 or 30 days, asked through `useConfirm`, or **Remove acknowledgement**. When only acknowledged findings are left, the verdict says "No open problems", never "No problems found"; when something also could not be checked, it says "Some things could not be checked".

<table>
<tr>
<td align="center"><b>History, dark</b><br><img src="ux/screenshots/web-ontology-doctor-history-desktop-dark.png" width="420" alt="Doctor check-up history, dark"></td>
<td align="center"><b>History, phone, dark</b><br><img src="ux/screenshots/web-ontology-doctor-history-phone-dark.png" width="200" alt="Doctor check-up history on a phone, dark"></td>
</tr>
<tr>
<td align="center"><b>Acknowledged findings, dark</b><br><img src="ux/screenshots/web-ontology-doctor-acknowledged-desktop-dark.png" width="420" alt="Diagnosis with the Acknowledged group open, dark"></td>
<td align="center"><b>Acknowledge a finding, phone, dark</b><br><img src="ux/screenshots/web-ontology-doctor-acknowledge-phone-dark.png" width="200" alt="Choosing how many days to snooze a finding on a phone, dark"></td>
</tr>
</table>

**Schedule** (OD.13; `DoctorScheduleSection`, `?section=doctor&view=schedule`; linked from "Next check-up" on the verdict card). One card with four switch rows: quick check-up, full examination, check-up after a change, email. Each row is a label of at least 44 px, and a switch saves when it is changed. A time is written in the reader's time zone with the UTC time in brackets ("every day at 00:00 (06:00 UTC)"), because the setting is in UTC. A row that has no next time, or that cannot be changed, says why under its text. Without `ontologies:write` the switches are disabled and a line says so. The times are set in Administration > Ontology Doctor.

<table>
<tr>
<td align="center"><b>Schedule, dark</b><br><img src="ux/screenshots/web-ontology-doctor-schedule-desktop-dark.png" width="420" alt="Schedule of the Ontology Doctor, dark"></td>
<td align="center"><b>Schedule, phone, dark</b><br><img src="ux/screenshots/web-ontology-doctor-schedule-phone-dark.png" width="200" alt="Schedule of the Ontology Doctor on a phone, dark"></td>
</tr>
</table>

**Links that open a screen ready to act.** The Doctor's treatments use these addresses. A link never runs or changes anything: the target keeps its own confirmation and permission.

| Address | Opens |
|---|---|
| `/ontologies/:id?section=doctor` | The Doctor tab; `&view=history\|schedule\|export` (`&page=<n>` in History), `&severity=breaking\|degraded\|inconclusive\|info`, `&finding=<id>`, `&run=<id>` (a past check-up, alone, with `finding`, or with `view=export` to export it) |
| `/ontologies/:id?section=verified&query=<id>` | Verified queries with that query first and marked; `&edit=1` also opens its edit dialog (`ontologies:write`) |
| `/semantic-models/:id/datasets?regenerate=<dataset>` (repeated) | The regenerate dialog for those datasets (`semantic_models:generate`) |
| `/semantic-models/:id?addTables=<schema.table>` (repeated), with `&source=<key>` in a model with several connections and `&database=<name>` when that source covers several databases | The dialog that adds tables (`semantic_models:generate`); "Schema changes" when the source or database cannot be told |
| `/semantic-models/:id?changes=1` | The "Schema changes" dialog (used instead of `addTables` for more than 20 tables) |
| `/semantic-models/:id/metrics?element=<key>`, `.../relationships?element=<key>` | That element's detail panel |
| `/semantic-models/:id/history/:version`, with `?element=<lineageId>` and `&page=` | One version, with that element open |
| `/semantic-models/:id/history/compare?from=&to=` | Two versions compared; without `to` the current version, without both the last two |
| `/semantic-models/:id/history/elements/:lineageId`, with `?version=` and `&page=` | One element through time, with that version compared with the current one |
| `/semantic-models/:id/elements/:elementId/history` | Goes on to the address above, from the id a panel knows |
| `/ontologies/:id?section=history`, with `&version=<n>` and `&lineage=<id>` | The History tab, with the panel of that version and concept open |
| `/ontologies/:id/history/:version`, `.../history/compare`, `.../history/elements/:lineageId` | The three history pages of the business layer, as for a semantic model |
| `/ontologies/:id/concepts/:name/history` | Goes on to the page of that concept through time |

`regenerate`, `addTables` (with its `source` and `database`), `changes` and `element` are removed from the address once read, so a reload or Back does not open the dialog again.

**Graph canvas (ontology detail, Data Agent join graph).** The graph is drawn with Cytoscape in `apps/web/src/components/ontologies/graph/` (the canvas, layout, card text, the dataset view) and `apps/web/src/components/ontologies/business/` (the business view), each loaded as its own chunk (`React.lazy`; the fallback is a centred `CircularProgress`). `GraphCanvas` knows nothing about what it draws; each view supplies elements, stylesheet, layout, legend, toolbar and an optional overlay.

- **Three views, one switch.** The Graph tab opens on **Business** (concepts), with **Mapping** (the same graph tinted by data status) and **Physical** (datasets) one click away. The view and the selected concept live in the URL (`?view=mapping&concept=Order`; Business is the default and is left out), so a view can be shared. The entry switch (Domains, Explore, Browse, Overview) chooses where the Business and Mapping views start (`?entry=`); an ontology of more than 60 concepts opens at Domains, a small one at Explore. On a phone the tab opens on Browse (the list), with a **Show graph** action.
- **Toolbar** (`business/GraphToolbar.tsx`, one for all views): entry switch, search, view switch, Fit (`fit` with 52 px padding), Zoom in and out (×1.25 around the canvas centre, within the zoom limits), Re-arrange (runs the layout again and fits), view-specific toggles (Physical: Join labels, `aria-pressed`), and a count on the right (`7 concepts · 7 relationships · 3 KPIs`; Mapping: `4 mapped · 1 partial · 1 conflicting · 1 no data`; Physical: `7 datasets · 7 joins · 3 metrics · 42 fields`). Every button has an `aria-label` and a tooltip. On a phone it collapses to the view switch, search, Fit and an overflow menu (44 px targets).

**Business view** (`business/BusinessGraph.tsx`, model `businessGraphModel.ts`, look `businessGraphStyle.ts`). It draws the neighbourhood of one concept (default: the most connected); no table or column name ever appears in it.

| Element | Drawing |
|---|---|
| Concept card | Fixed width (248 px). Bold display name (two lines at most), the description clamped to **two lines** with an ellipsis in `text.secondary`, flags as chips (at most two, then `+N`), and a status line: a dot plus its label. Border 1.5 px `primary.main`; selected: 3 px with a halo. |
| Data status | Mapped (`success`), Partly mapped (`warning`), Sources disagree (`error`), No data yet (hollow dot, **dashed border**, muted title). Colour is never the only signal: the label is always written. |
| Calculated concept | Dashed `secondary.main` border and a "Calculated" tag (ƒ icon) on the title row; no status of its own. |
| Link between two concepts | A line from the first role with an arrow, labelled with the verb of the first sentence (italic, on a `background.paper` label). Hover shows every sentence with names filled in and the multiplicity in words ("Each order is placed by at most one customer."). |
| Three or more roles | A pill holding the sentence with "…" for the roles ("closed … for … on …") and a second line counting the concepts and naming the value roles; joined to each concept (no arrow from the owner). Values are never drawn as cards. |
| Same concept twice | A loop with the verb and the role name ("feeds (downstream)"). |
| Calculated relationship | Dashed `secondary.main` line. Inherited relationship: dotted line; the hover says "Inherited from <parent>". |
| Large fan-out | A dashed group card ("14 kinds of equipment · Click to show them"); a tap fetches its members. |
| KPI | A `secondary.main` pill joined by a dashed accent line to the concept it is measured on (metric → dataset → the concept mapped to it). |
| Not connected | A side panel "Not connected to anything · N" (below the canvas on a phone) lists the first few; a tap draws that concept alone. "Show all" opens Browse filtered to the unconnected concepts. |
| No business model | `EmptyState` "No business model yet" with **Create from the semantic model** for `ontologies:write`, and a "Show the Physical view" button for everyone. |
| Business only (no semantic model, #1229) | Chips "Business only" and "No data connected", and in the Business view the steps panel (`DataSteps`, #1507): four numbered steps to an answer with data, the done one ticked, a button only on the first one not done, "See data gaps" under it. It sits above the graph, never over it, is hidden in full screen, and on a phone can be closed until the next visit. Without the right to connect, step 2 says who can. What needs data is an `EmptyState` "Starts when data is connected" with one sentence and no button (`WaitsForData`). No concepts: the panel is headed "No concepts yet" and step 1 holds **New concept**, **Add domain**, **Start from Excel** and "Download a blank template"; with the panel closed or in full screen, an `EmptyState` offers the same. |

- **Card text is HTML over the canvas** (`business/CardLabelLayer.tsx`): a canvas label has one font and colour, a card needs three. The layer draws only the cards in view, scaled with the zoom, and follows every render and viewport change; it takes no pointer events. Card size is computed in code from the same fonts, so the layout knows it. Below zoom 0.5 the layer hides and the canvas draws each card's title alone.
- **Mapping view.** Same layout and elements; cards are tinted by status (fill `alpha(status, 0.1–0.16)`, border the status colour), the description is replaced by the mapped sources in monospace (two at most, then `+N`), and every line's label adds its status ("contains · Partly mapped").
- **Legend** lists only what is drawn: Business concept, Calculated concept, KPI, Relationship, Relationship of 3 or more, Calculated relationship, Inherited relationship, Group, then the statuses present, each with a dot (hollow for No data yet).
- **Interaction.** Tap a card: select it (`?concept=`), which highlights it with its neighbours (see All views). Tap a relationship pill: it and every concept playing a role in it stay lit (not in the URL). Tap the background or press `Esc`: clear. Hover a line, a pill or a card: a hover card (`role="tooltip"`).
- **Recentring.** Double tap a card, or select it and use **Centre here** (toolbar, `CenterFocusStrong`; disabled with nothing selected or on the centre itself), or a concept in the shelf (and the Relationships rows of the concept drawer, #212): one neighbourhood request for that concept at the current depth. A chip at the top left reads "Centred on <display name>"; beside it a 1 / 2 / 3 switch sets the hops around the centre (one request per change). There is no client-side focus filter in these views: the API already returns a neighbourhood.

**Physical view** (`OntologyGraph.tsx`, model `graph/graphModel.ts`, look `graph/graphStyle.ts`; the Data Agent join graph uses the same component with its toolbar).

- **Cards, not dots.** Each node is a card sized to its text (`graphLabel.ts` wraps and clamps lines in code, measured in the body font): the display name, up to two lines, then the technical name when it differs. Datasets: rounded rectangle, 2 px `primary.main` border, semibold. Metrics: cut-corner rectangle, 2 px `secondary.main` border, so shape alone tells them apart. Card fill `background.paper`, text `text.primary`, canvas `background.default`; the selected card takes a 3.5 px `text.primary` border.
- **Fields inside cards.** Show Fields opens every dataset card (no field nodes, no has-field lines): below the names and a rule, one line per field, primary keys first marked `PK`, time fields marked `⏱`, at most 12 then `+N more`, left aligned in 11 px. A double tap opens or closes one card alone. Every field is reached through the dataset's inspector (a Fields list; each row opens the field, with Back).
- **Metric groups.** More than 6 metrics that use only one dataset collapse into one dashed cut-corner card `N metrics`; a tap lists them in the inspector, a double tap expands the group. Metrics on several datasets are always drawn.
- **Edges.** Joins: solid `text.secondary` with an arrow, labelled with their columns (`customer_id = id`; `customer_id` when both sides match; two pairs then `+N`; the relationship name when there are no columns) on a `background.paper` label at 90 %, rotated along the line, hidden when zoomed far out; the Join labels toggle hides them. Hover or select a join: its name and full column list. Metric uses: dashed `secondary.main` with an arrow. Bezier curves.
- **Search** (Autocomplete) finds a dataset or metric by display name or technical name, selects it, centres it at a readable zoom and opens the inspector.
- **Focus.** With a node selected, **Focus** (toolbar toggle, `CenterFocusStrong`, pressed while on) keeps only the nodes within 1 or 2 hops over joins and metric uses, in either direction (`GraphViewOptions.focus` in `graphModel.ts`), re-lays them out and fits. A chip "Focused on <display label>" with a clear (×) action and a 1 / 2 hop switch sit at the top left. Selecting another node moves the focus to it; a new graph resets it. Hidden below 6 datasets (a short Data Agent join graph fits on screen anyway).
- **Related datasets.** A dataset's inspector lists the datasets it joins to, with the join columns read from its side; a row selects and centres that dataset in the graph and opens it in the inspector.

**Scale views** (BO.12 #214; `business/DomainsView.tsx`, `OverviewView.tsx`, `ExploreView.tsx`, `SearchResultsPanel.tsx`, `BrowseView.tsx`, `KindTree.tsx`, `GlossaryPanel.tsx`; each view's pure model sits beside it in `*Model.ts` / `overviewLayout.ts`). None of them draws the whole ontology.

- **Domains.** One bubble per domain on the shared canvas, sized by concept count and coloured with `domainColour` from the theme (`theme/brand.ts`), the domain name always written on it (colour is never the only signal). The number on a line is the links crossing two domains; amber text names how many concepts lack data or disagree. A tap opens Explore on that domain's most connected concept. Below `sm` the bubbles are replaced by a list, one 56 px row per domain with its concept count and attention text; the bubble canvas stays for screen-reader users as a list of buttons.
- **Overview.** Every entity concept at once (#512). Two segmented switches in the toolbar, **Show** (Dots, Names, Attributes; Names up to 200 concepts, else Dots) and **Arrange** (Domain, Flow, Grid), and an outlined **Auto arrange** button that puts dragged concepts back and fits (positions are not saved); on a phone all three sit in the toolbar menu. Domain titles and names drawn over the canvas keep a fixed screen size and never overlap (at most 60 names, kept inside their domain block; a pill or card at least 48 px wide on screen carries its own, cut with an ellipsis; a name is never drawn twice). On a canvas narrower than tall (a phone), Names or Attributes with at most 60 concepts stack one per row (Flow as an indented outline); the view opens on its width at a readable zoom and the rest is panned to. Attribute cards (identifiers first, up to 4 attributes with value type, "+N more attributes") show content only with 60 or fewer concepts in view at a readable zoom; otherwise a notice with **Zoom in**. A dashed border marks a concept without a link, a thicker one the most connected of its domain. A fit never zooms in past 100%. State in `?show=` and `?arrange=`, omitted at the default. Layouts are pure (`overviewLayout.ts`), computed in a worker (`overviewLayout.worker.ts`).
- **Explore.** Search field (meaning, not keywords), results grouped Concepts, Relationships, KPIs, Rules in rank order with a "matched by" hint and a relevance bar; choosing one draws that concept's neighbourhood ("12 of 2,900 concepts", never more than 150 cards, "Show more" widens in steps of 60). A lexical answer says so. Filters (domain, hops) live in the URL.
- **Browse.** "Kinds of things" (a tree of "is a kind of"; a concept with two parents appears under both) beside a `ResponsiveList` of concepts (50 per page) filtered by domain, Calculated, Not connected and Needs attention, with a name search. On a phone the tree collapses behind a "Kinds of things" button.
- **Glossary.** A tab beside Graph and Verified queries: every concept A to Z with its domain and meaning, a letter index, "Read more", and a print layout.
- **Data gaps** (#1235; `data-gaps/DataGapsPanel.tsx`). A tab after Glossary: three `Tile` totals, selects for period, domain, kind and order (in the address), "Download list", then a `ResponsiveList` whose rows open the concept drawer. The bar in `secondary.main` compares the listed rows and its number is always written. No counts: the columns go and an info `Alert` says why. Answers from before gaps were recorded: a quiet line under the totals, with a link to Rebuild usage for `data_agent:diagnostics`. `EmptyState` "Every item has data" or "No concepts yet". Screens: `ontology-data-gaps`, `ontology-data-gaps-older-answers`, `ontology-data-gaps-not-recorded`, `ontology-data-gaps-with-data`.
- **Partial layer** (#699; `business/LayerNotice.tsx`). Above the API's safety limit, an info `Alert` "Part of this business model is not shown" gives the true totals above the graph panel views and the Glossary; links left out of a graph view are told as "Showing X of Y links". Hidden in full screen. Screens: `ontology-over-limit`, `ontology-over-limit-glossary`.

**Concept drawer** (BO.10 #212, BO.11 #213; `business/ConceptDrawer.tsx`, one `Concept*Tab.tsx` per tab).

- **Shape.** A right `Drawer` (`variant="persistent"`, so the graph stays usable beside it; selecting another card swaps the concept): 640 px from `sm`, full width below it, under the app bar and above the bottom bar. Header: the concept's display name (`h5`), a "Concept" or "Value type" chip, the mapping status, **Edit** (the concept form; `ontologies:write`, concepts only, on a phone too), Edit YAML (`ontologies:write`, not on a phone), Download and Close (44 px). `Esc` closes it and focus returns to where it was. State is in the URL (`?concept=Order&tab=data`; the Overview tab is left out).
- **Tabs** (`variant="scrollable" allowScrollButtonsMobile`, with counts where they mean something): Overview (meaning first: the description clamped and expandable, the facts grid, a few attributes and rules, KPIs), Attributes (the kind of value and a sentence), Relationships (own and inherited, each a sentence; a row recentres the graph), Rules, Data (the only tab that names tables: business item, source expression, status with the reason in words, the mapping as YAML) and YAML. Meaning first, data last.
- **Unconnected concept.** The Relationships tab opens with a notice: the concept can be found and read, but the Data Agent cannot combine it with others until a relationship is declared.
- **Phone.** The tabs scroll sideways, the YAML and the mapping are read-only with Copy and Download, and their editing entry points say "Edit on a larger screen" instead of opening the editor. Touch targets are at least 44 px and the page never scrolls sideways (`scripts/ux-screens/web.mjs` fails a phone shot whose page is wider than the window).

**Concept form** (BF.4 #1231; `business/conceptForm/`). A concept written in the words of the business, with no YAML and no table name.

- **Openers.** "New concept" in the graph toolbar (in the "More graph tools" menu on a phone) and "Edit" in the concept drawer, both with `ontologies:write`. Anything inside `OntologyGraphPanel`, such as an empty state, opens it with `useConceptForm().openNew()`.
- **Shape.** A modal right `Drawer`, 680 px from `sm`, the whole screen below it, with its buttons always in view at the bottom. Fields: Name, Domain (`ConceptDomainPicker`), What does it mean?, Also called, then rows for Attributes (name, kind of value, Identifier) and Relationships, read as a sentence: *Supplier* **holds** *Contract*. On a phone each row stacks. Every target is 44 px high.
- **Concept search.** The other end of a relationship is searched on the server as you type. `Create "Contact person"` is offered only when no concept has that name; the concept is created by name only, in the same save.
- **Keyboard.** Focus starts at Name, goes to a new row when one is added and to the first field with a problem after a refused save. Enter in a text field does not save.
- **Problems.** Each problem of the API is under its field; one that belongs to no field is in an `Alert` above. Nothing typed is lost: when the model changed meanwhile the form offers **Load the new state** or **Keep my text**, and without an answer from the server it says that nobody can tell whether the concept was saved. Leaving with unsaved changes asks through `useConfirm`.
- **Not shown.** Rules, what it is a kind of and the like are named in an info `Alert` with a link to the YAML tab; saving keeps them. Other names of attributes alone are only a remark under the attributes, because nearly every generated concept has them.
- **Removing.** The data mapping stays as it is, except that a removed attribute or relationship takes its link to data with it. The form names what the save removes and has **Put back**; when the data is found by it, the API refuses and the reason is shown there.
- **Saved.** A confirmation links to the new version in the history, or says that nothing changed. "Save and add another" keeps the form open for the next concept, in the same domain. Screens: `ontology-concept-form`, `-relationships`, `-edit`, `-remove`, `-problems`, `-saved`.

**Connect data** (BF.10 #1237; `connect/`, `ConnectDataPage`). How business concepts get their data: choose a semantic model once, then confirm one concept after the other.

- **Opener.** "Connect data" is the first action of the ontology page, with `ontologies:write` and `semantic_models:read`, while the ontology is ready. Without a semantic model it opens the dialog; with one it leads to the matching screen, for the concepts that still have no data. The notice "N concepts are not mapped to data" leads there too: **Choose the data** is its main action, and **Map from the semantic model** the lesser one, with a sentence that it maps by name without asking about each concept. Without `semantic_models:read` the notice has only the second.
- **Dialog** ("Choose a semantic model"). Radio cards of the ready models, each with "N tables from" its connections. **Reviewed** is shown only when no element of the model is left to review. "What happens next" says that the concepts stay as they are (with none, they are drafted from the model) and that tables and connections can be added later. A warning says that there is no switching to another model later, with **Open <model>** in a new tab. **Create a semantic model** follows for those who may. A model is chosen beforehand only when there is just one, and the button reads "Use <model>".
- **Progress.** The usual build card on the ontology page. A failed build offers **Try again**, never a second connection. When it ends, the person who started it is taken to the matches. A build that lost a part keeps them on the page, where the card names the step and offers another try.
- **Matching screen** (`/ontologies/:id/connect?concept=Supplier`). The concepts without data at the left, each with a state in words and an icon: confirmed, look again, to check, no table found. At the right, the chosen one: its table with the strength and the reasons, a field for each attribute, a join for each relationship. Everything can be changed, or left as "no data yet". The strength chips are "Strong match", "Check this one", "No match" and "Your choice"; the table's own chip comes first, because a field can be sure while the table is not.
- **Choosing the table** (OSL.2 #1505; `connect/TableChooser.tsx`). The concept shows its table, the connection and **Change table** (or **Choose a table**). The dialog "Which table holds …?" lists the suggested tables first, then every table the graph has, by connection; the connection filter and the group titles appear only when the model reads two or more. The search looks in table names and in the fields already read. Highlighting a table reads its fields (keys first, at most 8) and what it is joined to. **Use this table** or **Leave without data**; nothing is saved on the server. A group is drawn 50 rows at a time. Arrow keys move through the list. On a phone the dialog is full screen and the preview is a second screen. Focus returns to the button that opened it. A model the reader may not use shows one group, "Tables", and no connection. A table made from a query has a neutral `StatusChip` "From a query" in words (`connect/FromQueryChip.tsx`), in the suggestions, the list, the preview and beside the chosen table on the concept; the query is never shown.
- **No table fits** (OSL.3 #1506; `connect/TableNotHere.tsx`). A concept without a table shows no table line and no Confirm, but three choices in words: **Choose a table**, **Open semantic model** (the table is not there), or do nothing (no data yet). Someone who may not edit the semantic model is told to ask a person who can, and gets no link; a model they may not see is not named. The chooser has the same way out at its bottom.
- **There and back** (OSL.3). The link is `/semantic-models/<id>?addDataset=1&forOntology=<id>&forConcept=<name>`. "Add table" then says "You need this for the concept …", with both names read from the API, never taken from the address; when they cannot be read, or the ontology is built on another model, nothing is said. After a save the model page offers **Go back to …**, which opens the concept on the matching screen.
- **The model changed** (OSL.3). With `graph: out_of_date` the matching screen shows the out-of-date notice with the number of new tables and **Rebuild ontology**. The build card takes its place while the graph is rebuilt; a failed build offers **Try again** there. Choices are kept, and one whose table is gone is dropped with a sentence that says so. `graph: unknown` shows nothing.
- **Reasons** are sentences in `connectText.ts`. A code that is not in it shows nothing: it must not look like an explained match. A join whose key is in the other table says that questions can then also bring in the other concept.
- **Nothing is confirmed beforehand.** Each concept has its own **Confirm**; one button connects all the confirmed ones in one write. A relationship is sent only when the other concept has data or is confirmed too, and the row says so. Before the last button the screen counts the attributes and relationships that are left out, and says that they are added later in the Data tab: a connected concept does not come back here.
- **Kept.** Choices stay in this browser, for this person and ontology, until they are applied: names only, never a value. Two tabs share them, concept by concept. A field or a join is kept with its table. A confirmed concept whose suggestion or relationships changed since asks to be looked at again.
- **Someone else.** A 409 loads the latest state, keeps the choices that still hold and says that nothing was connected. The problems of a 422 are shown at their concept.
- **Phone.** First the list, then one concept per screen, with the fields stacked. Back leads to the list.
- **Focus.** A button that disappears hands the focus on. The matching screen opens at its title; **Confirm** leads to **Next**, or to "is confirmed" when nothing is left; **Take back** to **Confirm**; **Not this table** to the choice of a table; a refused write to its notice; the last button to the green `Alert`. What takes the focus is no live region as well: it would be read twice.
- **Afterwards.** The ontology page shows a green `Alert`: how many items now have data, which concepts still have none, and a link to the version in the history. It stays over a reload until it is closed. Screens: `ontology-connect-*`, `ontology-connected`.

**YAML, editing and downloads** (concept drawer, BO.11 #213; `business/ConceptYamlTab.tsx`, `YamlDocumentEditor.tsx`, `ConceptMappingEditor.tsx`, `DownloadMenu.tsx`, `downloads.ts`, `components/excel/`).

- **One editor.** Every YAML in the app uses `ui/YamlCodeEditor` (CodeMirror, YAML highlighting, theme mode, line marks in the gutter with the line tinted `error`/`warning` at low alpha). Never add a second editor library.
- **YAML tab.** A scope switch "This concept" / "Whole ontology" / "Its mapping", read-only, with Copy. The whole ontology is read-only here and says so: whole-document changes go through **Import business model** (page action, `ontologies:write`), **YAML or JSON** in its first choice: the window of the Excel import. Pick the ontology file (and, if wanted, a data links file), Merge or Replace, **Check the file**; the check lists what will change and the problems, then the data links that cannot be used, and **Import** is offered only for a check without errors ("Data links" below).
- **Editing** (`ontologies:write`; "Edit YAML" in the header, or Edit in the tab). A `warning` banner "Editing YAML · Unsaved changes · checked against the ontology spec as you type". 400 ms after the last keystroke the text is parsed (a syntax error is flagged on its line and never sent) and checked with `POST /business/validate`; problems of this concept are flagged on the line of their `conceptPath`, and listed below ("1 problem · line 28", the message with the suggested name). Save is disabled while there is an error; warnings do not block. Under the buttons: "Saving changes the business model only. The data mapping is not touched." A stale version (409) shows "Someone else changed this concept" with Reload and Keep my text. Leaving with unsaved edits (another card, close, another tab or view) asks through `useConfirm` ("Discard your changes?"). After a save a toast says what happened, with the number of other concepts a rename rewrote, and the drawer and graph reload. **Edit mapping** on the Data tab opens the same editor on the concept mapping.
- **Download** (header button) is a menu: "This concept" as YAML or JSON, then "Whole model, as YAML | JSON": Ontology, Mapping, Semantic model. Each item shows the file it saves (`Customer.yaml`, `<model>.ontology.yaml`, `<model>.mapping.yaml`, `<semantic model>.semantic_model.yaml`). Viewers can view and download, not edit.

**Data links** (`components/excel/DataLinks.tsx`, region "Data links"; YAML, JSON and Excel files of an ontology). The changes come first, then the links.

- A file of **another** or an unknown semantic model, with at least one link that fits: a warning with the file's and the ontology's model and version, and two radio cards, **Leave them out** (the default for another model) and **Use the ones that fit**.
- Without a semantic model: "n data links are not imported." and why. In every case **See the n data links** opens the list: concept, column, value and reason.
- After an import that left links out, the card of the finished import says so once, with **Choose a semantic model** or **Connect data**.
- **Connect data** marks the semantic model the last imported file named: "Named in your file" (kept in the browser, per person and ontology).

**Export** of an ontology opens a window, not a menu (`components/ontologies/package/ExportOntologyDialog.tsx`, #1513): radio cards **Complete package**, **Excel workbook**, **Separate files** (YAML and JSON buttons for the ontology, the data links and the semantic model) and **RDF**, with the footer button naming what happens. A choice the person may not use is off and says why. It is full screen below `sm`. The package is followed by the export card with its own words.

**All views.**

- **Layout.** Layered, top to bottom (dagre), or around the centre where layers would hide lines (`docs/ONTOLOGY-EXPERIENCE.md`, §4.1 and the Physical view of a large model), one connected component at a time; the components are then shelf-packed into rows that follow the canvas shape, so unconnected cards never form one long row. The same graph gives the same picture on every load. The view fits the canvas (52 px padding) on first render, when nodes are added and on resize, until the user pans or zooms; turning a switch off keeps their zoom.
- **Legend.** Lists only the kinds on screen, with swatches drawn like the cards and edges. It is a strip under the drawing in every view and at every width: it takes height and never covers a node. When its height changes, the drawing is fitted again unless the person moved or zoomed it.
- **Neighbour highlight** (`graph/graphHighlight.ts`, applied by `GraphCanvas`, so every view and the Data Agent join graph get it). The selected node keeps its closed neighbourhood (itself, its lines and the cards at their other ends); everything else takes the `faded` class (opacity 0.18, the HTML card text too) and the lines inside it the `highlighted` class (a slightly thicker line). With nothing selected, hovering a card previews the same highlight (pointer only). A tap on the background, or `Esc` while the graph has the keyboard, clears it. It is applied with classes on the instance, never by rebuilding the elements: no re-layout, no flicker.
- **Empty.** A graph with nothing to draw shows the kit `EmptyState`, not a blank canvas.
- **Colour.** Every colour comes from the theme (`graphStyle.ts`, `businessGraphStyle.ts`); no hex or rgba literal in the graph files.

### 9.3 Wizard (New semantic model, New data import)

`PageContainer default`, `PageHeader` with `back`. Stepper horizontal from `sm`, vertical or `alternativeLabel` on a phone. Step buttons: Back (text) + Next (contained). On a phone they stack full width, 44 px high, main action on top.

**New semantic model** differs: `PageContainer wide`, five steps, and a side panel of hints beside the step. A table picker of the dataset editor and the column panel are in `components/semantic-models/tables` (`TableList`, `TablePager`, `TableSearchField`, `ColumnPreviewDrawer`). Its last step, the run page and the regeneration dialog show a run with the same view (`components/semantic-models/runs/RunProgressView.tsx`): the step card ([§9.9](#99-long-running-work)), the collapsed **Activity** log and, on a page, what the run covers. Over several connections it adds the relationships found so far in a second column from `lg`.

**The table picker** (step Tables, #1343; `docs/specs/SEMANTIC-MODELS.md`) is the pattern for choosing many things from a list too long to walk:

- **Search first.** One search box, then scope buttons that show their value ("Database Any of 196") and open a menu or a filterable, paged list; a filter that is on or off is a toggle chip. A filter that cannot work for what is chosen (no query history) is not shown.
- **Results a page at a time**, with checkboxes and one action for all of them. When it is not offered, its place says why ("Narrow the search to select all"). A count is shown only when it is exact; a partial answer says so with the reason and **Try again**.
- **Or browse one level at a time:** two columns, each with a filter box and "Showing n of total", stacked on a phone. A level can be taken whole or opened into the results.
- **A selection tray** under the lists: the total against the limit with a bar, one removable chip per way the selection was built (not per item), undo, and "See the n tables" for the list. On a phone it is a bar stuck above the navigation that opens a bottom sheet. Targets are 44 px.

![The table picker as designed: search, scope, results, browse and the selection tray](ux/mocks/semantic-model-context-and-evidence/04-tables.png)
*The approved mock. As built, the Type control is hidden while "Queried in 90 days" is on, and databases are listed by name.*

### 9.4 Settings and administration pages

Hubs and card pages: see §7. A card page is `SettingsPage` (narrow for user forms, wide for admin tables); outlined section cards use an `h6`-as-`h2` title. Destructive admin actions (remove an allowlist email, delete an LLM provider) confirm through `useConfirm`.

### 9.5 Chat (Data Agent): full-bleed

`/agent/:id`. `useShellMainVariant('full-bleed')`, window-filling height (§6.8). Left, from `md` up: the chat list as a rail panel (surface, right divider, own scroll, `<nav aria-label="Conversations">`), which can be hidden (below). Right: the header, the thread (which alone scrolls) and the docked composer pinned below it (`flex: none`, never absolutely positioned over the thread), its scope fixed to the chat's ontology (§9.6a). Errors in a collapsing `ErrorBanner` strip. A chat is started from home, never from this screen: "New question" goes to `/`.

**Chat header** (`components/data-agent/ChatHeader.tsx`):

- The chat's title as the page's `<h1>` (two lines, then truncated), then "Asking {ontology} · started {when}"; the ontology name is a link.
- Labelled **Insights** (a toggle, `aria-pressed`) and **Share** buttons, then a **More** menu (`aria-label="More actions"`): Rename, Preferences, Download chat diagnostics (only while diagnostics downloads are on, and not on a benchmark trial chat; §9.5b), Delete. No delete control sits outside the menu, and Delete confirms through `useConfirm` ("Delete conversation?").
- Below `sm`, Insights and Share move into the More menu. Below `md`, where there is no rail, a back arrow ("Back to chats") leads to `/agent`.
- While the chat list is hidden, a **Show chat list** button leads the header, before the title.

**Chat without its ontology** (#1385; mock `access-control/10-access-removed-chat.png`; `OntologyAccessRemovedNotice`). A person who lost the ontology still reads the chat. A warning in place of the question box says so and whom to ask; retry and follow-up questions are gone, Share stays only to remove a public link that exists, the ontology's name is plain text, and Insights, ratings, rename and delete stay. Chat lists say "No access" where the outcome stands.

<table>
<tr>
<td align="center"><b>Chat without access</b><br><img src="ux/screenshots/web-access-chat-removed-desktop-dark.png" width="420" alt="Old chat with a notice in place of the question box, dark"></td>
<td align="center"><b>The same on a phone</b><br><img src="ux/screenshots/web-access-chat-removed-phone-dark.png" width="200" alt="The same chat on a phone, dark"></td>
</tr>
</table>

**Chat list** (`ChatSidebar.tsx`): "New question", a search field over the listed chats, chats grouped by date, and "All chats" at the foot. Each row is the title and one status line: the ontology, then the outcome of the last answer in words (Running, Deep research running, Answered, Answered with its number of caveats, Verified answer, Could not answer, Needs your reply, Failed), coloured only for a failure or running research. The words are shared with home (`utils/chatOutcome.ts`) and never come from the message text. Each row has a menu (Rename, Delete with confirmation) that appears on hover and on keyboard focus, and is always visible on a touch screen.

**Hiding the chat list** (beside an open chat, from `md` up):

- **Hide chat list** is a chevron icon button beside "New question" at the top of the list. **Show chat list** is its counterpart in the chat header; while the chat is loading or has failed to load, it sits at the top left of the pane.
- Both are 44 px, have a tooltip and an `aria-label` with the same words, and carry `aria-expanded`. "Hide chat list" points at the list with `aria-controls`.
- A hidden list is not rendered, and the thread takes its width.
- After a toggle, focus moves to the other button. It never moves on first load.
- The choice is kept per browser in `localStorage` as `knecta.dataAgent.chatListCollapsed` (`useChatListPreference`, `components/data-agent/chatListPreference.ts`). Absent means shown.
- Below `md` nothing changes. With no chat open, the list always shows.
- `scripts/ux-screens/web.mjs` includes a shot with the list hidden.

<table>
<tr>
<td align="center"><b>Chat, desktop, dark</b><br><img src="ux/screenshots/web-agent-desktop-dark.png" width="420" alt="Chat, desktop, dark"></td>
</tr>
<tr>
<td align="center"><b>Chat, phone, dark</b><br><img src="ux/screenshots/web-agent-phone-dark.png" width="200" alt="Chat, phone, dark"></td>
</tr>
<tr>
<td align="center"><b>Chat, 360 px, dark</b><br><img src="ux/screenshots/web-agent-w360-dark.png" width="180" alt="Chat, 360 px, dark"></td>
</tr>
<tr>
<td align="center"><b>More menu, desktop, dark</b><br><img src="ux/screenshots/web-agent-more-menu-desktop-dark.png" width="420" alt="Chat header More menu, desktop, dark"></td>
<td align="center"><b>More menu, phone, dark</b><br><img src="ux/screenshots/web-agent-more-menu-phone-dark.png" width="200" alt="Chat header More menu, phone, dark"></td>
</tr>
</table>

**While an answer is written** (DA2.10): the activity line stays under the message, the narrative appears as it streams in, and the first result table (up to 50 rows, with the full row count) shows under the phases until the answer is complete. The thread follows the text unless the person scrolled up. While streaming, the composer's send button becomes **Stop**, which stops the answer on the server; a stopped answer keeps its text and says "Stopped. This answer is incomplete." A dropped connection or a reload does not stop an answer ([§9.9](#99-long-running-work)). Screenshots at every width of §1: `docs/ux/screenshots/web-agent-streaming-{w360,phone,tablet,w900,w1024,desktop}-{light,dark}.png`.

<table>
<tr>
<td align="center"><b>Streaming, desktop</b><br><img src="ux/screenshots/web-agent-streaming-desktop-dark.png" width="420" alt="Data Agent writing an answer, with the early result table, desktop, dark"></td>
<td align="center"><b>Streaming, 360 px</b><br><img src="ux/screenshots/web-agent-streaming-w360-dark.png" width="180" alt="Data Agent writing an answer, 360 px, dark"></td>
</tr>
</table>

**The activity line** (DA5.2, #472; `AgentProgressFeed`, `docs/specs/DATA_AGENT.md` §13 "The activity line"): what the agent is doing is one line under the question, never a stack of cards. It is a 44 px button: a spinner (still under reduced motion), the current action in `fontWeight 500`, a `·`, a short detail in `text.secondary`, the elapsed time and a chevron. Pressing it (click, Enter or Space; `aria-expanded`) opens the **log**: one row per action, time since the start in a fixed column, a dot (ring while running, filled when done), the action and its detail. The log is at most 240 px high, scrolls inside its own box and keeps the newest row in view unless the person scrolled up. Open or closed is remembered for the person (`dataAgent.activityLogOpen`, closed by default).

- **Tones.** Normal: `divider` border. A model call slow to reply (`llm_slow`, `llm_retry`) turns the line and its rows `warning.main` and adds **Stop** (the composer's Stop, on the line); a timeout or an error turns it `error.main`. Colour never carries the meaning alone: the text says it.
- **After the answer** the line becomes the summary: "Answered in 12 s · 14 steps · 2 model calls" with a check; for Deep research "Researched in 1 min 5 s · 4 sub-questions · 9 queries · $0.42". The log can still be opened, also after a reload (rebuilt from `metadata.activity`).
- **Deep research** uses the same line: "2 sub-questions running · 1 of 4 done · 6 of 20 queries · $0.31 of $2.00", with **Answer now** on its right. The log groups each sub-question's rows under its own row. The brief, the findings and the report keep their own cards.
- **Phone.** The detail truncates first, then the action; log rows wrap to at most two lines; nothing scrolls sideways at 390 px. Screen readers hear the line through a polite live region at most every 5 s.

<table>
<tr>
<td align="center"><b>Line, desktop, dark</b><br><img src="ux/screenshots/web-agent-activity-line-desktop-dark.png" width="420" alt="The activity line while the model writes the query"></td>
<td align="center"><b>Log open, desktop, dark</b><br><img src="ux/screenshots/web-agent-activity-log-desktop-dark.png" width="420" alt="The activity log open under the line"></td>
</tr>
<tr>
<td align="center"><b>Slow model call, phone, dark</b><br><img src="ux/screenshots/web-agent-activity-slow-phone-dark.png" width="200" alt="A slow model call in the warning tone with Stop"></td>
<td align="center"><b>Deep research, phone, dark</b><br><img src="ux/screenshots/web-agent-activity-research-phone-dark.png" width="200" alt="Two sub-questions running, Answer now, log grouped by sub-question"></td>
</tr>
<tr>
<td align="center"><b>After the answer, desktop, dark</b><br><img src="ux/screenshots/web-agent-activity-done-desktop-dark.png" width="420" alt="Answered in 12 s, 14 steps, 2 model calls"></td>
<td align="center"><b>Deep research, desktop, dark</b><br><img src="ux/screenshots/web-agent-activity-research-desktop-dark.png" width="420" alt="Deep research on the activity line with its log open"></td>
</tr>
</table>

Screenshots: `docs/ux/screenshots/web-agent-activity-{line,log,slow,done,research}-{desktop,phone}-{light,dark}.png`. The switches and limits are in Administration > Agent configuration, **Live activity** (`web-admin-agents-live-activity-{desktop,phone}-{light,dark}.png`).

**A data answer as a card** (DA4.21, #355; `docs/specs/DATA_AGENT.md`, "Frontend"): an outlined card the width of the thread, in this order: headline (`h6` size) and the rest of the narrative; "How I read your question" (measure, grouping, period, filters, data, from the evidence receipt; open from `sm`, collapsed on a phone; the full receipt behind **Details**); the chart with its type switch (only valid types), **Table** and **Download PNG**; the result table (business labels, sortable, first column fixed, scrolling inside its own box) with **Copy** and **Download CSV**; the limitations (collapsible: a 44 px button with the count always visible, open up to 3); the status row (verification, datasets, verified-query badge, the model that answered by its display name, **View SQL**, **Save as verified query**, then answer actions on the right). **Save as verified query** has a save icon, not the verified badge, so it does not read as a status; users with `ontologies:write` get it unless verification failed (old `passed: false` messages included). Buttons are 44 px high. Conversational answers and messages stored before the card keep the bubble.

<table>
<tr>
<td align="center"><b>Answer card, desktop, dark</b><br><img src="ux/screenshots/web-agent-answer-card-desktop-dark.png" width="420" alt="A data answer as a card: headline, how the question was read, chart"></td>
<td align="center"><b>Table and actions, desktop, dark</b><br><img src="ux/screenshots/web-agent-answer-card-table-desktop-dark.png" width="420" alt="The result table with Copy and Download CSV, limitations and the status row"></td>
</tr>
<tr>
<td align="center"><img src="ux/screenshots/web-agent-answer-card-phone-dark.png" width="200" alt="Answer card on a phone, dark"></td>
<td align="center"><img src="ux/screenshots/web-agent-answer-card-table-phone-dark.png" width="200" alt="Result table on a phone, dark: first column fixed"></td>
</tr>
</table>

Numbers in the table are written in their column's format (§8.15):

<table>
<tr>
<td align="center"><b>Sales by year, desktop, dark</b><br><img src="ux/screenshots/web-agent-answer-numbers-desktop-dark.png" width="420" alt="A result table by year: years without a separator on the left, amounts with two decimals and a percent on the right, dark"></td>
<td align="center"><img src="ux/screenshots/web-agent-answer-numbers-phone-dark.png" width="200" alt="The same result table on a phone, dark: the year column is fixed"></td>
</tr>
</table>

**Missing items** (#1235; `MissingItemsCard.tsx`): under a refusal "What this question needs", under a partial answer "What this answer leaves out". One bordered row per item: its name as a link to the concept, and "No data yet" with the hollow dot of the Business view. A refusal adds only the kind, beside the name (below it on a phone), because its text already defines the items. A partial answer adds the definition and what was left out ("This answer is not filtered by it.", or "This answer does not show it, and is not filtered by it."). Below, "Added to data gaps" with a link, only while usage is recorded. A shared chat has no links. No item, no card. When it shows: `docs/specs/BUSINESS-FIRST-ONTOLOGY.md`, "Data gaps and missing items in a chat".

<table>
<tr>
<td align="center"><b>Partial answer, desktop, dark</b><br><img src="ux/screenshots/web-agent-partial-answer-desktop-dark.png" width="420" alt="An answer card with a table and the item it leaves out, dark"></td>
<td align="center"><b>Refusal, phone, dark</b><br><img src="ux/screenshots/web-agent-missing-data-phone-dark.png" width="200" alt="The items a question needs, on a phone, dark"></td>
</tr>
</table>

**An answer across connections** reads each connection on its own and joins in Knecta. The card says so: "How I read your question" gains a **Connections** row ("…, joined in Knecta"). Behaviour: `docs/specs/DATA_AGENT.md` §18.

![An answer card whose Connections row names two connections joined in Knecta, dark](ux/screenshots/web-agent-cross-connection-desktop-dark.png)
*An answer over two connections.*

### 9.5a Chats page

`/agent` with no chat open (`pages/ChatsPage.tsx`), on every width: an ordinary padded page that scrolls. `PageContainer wide`, `PageHeader` "Chats" with the primary action "New question" (goes to `/`).

- **Search** ("Search your chats"): asks the API 300 ms after the last key and matches chat names.
- **Chips** (`aria-pressed`): "All", one per ontology (6, the rest under "More"), and a "Deep research" chip that keeps the chats whose last answer is Deep research. Below `md` the chips scroll sideways in their own row.
- **Day groups** by last update, as calendar days of the person's time zone: Today, Yesterday, Earlier this month, then one per month.
- **Rows:** title, ontology, mode, outcome and time; a table from `md` up, link cards below (`ResponsiveList`).
- **Load more:** 30 chats a page; the button appends the next page.
- **States:** list skeleton on first load; `ErrorBanner` with Retry (rows already shown stay); "No chat matches" with "Clear filters"; "No chats yet" with "Ask your first question".

When no ontology is ready, `/agent` shows home's first-run guidance instead (§9.6).

<table>
<tr>
<td align="center"><b>Chats, desktop, dark</b><br><img src="ux/screenshots/web-chats-desktop-dark.png" width="420" alt="Chats, desktop, dark"></td>
</tr>
<tr>
<td align="center"><b>Chats, phone, dark</b><br><img src="ux/screenshots/web-chats-phone-dark.png" width="200" alt="Chats, phone, dark"></td>
</tr>
</table>

### 9.5b Diagnostics download menu

Every diagnostics download offers the same choice, so it looks the same everywhere. The chat uses `components/diagnostics/DiagnosticsDownloadMenu.tsx`; the **Download** menu of the Answers page (`components/answers/AnswersDownloadMenu.tsx`, §9.7k) has the same two levels in its Diagnostics group. Behaviour and contents of the files: `docs/specs/DATA_AGENT.md` §17.

The choice has two parts, top to bottom:

1. **Contents**: two radio items. **Safe to share** ("Data values removed") is selected every time the menu opens. **Full** ("The stored record, unchanged") shows an inline warning `Alert` under the two items: "A full file can hold data values. Share it only with people who may see the data." There is no confirmation dialog.
2. **Download as**: one item per format. Choosing one closes the menu and starts the download.

| Entry point | Who | Formats |
|---|---|---|
| **Download diagnostics** button in the header of the Insights panel, for the answer shown | Chat owner | JSON, Markdown |
| **Download chat diagnostics** in the chat header's More menu (opens the menu at the More button) | Chat owner | JSON Lines, Markdown |
| **Download diagnostics** on the page of one answer (§9.7l) | `data_agent:diagnostics` | JSON, Markdown |
| **Download** on Administration > Answers, Diagnostics group (§9.7k) | `data_agent:diagnostics` | JSON Lines, Markdown |

- The chat entry points appear only when `GET /api/data-agent/features` reports `diagnostics.enabled`, and never on a benchmark trial chat or the public share page. The Insights button is also absent while an answer is being written.
- Feedback goes through `useSaveFeedback`: "Diagnostics downloaded", or the error. A 429 names the wait ("Too many downloads. Try again in 30 seconds.").
- Menu items and buttons are at least 44 px high. The menu is 300 px wide and never wider than the screen less 32 px.
- Shots (`scripts/ux-screens/web.mjs`, dark, desktop and phone): `agent-chat-diagnostics-menu`, `agent-diagnostics-menu`.
- **Export** of AI usage (`components/ai-usage/UsageExportMenu.tsx`, §9.7n) has the same two parts with its own choices. Build a new export menu with several levels of detail the same way.

### 9.6 Home

Home (`/`, `pages/HomePage.tsx`, `components/home/`) has one job: ask a question. It has three states, chosen by `state` of `GET /api/home/summary`: **ready** (`ready`), **first run** (`new` or `setup`) and **nothing shared** (`nothing_shared`). All are one column, at most 860 px wide, with one left edge, inside `PageContainer`. Home has its own `<h1>` and no `PageHeader`.

#### Ready

| Block, top to bottom | What it shows | Data |
|---|---|---|
| Greeting and headline | A muted line "Good afternoon, {first name}", then the `<h1>` "What do you want to know?" | The signed-in user and the hour in their time zone |
| Composer | `AskComposer` `hero` (§9.6a), focused on load. The chosen ontology is remembered in this browser; else `defaultOntologyId`, else the first offered | `ontologies` (only ready ones that are available in the Data Agent) |
| Mode hint | One line about Deep research, only while it is on | Built into the composer |
| Status line | A dot and "{name} is ready" or "{name} may be out of date", then business concepts, datasets, verified answers (when above 0), "Values refreshed {when}" and "Explore what's in {name}" | The selected entry of `ontologies` |
| "Questions {ontology} answers well" | Up to 4 starter questions as buttons, marked "Verified" when they come from a verified query. Choosing one fills the composer and **never sends**. Hidden when there is none, when suggestions are switched off and on a 404 | `GET /api/data-agent/ontologies/:id/starter-questions` for the selected ontology |
| "Pick up where you left off" | The latest chats (3; 2 on a phone): title, then ontology, time and outcome. "All chats" leads to `/agent`. With none: "Your chats will appear here." | `recentChats` |
| "Needs your attention" | At most 3 problems the user can fix, each a link to where it is fixed. An ontology with breaking findings says "{name} needs treatment" with the count of breaking changes in the source, and opens its Doctor tab. Absent when there is none | `attention` (each kind only with the permission that fixes it) |
| "Your data" footer | Links with counts to connections, semantic models and ontologies, and "Add data" with `connections:write` | `counts` |

The two lists sit side by side from `md` up and stack below it. A section the caller's role may not see (`null`) is left out.

**Failures.** A section named in `sectionErrors` says "Could not load." with **Try again** in its place. It never shows a zero or an empty list instead. A summary request that fails as a whole shows an `ErrorBanner` with Retry. Without an AI provider, or with no ontology to ask, the composer is disabled and says why; with `llm_providers:write` an "Add a provider" button follows.

While the first summary loads: one skeleton where the composer goes and two list skeletons.

<table>
<tr>
<td align="center"><b>Home, desktop, dark</b><br><img src="ux/screenshots/web-home-desktop-dark.png" width="420" alt="Home, desktop, dark"></td>
</tr>
<tr>
<td align="center"><b>Home, phone, dark</b><br><img src="ux/screenshots/web-home-phone-dark.png" width="200" alt="Home, phone, dark"></td>
</tr>
</table>

#### Nothing shared

For a person who reaches no ontology and may not create one (#1385; mock `access-control/08-viewer-nothing-shared.png`; `NothingShared.tsx`). The greeting is the `<h1>`; under it a card with the `EmptyState` "Nothing has been shared with you yet" and whom to ask, with no button. Old chats follow when there are any. There is no question box, here and on `/agent`.

<table>
<tr>
<td align="center"><b>Nothing shared</b><br><img src="ux/screenshots/web-access-nothing-shared-desktop-dark.png" width="420" alt="Home of a person with nothing shared, dark"></td>
<td align="center"><b>The same on a phone</b><br><img src="ux/screenshots/web-access-nothing-shared-phone-dark.png" width="200" alt="Home with nothing shared on a phone, dark"></td>
</tr>
<tr>
<td align="center"><b>A Viewer with one ontology</b><br><img src="ux/screenshots/web-access-home-viewer-desktop-dark.png" width="420" alt="Home of a Viewer with one ontology and a short menu, dark"></td>
<td align="center"><b>The same on a phone</b><br><img src="ux/screenshots/web-access-home-viewer-phone-dark.png" width="200" alt="Home of a Viewer on a phone, dark"></td>
</tr>
</table>

#### First run

Shown until one ontology is ready and available in the Data Agent (`components/home/FirstRun.tsx`). `/agent` with no chat open shows the same guidance in that state.

| Block | What it shows | Data |
|---|---|---|
| Headline | "Welcome, {first name}", then how many steps are left before the user can ask | `setup.step` |
| Three steps | Connect a database, describe what the data means, review the business concepts. Done steps have a check, the current one a 2 px primary border and its button (only with the permission for it), later ones a dashed border | `setup` |
| Live progress | A progress bar and "{done} of {total} tables described", or the run's status in words when it stored no counts (indeterminate bar; no invented percentage) | `setup.run`; polled every 10 s while the tab is visible |
| "Then you ask here" | The composer, disabled: "Unlocks when your first ontology is ready" | None |
| Notification checkbox | "Notify me in this browser when it is ready" | Browser permission |

While the current step is "Connect a database", a person with `system_settings:write` also has the link **Or try it with sample data** to §9.7m (shot `home-first-run-connect`, dark).

The checkbox is **the only way home asks for the browser's notification permission**: nothing asks on load, and there is no notification banner. When the permission is already granted, a line says the user will be notified. A user who opted in is polled every 60 s while the tab is hidden. When setup ends with the page open, the ready home appears without a reload. A user without the permission for the current step reads "Ask an administrator to finish the setup."

<table>
<tr>
<td align="center"><b>First run, desktop, dark</b><br><img src="ux/screenshots/web-home-first-run-desktop-dark.png" width="420" alt="First run, desktop, dark"></td>
</tr>
<tr>
<td align="center"><b>First run, phone, dark</b><br><img src="ux/screenshots/web-home-first-run-phone-dark.png" width="200" alt="First run, phone, dark"></td>
</tr>
</table>

### 9.6a Ask composer

`AskComposer` (`apps/web/src/components/ask`) is **the only question box in the product**. No screen builds its own.

| Part | Contract |
|---|---|
| Variants | `hero` (home): two text rows, controls on a second row. `docked` (chat): one row from `sm` up when the composer itself is wide enough (560 px, 700 px with a model name, 300 px more with the Deep research tag), the plus button at the left of the text and the rest at the right; narrower, for example with the Insights panel open, the controls go under the text. Both grow to six rows |
| Controls | In this order: the plus button, the data, the "Deep research" tag while it is on, a space, the model, **Ask**. Long names shorten with an ellipsis; the controls never wrap, only the tag takes a row of its own on a phone |
| Plus menu | A "+" button named "Answer options" opens **How to answer** (Standard, "A direct answer, usually in seconds"; Deep research, "A report with its evidence, takes a few minutes"), **Model** with the name in use, which opens the model list beside it, and **Web search** where the system allows it. What a person cannot choose is not there, except **Web search** with a model that cannot search: the item stays, disabled and off, with "Not available for this model" (reached with the arrow keys; the chat keeps its stored choice) |
| Data | "Asking {ontology}". A menu of the offered ontologies, with a search field past 8. Fixed (a label, not a button) in a chat, or when there is only one |
| Mode | Standard shows nothing. Deep research shows a tag whose click turns it off (the focus goes to the plus button), and one hint line under the box. The mode returns to Standard after every submit. The mode chosen on home applies to the first answer of the new chat. "Answer mode" exists nowhere else |
| Model | Only for a person with two or more models: the name at the right opens the same list as the plus menu. One heading per provider, then name, description, a check on the one in use and "Default" on the platform's default. At most 60 % of the window high. The choice holds for the next questions of the chat and is remembered in this browser for new chats, after the person's own default (`/settings/ai-model`). With one model no screen names one, nor with none: a provider set up by environment variables answers without a model in the list. Only with no provider at all is the box off, with `NoLlmProviderBanner` |
| Model taken away | An info notice above the box: "{from} is no longer available to you. New questions use {to}." It goes away with the next question |
| Ask and Stop | "Ask" is disabled while the text is blank or a send is under way. While an answer streams, it becomes **Stop** (`aria-label="Stop generating"`) and the text field is disabled |
| Keyboard | Enter sends; Shift+Enter is a new line; Enter while composing text in an input method does not send. The field's label is "Your question" (visually hidden). In the menus: arrow keys, Home, End and the first letter of a name; Right arrow or Enter opens the model list; Escape closes one level and gives the focus back to what opened it. Modes and models are `menuitemradio`, web search is `menuitemcheckbox` |
| Errors | A failed send keeps the text and shows an `ErrorBanner` with **Try again** under the box, which asks with the same model. Typing clears it. Nothing fails silently |
| Disabled | The reason is shown under the box and linked with `aria-describedby` |
| Phone (below `sm`) | Text first, then one row of controls in both variants, down to 360 px with the longest names (the data keeps at least 84 px). The data button shows the name alone. The plus button opens a sheet from the bottom, "Answer options", with a close button; the model list is its second page, "Model", with a back arrow. "Ask" and "Stop" are 44×44 icon buttons with accessible names. Every target is at least 44 px |

<table>
<tr>
<td align="center"><b>Answer options, desktop, dark</b><br><img src="ux/screenshots/web-ask-options-desktop-dark.png" width="420" alt="The plus menu: how to answer, and the model in use"></td>
<td align="center"><b>Model list, desktop, dark</b><br><img src="ux/screenshots/web-ask-models-desktop-dark.png" width="420" alt="The list of models beside the plus menu, by provider"></td>
</tr>
<tr>
<td align="center"><b>Deep research on, desktop, dark</b><br><img src="ux/screenshots/web-ask-deep-research-desktop-dark.png" width="420" alt="The question box with the Deep research tag and its hint"></td>
<td align="center"><b>A model was taken away, desktop, dark</b><br><img src="ux/screenshots/web-agent-model-removed-desktop-dark.png" width="420" alt="The notice above the question box of a chat"></td>
</tr>
<tr>
<td align="center"><b>Answer options, phone, dark</b><br><img src="ux/screenshots/web-ask-options-phone-dark.png" width="200" alt="The sheet Answer options on a phone"></td>
<td align="center"><b>Model list, phone, dark</b><br><img src="ux/screenshots/web-ask-models-phone-dark.png" width="200" alt="The second page of the sheet: the models by provider"></td>
</tr>
<tr>
<td align="center"><b>Longest names at 360 px, dark</b><br><img src="ux/screenshots/web-ask-long-names-w360-dark.png" width="200" alt="The controls stay on one row with the longest names"></td>
<td align="center"><b>One model, phone, dark</b><br><img src="ux/screenshots/web-ask-one-model-phone-dark.png" width="200" alt="With one model the sheet and the box name none"></td>
</tr>
</table>

The send of a new question is owned by the screen: home creates the chat, then opens `/agent/:id`, which sends the question.

### 9.7 Auth pages (outside the shell)

`AuthCard` (§8.11): logo, title, provider buttons. Used for Login, the sign-in callback and device activation. With password sign-in on, Login also has the email and password fields and a **Forgot password?** link, and `/forgot-password` and `/change-password` use the same card. No rail, no bottom bar. A refused Google or Microsoft sign-in comes back to the callback page with a fixed code, shown as a sentence: cancelled is an info `Alert`, expired a warning, anything else an error; the API's own messages (not authorized, for example) show as they are.

The signed-in side of sign-in is two card pages inside the shell: **Sign-in and security** (`/settings/security`) and **Authentication** (`/admin/settings/authentication`). Behaviour: `docs/guides/PASSWORD-SIGN-IN.md`.

<table>
<tr>
<td align="center"><b>Sign-in and security, dark</b><br><img src="ux/screenshots/web-settings-security-desktop-dark.png" width="420" alt="Sign-in and security: password, single sign-on and sessions, dark"></td>
<td align="center"><b>Authentication, dark</b><br><img src="ux/screenshots/web-admin-authentication-desktop-dark.png" width="420" alt="Administration, Authentication: sign-in methods and password rules, dark"></td>
</tr>
</table>

### 9.7a OAuth consent and error pages (outside the shell)

`/oauth/consent?request=<id>` (protected) and `/oauth/error?code=<code>` (public) use the full-screen card pattern of §9.7: the brand lockup, one card, no rail, no bottom bar. They are the page an AI app (ChatGPT, Claude, Copilot) sends the person to.

- **Consent card.** App name as the title, then "wants to access your Knecta account". Facts in this order: "Signed in as" (email), "Will return to" (the return host). Then a scope checklist (all ticked; scopes already granted are ticked, disabled and marked "Already allowed"). An app that named itself (`dynamic`, `metadata_document`) shows the note "This app named itself. Only continue if you started this connection." Actions: **Deny** (outlined) and **Allow** (contained), 44 px high, stacked full width on a phone.
- **States.** Loading, "Reconnecting…" (the request is covered by an existing grant, so the page approves by itself), "Returning to the app…", and an `ErrorBanner` with "Close this window and connect again from your AI app" for an expired or used request.
- **Error card.** One plain-language title and message per code (`mcp_disabled`, `invalid_client`, `invalid_redirect_uri`, unknown). It never offers a link back to the app, because the return address could not be trusted.
- **Rule.** Never set a `Cross-Origin-Opener-Policy` on these pages: Microsoft 365 Copilot signs in through a popup that needs `window.opener`.

<table>
<tr>
<td align="center"><b>Consent, desktop dark</b><br><img src="ux/screenshots/web-oauth-consent-desktop-dark.png" width="420" alt="OAuth consent page on desktop, dark"></td>
</tr>
<tr>
<td align="center"><img src="ux/screenshots/web-oauth-consent-phone-dark.png" width="200" alt="OAuth consent page on a phone, dark"></td>
</tr>
</table>

### 9.7b Connected apps (settings card page)

`/settings/connected-apps` is a user card page (narrow `SettingsPage`). Section "Connect an AI app": the MCP server URL in a copy field and a one-line how-to (or a note when an administrator turned MCP off). Section "Your connected apps": a `ResponsiveList` with app name, "Returns to" host, scope chips (full label in a tooltip and `aria-label`), Connected and Last used times (kit formatter) and a **Disconnect** button confirmed through `useConfirm`. `EmptyState` "No connected apps" when none.

<table>
<tr>
<td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-settings-connected-apps-desktop-dark.png" width="420" alt="Connected apps, desktop, dark"></td>
</tr>
<tr>
<td align="center"><img src="ux/screenshots/web-settings-connected-apps-phone-dark.png" width="200" alt="Connected apps, phone, dark"></td>
</tr>
</table>

### 9.7c AI clients (MCP) (admin card page)

`/admin/settings/ai-clients` is a wide admin card page with three outlined sections. **Access**: switches for MCP enabled, Allow dynamic registration and Accept client metadata documents, a chips input for the redirect host allowlist, and numbers for the session idle timeout and the ask-question timeout (read-only without `system_settings:write`). **Clients**: a `ResponsiveList` with source and type chips, last used, active connections and an Active or Disabled chip; **New client** opens a dialog (name, redirect URIs one per line, public or confidential) and a confidential client's secret is shown once with a copy button and a warning; row actions are Disable or Enable, Rotate secret and Edit redirect URIs (need `oauth_clients:write`). The API refuses Edit redirect URIs for a client-document client (its name and return addresses come from its document) and Rotate secret for a client with no secret; the page shows the error. The redirect host allowlist covers self-registered clients and client documents only. **Connect a client**: copy fields for the MCP URL, Authorization URL, Token URL, Refresh URL and Scopes, plus a reference list of the known redirect URIs.

<table>
<tr>
<td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-admin-ai-clients-desktop-dark.png" width="420" alt="AI clients (MCP), desktop, dark"></td>
</tr>
<tr>
<td align="center"><img src="ux/screenshots/web-admin-ai-clients-phone-dark.png" width="200" alt="AI clients (MCP), phone, dark"></td>
</tr>
</table>

### 9.7d About (admin card page)

The git commit is the version: Knecta has no product or semantic version. The About card answers one question for an administrator, "which source-code commit is deployed here?", and shows whether the web bundle and the API are the same commit, because they ship as two images and a half-finished rollout is the usual cause of odd behaviour.

Contract:

- **Route and gate:** `/admin/settings/about`, card "About" in the Platform group, permission `system_settings:read` (what the API enforces). Page: `pages/admin/AboutPage.tsx`, a `PageContainer` with `PageHeader` and outlined sections.
- **API:** `GET /api/admin/about` (`apps/api/src/about/`). Response `data`: `api { commit, commitShort, ref, builtAt, startedAt, uptimeSeconds, nodeVersion, environment }`, `database { status: 'up' | 'down', latestMigration, appliedMigrations }`, `repository { url, commitUrl }`. `commit`, `commitShort`, `ref`, `builtAt`, `latestMigration` and `commitUrl` can be `null`. It contains no secrets, host names or connection strings.
- **Web build facts:** `buildInfo` (`config/buildInfo.ts`) holds `commit`, `commitShort`, `ref`, `builtAt`, baked in by Vite as `__KNECTA_COMMIT__`, `__KNECTA_REF__` and `__KNECTA_BUILT_AT__` (`apps/web/buildDefines.ts`). Any may be `null`.
- **Content:** a section for the web bundle and one for the API (commit with a copy button for the full sha and a link to the commit on GitHub, branch, built at, and for the API also started at, uptime, Node version and environment), and a database section (an `Up` or `Down` `StatusChip`, latest migration, number of applied migrations).
- **Unknown values:** any value that is `null` or empty shows the muted text "Not recorded". Never show a blank, a dash or the word "unknown".
- **Mismatch check:** when both commits are known the page compares them (a short sha matches the full sha it starts). If they differ it shows a warning `Alert` above the sections: "The page and the API come from different commits. Reload the page; if it persists, the web or API image was not rebuilt." If they match it shows a `succeeded` `StatusChip` "Web and API match". If either is unknown it shows neither.
- **Phone:** the sections stack in one column; the copy button grows to a 44 px target below `sm`; long values wrap (`overflowWrap: anywhere`).
- **Build args (how the commit gets there):** both Dockerfiles take `ARG GIT_SHA`, `ARG GIT_REF` and `ARG BUILD_TIME` (all default to empty). The API image turns them into the environment variables `KNECTA_GIT_SHA`, `KNECTA_GIT_REF` and `KNECTA_BUILD_TIME`; the web image into `VITE_GIT_SHA`, `VITE_GIT_REF` and `VITE_BUILD_TIME` for the Vite build. Both images also set the OCI labels `org.opencontainers.image.revision`, `.ref.name`, `.created` and `.source`. `infra/compose/base.compose.yml` passes `${GIT_SHA:-}`, `${GIT_REF:-}` and `${BUILD_TIME:-}` as build args; CI (`.github/workflows/ci.yml`) and the deploy workflow (`deploy.yml`) pass `github.sha`, the ref and the build time; `infra/deploy/compose.yml` and `update.sh` use the image label or `KNECTA_GIT_SHA` to know what is running. These are build args, not runtime settings: changing them needs a rebuild.

<table>
<tr>
<td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-admin-about-desktop-dark.png" width="420" alt="About, desktop, dark"></td>
<td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-admin-about-phone-dark.png" width="200" alt="About, phone, dark"></td>
</tr>
</table>

### 9.7e Benchmarks (admin card page)

`/admin/settings/benchmarks` (`pages/admin/BenchmarksPage.tsx`, spec `docs/specs/BENCHMARKS.md` §11.1) is a wide admin card page with three outlined sections. The header's primary action **New benchmark** links to `/admin/settings/benchmarks/new` and is hidden without `benchmarks:run`.

- **Component checks** (`components/benchmarks/ComponentChecksSection.tsx`): the last run line ("No chat model calls · last run 21 Dec 2026 on commit 1473ff3 · 48 s"), a **Run checks** button (hidden without `benchmarks:run`, disabled while a run is live), and four tiles in a grid (one column below `sm`, two to `lg`, four from `lg`): Context-pack recall, Join paths, Value index matches, Semantic model against gold. Each tile shows its figure and its outcome as a chip (Passed, Failed, Inconclusive, Skipped); a check that could not run shows `Inconclusive` and its reason, never a figure. A check missing from the run reads "Not run"; Semantic model against gold shows the relationships F1 (`relationshipsF1`, two decimals) and reads "Not part of these checks" until the API runs it. The checks are for the first installed suite (`GET /api/benchmarks/checks/latest` answers 404 when it never ran).
- **Answer benchmarks** (`components/benchmarks/BenchmarksTable.tsx`): a `ResponsiveList` with name (a link to the benchmark, §9.7h; the row opens it too; at least 140 px wide and broken between words only, never letter by letter), status (a `StatusChip`; running reads "Running · 212 of 498" with a determinate progress bar; a completed but unhealthy run reads "Headline withheld" in the warning tone), suite and version (`suiteName` in `format.ts`: "Knecta fixture v3"; an ontology suite by its ontology's name with its shortened query hash, "Sales knowledge graph · vq:3f9a1c", never the raw `ontology:<id>` key and never "v" before a `vq:` version; the table reads the built-in and the ontology suite lists), arms (count, labels in a tooltip), top accuracy with its interval ("86.7% (81.7 to 90.5)"; "84.9% so far" while running; "Headline withheld" with the reason instead of a figure), ontology lift ("+31.3 pts" or "Not measured"), spend against budget ("at least" when a price was unknown) and start time. Started is hidden between `md` and `lg`, Ontology lift below `xl` (so Started fits beside the console rail at 1440 px); the suite and the top accuracy label wrap within their columns. Below `md` each benchmark is a card with the same facts.
- **Suites** (`components/benchmarks/SuitesSection.tsx`): one outlined card per suite, its title linking to `/admin/settings/benchmarks/suites/:key` (§9.7f), "Built in · v3", a state chip (Not installed, Installing, Install failed, Installed · factory settings, Installed · modified) and **Install** or **Retry** (needs `benchmarks:run` and `ontologies:write`). While an operation runs on the suite, or after it failed, the card also shows the compact form ([§9.9](#99-long-running-work)).
- **Public packs** (`components/benchmarks/PublicPacksSection.tsx`, spec §4.6): one outlined card per downloadable pack with publisher, licence, size, a state chip and **Download and install** (or **Retry download and install**; needs `benchmarks:run`), which opens a dialog stating source, licence and size before anything downloads. A pack with a blocker (a supplied file missing, a checksum not pinned) lists it on the card under "Cannot be installed yet:" and its button is disabled and described by the list; the dialog repeats the blockers and its **Download and install** is disabled too. A pack that is installing or uninstalling, or whose operation failed, shows its steps in `BenchmarkJobCard`.
- **Empty states:** no suite installed (Component checks: "No suite installed" with **Install Knecta fixture**); no benchmark yet ("No benchmark yet" with **New benchmark** once a suite is installed).
- **Live:** while a benchmark is queued or running, a check run is under way or a suite is installing, reloading, restoring or uninstalling, the page reloads every 5 seconds and says so under the title (`hooks/useBenchmarksOverview.ts`). The public packs section polls on its own while a pack is installing or uninstalling. Each section loads and fails on its own (`ErrorBanner` with Retry). A failed poll: [§9.9](#99-long-running-work).
- **API contract:** `types/benchmarks.ts` (shares as fractions 0..1, intervals as `[low, high]`); client `services/benchmarks.ts`.

![The Benchmarks page with component checks, answer benchmarks, suites and public packs, dark](ux/screenshots/web-benchmarks-list-desktop-dark.png)
*The Benchmarks page (sample data).*

### 9.7f Benchmark suite (admin drill-down page)

`/admin/settings/benchmarks/suites/:key` (`pages/admin/BenchmarkSuitePage.tsx`, spec `docs/specs/BENCHMARKS.md` §5, §11.6; mock `docs/benchmarks/mocks/06-suite-factory-settings.html`) is a wide page under the Benchmarks card (same route guard). It uses `PageContainer` and `PageHeader` directly, because its title is the suite's, with a back link to **Benchmarks** (omitted below `sm`). Data: `hooks/useBenchmarkSuite.ts`.

- **Header:** the suite title and description; chips "Built in · v3" and a state chip (`Factory` in the success tone, `Modified from factory` in the warning tone, or the operation under way: Installing, Reloading data, Restoring, Install failed). Primary **Run benchmark** links to `/admin/settings/benchmarks/new?suite=<key>` (hidden without `benchmarks:run`; disabled while the suite is not installed, busy, its ontology is being built, or its ontology is out of date). Secondary **Restore factory settings** (hidden without `benchmarks:run` and `ontologies:write`). A line under the chips says why Restore and Reload data are unavailable when they are.
- **Layers** (`components/benchmarks/suite/SuiteLayerCards.tsx`): four outlined cards in a grid, each titled with an `h2` (they are the first sections under the page's `h1`, so no heading level is skipped), (one column below `sm`, two to `lg`, four from `lg`). **Data**: tables and rows, database name, read-only role, **Reload data** (confirmed with `useConfirm`). **Semantic model**: `Factory` or `Modified · 3 changes`, counts, **Edit semantic model** linking to the existing editor `/semantic-models/:id` (needs `semantic_models:read`). **Ontology**: status chip, nodes, relationships, value index fields, built date, the **Available in the Data Agent** switch (`ontologies:write`), a warning `Alert` "Ontology out of date …" with **Rebuild** when the model changed after the last build, and **Open ontology**. **Questions**: count in categories, verified examples, **View questions** (a read-only dialog, full screen on a phone, filterable by category; each question expands to its reference SQL in a copyable code block, or its expected outcome).
- **While the suite's ontology is built** (#696): the Ontology card shows the progress in place of its status chip. **Restore factory settings**, **Reload data**, **Run benchmark** and the generated semantics actions (**Generate**, **Regenerate**, **Delete**) wait. A partial or failed build stays on the card, with a line that says to open the ontology to see why and try again.
- **Changes from factory** (`SuiteChangesTable.tsx`): a `ResponsiveList` with Element, Kind, Change (Added, Removed, Changed chips), Factory and Now; a changed element shows only the properties that differ; an added one reads "Not present" on the factory side. Empty: an `As shipped` chip.
- **Generated semantics** (`components/benchmarks/suite/GeneratedSemanticsSection.tsx`, BM.28 #295, spec §4.3): an outlined section, shown once the suite is installed, for the second semantic model Knecta's own agent writes for the suite (`GET /api/benchmarks/suites/:key/generated`). A state chip: `Not generated` (draft), `Generating` (info, with the steps in a `BenchmarkJobCard`; the section polls every 5 seconds), `Ready` (success), `Stale` (warning, with a warning `Alert` "Made with other settings, suite version or data. Benchmarks refuse it until you regenerate it."), `Failed` (error, the API's message in an error `Alert`). Facts in a two-column grid (four from `md`): Model ("openai · gpt-5.5"), Cost ("$0.412", "at least …" when a price is unknown), Usage ("15 model calls · 48,210 tokens"), Generated (date), the score against gold (Relationships, Metrics, Primary keys as "F1 91.4% (16 of 18 matched)"; Metrics "Inconclusive" when it could not be scored) and **Open generated ontology** (needs `ontologies:read`). Actions (hidden without `benchmarks:run`; 44 px): **Generate** (state none) or **Regenerate**: needs `ontologies:write` as well (disabled with "… needs the ontologies:write permission" otherwise); it first asks for the cost (the benchmark estimate's `generation` line, `estimateGeneratedSemantics` in `services/benchmarks.ts`) and shows it in a `useConfirm` dialog ("Estimated cost about $0.39, from the last generation at today's prices", "no cost estimate" when none has run, "the last generation cost …" when regenerating an up-to-date model); a reused variant says "nothing was spent". **Delete** (outlined, error colour) confirms with `useConfirm` (destructive). Both are disabled while a generation runs, the suite is busy or a benchmark on it is live, with the reason on a line under the text. A refused request (409) shows in an `ErrorBanner`.
- **Benchmarks on this suite** (`SuiteBenchmarksList.tsx`): name (a link to the benchmark, §9.7h), a semantics chip per run (`Factory`, `Modified`, `Generated` when every ontology arm ran on the generated variant, `Not recorded`), status, accuracy with its interval, start time. Empty state "No benchmark on this suite yet".
- **Restore factory settings:** `useConfirm` (destructive), naming the number of changes discarded and saying past results are kept and other ontologies are not touched. Disabled while a benchmark on the suite is queued or running, or an operation is under way. A refused request (409) shows in an `ErrorBanner`.
- **States** (`SuiteStatusPanels.tsx`): not installed shows an install panel listing what Install creates; installing, reloading, restoring and uninstalling show their steps in a `BenchmarkJobCard` ([§9.9](#99-long-running-work)); a failure shows on the same card the step where it stopped and why and, when a PostgreSQL privilege is missing, the admin SQL in a copyable code block (`CodeBlock.tsx`, 44 px copy button) above **Try again**. The page polls every 5 seconds while the suite is busy or a benchmark on it is live, and says so.
- **Ontologies list** (`/ontologies`, BM.29 #300, spec §6): an ontology that a benchmark suite owns (its gold ontology or its generated variant; `benchmarkSuiteKey` from `GET /api/ontologies`) shows an outlined **Benchmark suite** chip with the speed icon (`components/ontologies/BenchmarkSuiteChip.tsx`; tooltip "Owned by the benchmark suite knecta-fixture"): beside the name in the table, beside the status chip on the phone card. A fact about the ontology, not a status, so no tone. No chip when no suite owns it or the API does not send the field.

### 9.7g New benchmark (admin form page)

`/admin/settings/benchmarks/new` (`pages/admin/NewBenchmarkPage.tsx`, spec `docs/specs/BENCHMARKS.md` §11.2 and §13; mock `docs/benchmarks/mocks/02-new-benchmark.html`) is a wide page under the Benchmarks card (same route guard, `benchmarks:read`). Without `benchmarks:run` it shows an `EmptyState` ("You cannot start benchmarks") instead of the form. `?suite=<key>` preselects a suite (the suite page's **Run benchmark**); otherwise the first installed suite is chosen. `?from=<id>` (the detail page's **Run again**, #254) prefills the form from that benchmark (`formFromBenchmark` in `form.ts`): name "<name> (again)", its suite, its categories (all when it ran the whole suite), its arms (label, mode; the provider matched by type, else name; the model only when it differs from the provider's saved model), trials per question, budget and timeout. An info `Alert` says "Prefilled from Nightly …"; it turns warning and lists what could not be carried over: a suite no longer installed, an arm whose provider is not configured (its Provider is left empty), hand-picked question ids (the form selects whole categories). Each arm keeps its semantics (gold or generated). When the benchmark cannot be read, a warning `Alert` says so over a blank form. Pure helpers: `components/benchmarks/new/form.ts`.

- **Layout:** the form in outlined sections on the left, the **Before you start** panel (`components/benchmarks/new/EstimatePanel.tsx`, an `aside`) on the right from `md` (320 px, 360 px from `lg`; sticky). Below `md` the panel follows the form.
- **Name:** required, beside-the-field error "Give the benchmark a name."
- **Suite:** one radio card per suite ("Knecta fixture v5", "121 questions · built in"). A suite that is not installed, installing or failed is disabled and says why ("Not installed: install it on the Benchmarks page"). Under a "Your ontologies" heading, one radio card per ontology suite (`ontology:<id>`, BM.20, from `GET /api/benchmarks/suites?kind=ontology`; none without `ontologies:read`): its name and "12 verified queries · your ontology"; one that is not available is disabled with the reason ("Needs at least 5 active verified queries", "Ontology out of date: rebuild it before benchmarking it"). An ontology suite has one category, `verified`, and a line saying each verified query is held out of its own trial's examples; `?suite=ontology:<id>` preselects it. When the suite's ontology is out of date (and an arm uses gold semantics), or the installed version differs from the pack, a warning `Alert` links to the suite page (**Rebuild the ontology**, **Restore the suite**) and Start is disabled.
- **Categories:** a checkbox per category with its question count, all ticked by default, with **Select all** and **Clear** and "N of M questions". Every category ticked sends no `categories` (the whole suite).
- **Arms** (`components/benchmarks/new/ArmsEditor.tsx`): each arm is a labelled group ("Arm 2"), one column below `sm`, two to `md`, and from `md` two rows (Label, Provider, Model; then Mode, Semantics; Remove at the end) so no value is cut off. It has Label (placeholder: the label the API will give it, "openai · gpt-5.5"), Provider (the configured LLM providers, "OpenAI · gpt-5.5"), Model (empty uses the saved model), Mode (**With ontology (current settings)** or **Schema only (control)**; Schema only is disabled on an ontology suite, "An ontology suite has no schema dump.") and Semantics (BM.28, #295: **Gold (installed model)**, the default, or **Generated by Knecta**, the suite's generated variant; a schema-only arm reads "None (schema only)" and the field is disabled; its explanation under the field keeps the secondary text colour, not the disabled grey, so it meets AA contrast). Generated is a disabled option with its reason under it until the variant is ready and current: "Not generated yet: generate it on the suite page", "Being generated now", "The last generation failed", "Out of date: made with other settings, suite version or data. Regenerate it on the suite page", and on an ontology suite "An ontology suite is measured with its own semantics only." An arm that holds Generated when it cannot (a `?from=` prefill, or the variant changed) shows that reason as an error beside the field and the form neither estimates nor starts. A generated arm's default label ends " (generated)". Each arm has a 44 px **Remove arm N** button (disabled for the last arm). **Add arm** up to `benchmarks.maxArms` ("Up to 6 arms."). Two arms with the same label are refused beside the second.
- **Trials per question, Budget (USD), Trial timeout (seconds):** number fields with the mock's helper text, defaulting from the `benchmarks` system settings (the API's defaults when they cannot be read); out-of-range values read "Between 1 and 10." beside the field.
- **Errors:** shown beside a field once it was left or after a Start attempt; Start never sends an invalid form.
- **Hints** (BM.29, #300, spec §4.6): when the chosen suite is a public pack whose `publicPack.hintsAvailable` is true (`GET /api/benchmarks/suites/:key`), a **Give every arm the pack's hints** switch follows the categories, off by default, with the line "No arm gets the hints: each question is asked as written." (on: "Every arm, the control included, gets each question followed by its hint."), then "The scorecard records the choice." It is hidden for a built-in suite, a pack without hints and an ontology suite, and goes off again when another suite is chosen. The estimate and the start send `hints` (true or false) only while the switch is shown; `?from=` keeps it (on only when the source benchmark recorded `hints: true`).
- **Semantics in requests:** the estimate and the start send `semantics` (`gold` or `generated`) for every ontology arm and none for a schema-only arm. `?from=` keeps each arm's semantics.
- **Estimate:** `POST /api/benchmarks/estimate` 500 ms after the last change (`hooks/useBenchmarkEstimate.ts`; a late answer never replaces a newer one), only while the form is complete (the name aside). The panel shows Trials ("121 questions × 3 arms × 3 trials"), Estimated spend ("$38 to $46", "At least …" with an info `Alert` naming the unpriced arms when a price is unknown) with `basis.description` under it, and Estimated time ("About 1 h 50 min"). When `mayExceedBudget` is true a warning `Alert` says the high end is above the budget and the run stops before the trial that would pass it. When an arm uses generated semantics, a **Generated semantics** figure shows the estimate's `generation` line apart from the spend: "Ready" (nothing to generate, nothing spent), else "About $0.39" or "No estimate", with a note that it is generated on the suite page before the start and is not part of the spend or the budget. A refused estimate shows its message in the panel.
- **Start:** the button names the count ("Start 1089 trials"; "Start benchmark" before an estimate), confirms with `useConfirm` (trials, suite, arms, spend, budget), then opens `/admin/settings/benchmarks/:id`. A refused start shows an error `Alert` with a link where one helps: 409 `BENCHMARK_RUNNING` → the live benchmark ("Open Nightly", else **Open Benchmarks**); `ONTOLOGY_OUT_OF_DATE`, `SUITE_NOT_READY`, `SUITE_VERSION_MISMATCH` → the suite page (and the suite is reloaded); `GENERATED_SEMANTICS_NOT_READY` → "An arm uses generated semantics, but this suite has no ready generated model. Generate it on the suite page, or set the arm to Gold." with **Generate on the suite page**, and `GENERATED_SEMANTICS_STALE` → "… the generated model was made with other settings, suite version or data. Regenerate it on the suite page, or set the arm to Gold." with **Regenerate on the suite page** (both reload the variant, so the Semantics field shows the reason); 400 `PROVIDER_NOT_CONFIGURED` → LLM providers; `INVALID_BENCHMARK` and 403 `BENCHMARKS_DISABLED` → the message alone. **Cancel** returns to Benchmarks.

### 9.7h Benchmark detail (admin drill-down page)

`/admin/settings/benchmarks/:id` (`pages/admin/BenchmarkDetailPage.tsx`, spec `docs/specs/BENCHMARKS.md` §9, §11.3; mock `docs/benchmarks/mocks/03-benchmark-detail.html`) is a wide page under the Benchmarks card (same route guard; React Router ranks `/new` and `/suites/:key` before `:id`). It shows the API's figures only and computes no metric. Data: `hooks/useBenchmarkDetail.ts` (the benchmark and its scorecard, each failing on its own with an `ErrorBanner`; the suite's question texts and the comparable benchmarks as extras). Components: `components/benchmarks/detail/`.

- **Header:** the benchmark's name, back link to **Benchmarks** (omitted below `sm`), its status chip ("Running · 212 of 1089", Completed, Cancelled, Failed, "Headline withheld"), its semantics chip (Factory, Modified, Not recorded), "Provisional" while an arm has fewer than 30 judged trials, and a facts line "Suite Knecta fixture v5 · 121 questions · 3 arms · 3 trials each · commit 1473ff3 · started 21 Dec, 09:14 · 1 h 52 min" (a public pack adds "hints given to every arm" or "no hints" after the trials when the config records `hints`, BM.29). Primary **Run again** links to `/admin/settings/benchmarks/new?from=<id>` (hidden without `benchmarks:run`). Secondary: **Compare with…** (a menu of the ended benchmarks on the same suite and version, linking to `/…/:id/compare/:baseline`; disabled while live or when there is none), **Export** (menu JSON, CSV: the file the API sends; 429 reads "Too many exports; try again in a minute"), **Cancel** while queued or running and **Delete** once ended (both `benchmarks:run`, `color: 'error'`, `useConfirm` destructive; Delete has the checkbox "Also delete the chats its trials ran in" and returns to the list).
- **States:** queued shows an info `Alert`; failed an error `Alert` with the API's message; cancelled an info `Alert` with the time. While queued or running the page reloads every 5 seconds and says so under the title; the trials list reloads with it. A failed poll: [§9.9](#99-long-running-work).
- **Summary strip** (`BenchmarkSummaryStrip.tsx`): four tiles (one column below `sm`, two to `lg`, four from `lg`). Trials "1089 of 1089" with "847 passed · 235 failed · 7 error" (and a progress bar while live); Run health "Healthy" (success tone) with the error rate against the limit, or "Headline withheld" (warning tone) with the API's reason; Spend against budget with a bar ("at least" when a price was unknown); Ontology lift "+31.3 points" with the questions fixed and broken, "Not measured" without a schema-only pair, "Not measured yet" before both arms have judged trials.
- **Headline withheld** replaces every accuracy figure on the page: the cards' accuracy, all-trials-pass and reliability, the lift and both charts.
- **Leaderboard** (`BenchmarkLeaderboard.tsx`): one outlined card per arm in the API's ranking order (one column below `md`, two to `lg`, up to three from `lg`): colour swatch, letter and label, chips Most accurate, Tied, Cheapest per correct, Provisional, Control; accuracy with its 95% interval ("86.7% accuracy · 81.7 to 90.5"); All k trials pass, Reliability score (+0.71), Cost per correct answer, Latency p50 · p90, Model calls (median), Context-pack recall ("Not applicable" for a schema-only arm).
- **Arm colours** (`detail/arms.ts`): `BRAND_SERIES` in the arms' configured order, never their rank, so an arm keeps its colour while a live ranking changes; a control arm is `neutral`. Each arm also has a letter (A, B, …) used in the grid, the tables and the chart labels.
- **Charts** (`BenchmarkChartsSection.tsx`): `@mui/x-charts`, lazy-loaded, `skipAnimation`, each inside `role="img"` with an `aria-label` and `aria-describedby` pointing at a table of the same numbers; a legend on each. Accuracy by category: grouped horizontal bars (`CategoryAccuracyChart.tsx`), its table in an accordion under it. Accuracy against cost per correct answer: one point per arm with its interval as a whisker and a direct label (`AccuracyCostChart.tsx`), its table always shown (Arm column at least 112 px and broken between words only; the other figures do not wrap). Each table's scroll container is a named `region` with `tabIndex={0}` ("Accuracy against cost, as a table"), so when it scrolls sideways a keyboard can scroll it. Side by side from `lg`, stacked below.
- **Every question, every arm** (`QuestionGrid.tsx`): per category one row per arm and one cell per question. All pass is a filled square (success), mixed a half-filled square (warning), none an empty outline (error), not judged a dashed outline: fill and shape differ, not only hue. Each cell is a button with a tooltip and an `aria-label` ("q02 · Ontology · sonnet-5.5: None pass, 0 of 3 judged trials passed") and narrows the Trials list to that question and arm.
- **Questions that did not always pass** (`NotAlwaysPassedList.tsx`): a `ResponsiveList`, windowed past 300 rows, with the question text, category, passes out of trials per arm letter, the most common reason in words (`reasonText` in `format.ts`: "wrong result", as on the trial page) and **Open trial**; filters Arm, Category and Outcome (None passed, Some passed, Not judged).
- **Trials** (`BenchmarkTrialsList.tsx`): `GET /api/benchmarks/:id/trials` in run order, 50 at a time with **Load more**; filters Arm, Category, Verdict and a removable Question chip; columns question (with category and attempt), arm, verdict (`StatusChip`: Pass, Fail, Error, Skipped, Pending, Running), reason in words (`reasonText`) and cost (from `lg`), duration. A row opens `/…/:id/trials/:trialId` (the trial page).

![One benchmark: summary strip, leaderboard of two arms, charts and the grid of every question, dark](ux/screenshots/web-benchmarks-detail-desktop-dark.png)
*A completed benchmark (sample data, not a measurement).*

### 9.7i Compare with a baseline (admin drill-down page)

`/admin/settings/benchmarks/:id/compare/:baseline` (`pages/admin/BenchmarkComparePage.tsx`, issue #254, spec `docs/specs/BENCHMARKS.md` §10, §11.4; mock `docs/benchmarks/mocks/04-compare-with-baseline.html`) is a wide page under the Benchmarks card (same route guard). Data: `GET /api/benchmarks/:id/compare?baseline=` and the benchmark (for its name and saved baseline); the suite's question texts as an extra. It words the API's figures, deltas and noise flags and computes none. Components: `components/benchmarks/compare/` (wording in `compareFormat.ts`).

- **Header:** "Compare with baseline", "<this> against <baseline>" under it, back link to the benchmark (omitted below `sm`). Primary **Set as baseline** (`PATCH /api/benchmarks/:id { baselineId }`, hidden without `benchmarks:run`): a snackbar "Baseline saved", then the button reads **Saved as baseline** (disabled) with the chip "The saved baseline of this benchmark"; it already reads so when the benchmark's stored baseline is this one.
- **Sides** (`CompareSideCards.tsx`): two outlined cards, Baseline then This benchmark (side by side from `md`): the name linking to its benchmark, "Suite Knecta fixture v3 · Ontology · gpt-5.5 · commit 1473ff3 · 21 Dec 2026" (one arm; "3 arms" for several), a semantics chip, and a warning `Alert` when its headline is withheld.
- **Arms:** one matched arm at a time; with several an **Arm** select chooses it. No arm in common: `EmptyState` "No arm in common".
- **Headline** and **By category** (`ArmComparison.tsx`): `ResponsiveList`s with Metric (or Category), Baseline, This, Change and a change chip (`ChangeChip.tsx`). Metrics: Accuracy, All trials pass, Reliability score, Cost per correct answer, Latency p50, Model calls (median), Context-pack recall; categories compare accuracy. A rate shows its 95% interval under the figure. Change: points for a share ("+15.6 pts"), signed for a score or count ("+0.33", "−5"), relative for cost and latency ("−57%"). Chips: **Better** (success, trending-up icon), **Worse** (error, trending-down icon), **Within noise** (neutral outlined, never green or red), **No change**, **Not comparable** (a side has no value; a category on one side only reads "Not in the baseline" or "Not in this run"). A withheld headline on either side replaces accuracy, all trials pass and reliability with "Withheld" and Not comparable; cost, latency, calls and recall are still compared. A note under the page explains within noise.
- **Questions that changed:** **Fixed** and **Broken** lists (side by side from `lg`), question text (id under it), category, and **This trial** and **Baseline trial** links to `/…/:id/trials/:trialId` on each side ("No baseline trial" when the API names none). Each link's accessible name starts with its visible words, the question following in visually hidden text ("This trial: Total revenue by region for 2024"; WCAG 2.5.3).
- **What else differs** (`CompareDifferences.tsx`): Commit (Same commit, Different commits, Not recorded) with both short SHAs; Semantics (Same semantics, Different semantics, Not recorded) with both states; Settings: "Same settings" or the differing dotted keys as chips (names only, never values; a long key wraps inside its chip, so a phone never scrolls sideways). The page's grids use `minmax(0, 1fr)` columns for the same reason.
- **Arms not compared:** shown only when an arm has no match: "Only in this benchmark" and "Only in the baseline", each arm with its mode.
- **States:** skeletons while loading; 409 `BENCHMARK_SUITE_MISMATCH` is an `EmptyState` "These benchmarks cannot be compared" with the API's message and **Back to the benchmark** (no Set as baseline, no Retry); any other refusal (404, 400 `INVALID_BASELINE`) is an `ErrorBanner` with Retry.

### 9.7j Trial (admin drill-down page)

`/admin/settings/benchmarks/:id/trials/:trialId` (`pages/admin/BenchmarkTrialPage.tsx`, issue #254, spec `docs/specs/BENCHMARKS.md` §8, §11.5; mock `docs/benchmarks/mocks/05-trial-drill-down.html`) is a wide page under the Benchmarks card (same route guard). Data: `GET /api/benchmarks/:id/trials/:trialId` and the benchmark (its name, arm order and trials per question). It never shows a result row: the API stores row counts and the kind of mismatch only. Components: `components/benchmarks/trial/` (wording in `trialFormat.ts`).

- **Header:** the question as the `h1` (`h5` size; the question id when the suite no longer has it, with the chip "Question no longer in the suite"), back link to the benchmark (omitted below `sm`), the verdict chip with its reason ("Fail · wrong result", "Error · timeout", Pass, Skipped, Pending, Running), "Chat removed" when the trial's chat was deleted, and a facts line "ambiguous_join · arm A, Ontology · gpt-5.5 · trial 2 of 3 · 7.4 s · 2 model calls · 9,912 tokens · $0.051" ("at least" when a price was unknown); the question id and "follow-up of q12" under it.
- **States:** an info `Alert` for pending, running and skipped trials, and for a removed chat ("Everything below comes from the trial row"); an error `Alert` for the `error` verdict (an infrastructure failure, left out of accuracy). A failed load is an `ErrorBanner` with Retry.
- **Checks:** one tile per named check (one column below `sm`, two to `lg`, four from `lg`): "Outcome is the one expected", "Rows match the reference", "No query was sent", "Every join is a declared relationship", each with Passed or Failed (icon and word) and the API's value-free detail; an ontology arm adds "Context pack held every needed dataset" (Passed, or Missed some, with the recall). No check: "No check was recorded: the trial stopped before it was graded."
- **SQL:** Reference SQL beside Generated SQL from `md` (stacked below), each "Returns 57 rows" and a syntax-coloured block (`SqlBlock.tsx`: `react-syntax-highlighter` with `sqlHighlightStyle.ts`, colours from theme tokens that meet AA on the block in both modes: keywords primary and bold, strings the accent, numbers success, comments the secondary text in italics; wraps, 44 px **Copy** button). No reference SQL: "this question expects cannot answer"; no generated SQL: "The agent sent no query." A mismatch is a warning `Alert` in words ("An expected row was not found in the result (expected 1 row, got 1 row)").
- **Grounding:** context-pack recall (ontology arms), revisions, caveats shown, a fallback; then, from the API's `grounding` (issue #293; names only, never a value), side by side from `md`: **Context pack**, the datasets in pack order as a numbered list ("3 datasets in pack order · 2 needed by the reference SQL"), each dataset the reference SQL reads marked with an outlined "Needed" chip with a check icon (text and icon, not colour alone); with no reference SQL (`neededKnown: false`) nothing is marked and the line reads "needed datasets are unknown: the question has no reference SQL". **Join path**, the resolver's joins as numbered steps "orders → dim_date via orders_ship_date" (many side → one side, relationship name muted); "Single dataset, no joins" for an empty path and "Not recorded" when no join plan was stored. `grounding: null` reads "Not recorded" in place of both. The schema-only control arm says instead that it has no ontology grounding (no context pack, no join path). Last, the recorded guards as chips ("Ambiguous date · did not act", "Concept coverage · acted · 2 concepts missing"; warning outline when it acted).
- **Model calls:** Duration, Time to first text, Model calls, Tokens ("9,466 in · 446 out"), Cost; tables of the models that served the trial (provider, model, calls) and time per phase. **Open full trace** (only when the API returns `trace`, i.e. with `data_agent:read`) opens a dialog (full screen on a phone) with the Data Agent's `LlmTracesSection` fed by `GET /api/benchmarks/:id/trials/:trialId/traces`; without the permission the section says the trace needs it because prompts can hold indexed values; a removed chat reads "Chat removed: no trace".
- **This question across the benchmark:** per arm its attempts as verdict chips, each linking to its trial (the link's name is its visible "Trial 1 Pass", then the arm and reason in visually hidden text), the open one marked "(this trial)" (`aria-current`), and "1 of 3 passed" (judged trials only).

### 9.7k Answers (admin card page)

`/admin/settings/answers` (`pages/admin/AnswersPage.tsx`, `components/answers/`, spec `docs/specs/ANSWERS.md`) is an admin card page: card "Answers" in the AI group, permission `data_agent:diagnostics`. It uses `SettingsPage` (`wide`) directly. The old address `/admin/settings/diagnostics` redirects here and keeps the query string.

- **Header:** an **Ontology** picker and a **Period** picker (Last 7 days, Last 30 days by default, Last 90 days, All time, Choose days with From and To). An old link with `from` or `to` and no `period` counts as chosen days; one with no dates shows the last 30 days.
- **Tabs:** listed in `components/answers/tabs.ts`, kept in `?tab=`: **Answers**, **Insights**, **Questions** (only while question usage is on) and **Settings** (only with `system_settings:read`). The first three read the ontology and period of the header; the pickers do not show on Settings. Without an ontology: `EmptyState` "Choose an ontology".
- **Tiles:** Answers, Helpful, Not right, To verify (`Tile.tsx`; two per row below `md`). They count the period, whatever the list filters. **To verify** is a button: it clears the other list filters and sets `outcome=answer`, `rating=up`, `verified=no` and `savable=yes`; pressed again it clears them. The period stays.
- **Filters:** one button each (`FilterButton.tsx`): Outcome, Rating, Verified, Mode, Asked by, Signal, Model (offers the models seen so far; another name can be typed). Asked by leaves out pending invitations. A set filter reads "Outcome: Failed" and a click removes it. Below `md` only the filters in use show, until **Filters** is pressed. While the address holds `savable`, a remove-only button "Can be saved: Yes" (or "No") shows next to Verified. **Clear filters** appears with two or more.
- **List:** a `ResponsiveList`: Question (at most three lines, with "asked by · time" and a Follow-up chip), Outcome, Rating (reason and "review asked" under "Not right"), Verified (a dash unless the outcome is an answer), Model ("+N" with a tooltip, or "Not recorded"), Tokens, Duration. Below `md` it is cards: the question in full, then the chips, then model, tokens and duration. 25, 50 or 100 rows per page. **No cost in money anywhere.**
- **Open** on each row opens that answer (§9.7l). "Opening an answer is recorded in the audit log."
- **Download** (`AnswersDownloadMenu.tsx`): **Answers** (Excel, CSV; the current filters) and **Diagnostics** (JSONL, Markdown, with the level choice of §9.5b; at most the newest 500 answers). The Verified, Can be saved and Model filters do not apply to the diagnostics files; the menu's note says so. The menu says how many answers a file holds. When the history cuts the period, the diagnostics files start at the list's `historyFrom`: the menu says from which day, and that older answers marked "keep" are not in them, in place of a number. The two diagnostics items are disabled until the list has loaded. A cut file shows an info `Alert` ("Exported the newest 500 of 1,234 answers.").
- **Address:** the ontology, tab, period, filters and page are query parameters. A page past the end goes back to the first page.
- **States:** skeleton on first load; `ErrorBanner` with retry; "No answers match" with **Clear filters**; "No answers in this period" with **Show all time**; "No answers yet". A **To** day before the **From** day is marked on the field and nothing is requested. "History starts on {date}" shows when the API returns `historyFrom`.
- **Answers off** (from `GET /api/data-agent/features`, not from a 404): the tabs other than Settings show `EmptyState` "Answers is off" with **Open Settings** (only for someone who can see that tab), and no pickers.
- **Settings tab** (`components/answers/AnswersSettingsTab.tsx`): outlined cards, at most 840 px wide. Three switches (**Answers for administrators**, **Feedback in chats**, **Record question usage**), each with a chip and a sentence for the saved state; **History** as a toggle group with **Other** and a number field; **Keep usage for** (Always, or a number of days from 30 to 3650); **Rebuild usage** (`RebuildUsage.tsx`, #1059: its own ontology picker, kept in the address, then the progress of the latest rebuild; hidden without `data_agent:diagnostics`, disabled with the reason while Answers or question usage is off); **Download the data** (Excel, CSV; hidden without `data_agent:diagnostics`, disabled while Answers is off); **Always recorded**.
- **Saving:** one **Save changes** and one **Discard** for the tab; only changed keys are sent; a 409 keeps the edits (§7.8). A shorter history or a shorter time for usage is confirmed with `useConfirm` (destructive). The tab bar reads the switches again after a save, so Questions comes and goes at once. Without `system_settings:write`: the read-only line, disabled controls and no Save.
- **Feedback off** (chat): no feedback buttons; a rating already given is one line of text under the answer ("Your rating: Not right · …").
- Shots (`scripts/ux-screens/web.mjs`, dark, desktop and phone): `admin-answers`, `admin-answers-to-verify`, `admin-answers-empty`, `admin-answers-download`, `admin-answers-insights`, `admin-answers-questions`, `admin-answers-questions-unused`, `admin-answers-suggestions`, `admin-answers-settings`, `admin-answers-shorten`, `admin-answers-off`, `agent-feedback-off`.

![The Answers list for one ontology with its figures, filters, and the outcome, rating, verified state, model, tokens and duration of each question, dark](ux/screenshots/web-admin-answers-desktop-dark.png)
*Answers of one ontology (sample data).*

![The Settings tab of Answers with the three switches, how long the history and usage are kept, a usage rebuild that runs, the download and the note on what is always recorded, dark](ux/screenshots/web-admin-answers-settings-desktop-dark.png)
*The Settings tab (sample data).*

**Insights tab** (`?tab=insights`; `components/answers/InsightsTab.tsx`, with the derived figures and links in `insightsView.ts` and the chart in `RatingsPerWeekChart.tsx`; screenshots and rules in `docs/specs/ANSWERS.md`, "Insights"):

- **Top line:** the days covered, and **Download data** (Excel, CSV of the period; `AnswersDownloadMenu` with `dataOnly`).
- **Tiles** (`Tile.tsx`, `TILE_GRID`): Helpful rate, Answers rated, Could not answer, Verified queries; below them Median duration and Tokens per answer, each two columns wide from `md`. Two columns below `md`, so on a phone. No cost.
- **Blocks:** outlined cards with an `h2`. Ratings per week beside the reasons, and unanswered topics beside "What to do next", side by side from `lg`; the two tables across the full width.
- **Ratings per week:** stacked columns (`@mui/x-charts`, loaded lazily, no animation). `BRAND_SERIES` series 1 is helpful, series 2 not right. The chart is `role="img"` with a name, an own legend, a tooltip per column and the total above it (left out when the columns are too narrow). "Ratings per week as a table" opens the same numbers and describes the chart. Newest 52 weeks at most.
- **Why answers were not right:** text bars, not a chart: a list with the reason in words, a bar in series 1 colour (`aria-hidden`) and the count, so it needs no table. On a phone the bar goes under the label.
- **Tables:** `ResponsiveList` (cards below `md`), 10 rows, then "Show all N" / "Show fewer".
- **Weakest:** an outlined `warning` chip beside the dataset name; it is text, so colour is not the only sign.
- **Rates:** under 5 rated answers, the counts and "too few to judge".
- **States:** `CardSkeleton`; `ErrorBanner` with retry; `EmptyState` "No answers in this period" (**Show all time**) or "No answers yet"; an info `Alert` when the figures are cut; a block with nothing to show says so in one sentence.

**Questions tab** (`?tab=questions`, #1058; `components/answers/QuestionsTab.tsx`; contract in `docs/specs/QUESTION-USAGE.md`, "Screens"). Shown only while `GET /api/data-agent/features` says `usage.enabled`; a 404 from its routes goes back to the Answers tab and reads the switches again.

- **Order:** the days covered, four tiles, **What people ask** (`QuestionGroups.tsx`), **What is used** (`ElementsUsed.tsx`), then **Why an answer has no complete pattern** beside **Download** (stacked below `lg`). **Suggested verified queries** go first, above the days, because they do not follow the period.
- **Suggested verified queries** (`SuggestedVerifiedQueries.tsx`, #1059): always the last 90 days, and the card says so. Five per page (`suggestionsPage` in the address): label, question, one outlined chip per reason, figures, then **Review** (contained, a link to the answer) and **Dismiss** (outlined, only with `ontologies:write`, asks first). On a phone the two buttons share the width under the row. **Dismissed (n)** below the card opens who dismissed what and when, with **Restore**; it is not there when nothing is dismissed.
- **Tiles:** a percentage with the two counts behind it, or a dash when there is nothing to divide by. **Tokens per answer** also lists Simple, Analytical and Other under a line; answers that recorded no tokens are left out and the caption says so. No cost.
- **What people ask:** the label, then the latest question in quotes. **Open** goes to that answer; a row without one says why. Sort by answers, people or tokens. The pattern chip has its sentence as a tooltip.
- **What is used:** buttons for Metrics, Fields, Datasets, Concepts and Joins, and for **Used** and **Never used**. Metrics and fields have one row per way of use. The line above the list also says how many fields are not counted. Names that were never used are a list in up to three columns, one on a phone, with an info `Alert` when it is cut.
- **Pages** (`Pager.tsx`): "Showing 1 to 10 of 190", then "Page 1 of 19" between two 44 px buttons. The API pages; `page` and `elementsPage` in the address are independent, as are `sort`, `kind` and `used`.
- **Sentences:** every code is worded in `usageText.ts` only; a code this build does not know shows as its own words.
- **States:** each block has its own skeleton, `ErrorBanner` with retry and empty sentence. A period with no records shows `EmptyState` "No answers recorded in this period" with **Show all time** and, for someone who can see it, **Open Settings**.

![The Questions tab with suggested verified queries, four figures, the questions people ask, the metrics used, why answers have no complete pattern, and the download, dark](ux/screenshots/web-admin-answers-questions-desktop-dark.png)
*The Questions tab (sample data).*

![Five suggested verified queries with their reasons, figures, Review and Dismiss, and one dismissed suggestion that can be restored, dark](ux/screenshots/web-admin-answers-suggestions-desktop-dark.png)
*Suggested verified queries, with the dismissed list open (sample data).*

![What is used with Fields and Never used selected, the line on the fields that are not counted and the note that the list is cut, dark](ux/screenshots/web-admin-answers-questions-unused-desktop-dark.png)
*Fields no answer used (sample data).*

### 9.7l One answer (admin drill-down and ontology page)

One component, `components/answers/AnswerDetail.tsx`, on `/admin/settings/answers/:ontologyId/:messageId` (back "Answers", to the list as it was) and `/ontologies/:id/answers/:messageId` (back "Review"). Behaviour, states and permissions: `docs/specs/ANSWERS.md`, "One answer".

- **Frame:** `PageContainer wide` → `PageHeader` (`h5`, the question as the title, the facts as `children`).
- **Two columns from `md`,** one below: Answer, Query and Conversation; then Feedback, Verified query (accent border), Run and More. Each is an outlined `section` with an overline `h2`.
- **A record, not a chat:** `ChatMessage readOnly` keeps only the message and `ontologyId`: no frame, no actions, no inputs. Reuse it wherever a message is shown to someone who is not in the chat.
- **Warnings** before saving a verified query are outlined warning `Alert`s. They never disable the button.
- **States:** two `CardSkeleton` while loading; `EmptyState` with no retry for 403, 404 and `ANSWER_OUTSIDE_HISTORY`; `ErrorBanner` with retry for other failures.
- **Phone:** the columns stack; buttons and links are at least 44 px.
- Shots (dark, desktop and phone): `admin-answer`, `admin-answer-saved`.

![One answer in Administration with its result, query, conversation, feedback, run facts and the card to save it as a verified query, dark](ux/screenshots/web-admin-answer-desktop-dark.png)
*One answer before it is verified (sample data).*

### 9.7m Sample data (admin card page)

`/admin/settings/sample-data` (`pages/admin/SampleDataPage.tsx`, `components/sample-data/`, spec `docs/specs/SAMPLE-DATA.md`) is an admin card page. Card "Sample data" in the Platform group, permission `system_settings:read`.

- **About panel:** what the sample gives, the database name, the download, the OpenAI key use, source and licence. **Install sample data** sits under it.
- **Blocked:** a warning, the administrator's SQL in a copyable block, and **Check again**.
- **Running or failed:** a `StepProgressCard` job card (§9.9), with the connection notice when polls fail. A failed one has a sentence per code, **Try again** and, for an install, **Remove**.
- **Installed panel:** links to the connection, semantic model and ontology, **Ask a question**, **Remove**, and when something is missing an info notice and **Finish installing**.
- **Remove** confirms first (`useConfirm`, destructive) and lists what goes. A 409 `SAMPLE_DATA_IN_USE` lists what is in the way, with links.
- Buttons are hidden without the permissions of their route.
- **Words:** `components/sample-data/sampleDataText.ts`.
- Shots (`scripts/ux-screens/web.mjs`, dark, desktop and phone): `admin-sample-data-not-installed`, `-blocked`, `-installing`, `-failed`, `-ready`, `-no-embeddings`, `-remove`, `-in-use`.

![The Sample data page before an install, dark](ux/screenshots/web-admin-sample-data-not-installed-desktop-dark.png)

### 9.7n AI usage (admin card page)

`/admin/settings/ai-usage` (`pages/admin/AiUsagePage.tsx`) and the page of one person, `/admin/settings/ai-usage/users/:userId` (`pages/admin/AiUsagePersonPage.tsx`). What they show: `docs/specs/AI-USAGE.md`. Card "AI usage" in the AI group, permission `ai_usage:read`. Tokens only, never money.

- **Order:** header with **Export**, one panel with the filters, the four totals and the five token types, then Tokens per day, By feature beside By model (stacked below `md`), and By person.
- **Address:** the period, the filters and the page are query parameters. A person's page keeps the period, and its back link returns with it.
- **Token types** always have the same order and colour: Input, Cached input, Output, Reasoning, Embeddings, series 1 to 5 of `BRAND_SERIES` (`components/ai-usage/tokenTypes.ts`).
- **Numbers:** `TokenCount` shows a compact number (`950`, `12.4K`, `48.2M`, `1.2B`, from `utils/formatTokens.ts`) and carries the full one in its `title` and `aria-label`. The tooltip and the table of the chart show full numbers.
- **Chart:** `TokensPerDayChart` draws stacked bars with a legend, a dashed line for a daily cap, and "Tokens per day as a table" under it.
- **By person:** a `ResponsiveList` with "All {n} people" as its last row; 25, 50 or 100 rows per page. The five token types drop out of the table below `lg`; a phone card shows them. `BudgetMeter` shows today against the cap; a `StatusChip` says "Near cap" or "Cap reached".
- **Export** (menu as in §9.5b): three levels of detail as radio items, then CSV or JSON. After it, "Usage exported"; a cut file adds an info `Alert`, "The file holds the newest 100,000 calls of 240,113."
- **States:** skeletons on first load, `ErrorBanner` with retry, "No AI usage in this period", "Person not found". While new figures load, the old ones stay, dimmed.
- The parts in `components/ai-usage/` take plain props, so other pages can show the same figures.
- Shots (`scripts/ux-screens/web.mjs`, desktop and phone): `admin-ai-usage`, `admin-ai-usage-export`, `admin-ai-usage-person`.

![AI usage: filters, totals, token types, tokens per day, by feature, by model and by person, dark](ux/screenshots/web-admin-ai-usage-desktop-dark.png)
*AI usage of a deployment (sample data).*

![AI usage of one person who reached the daily cap, dark](ux/screenshots/web-admin-ai-usage-person-desktop-dark.png)
*AI usage of one person (sample data).*

### 9.7o AI usage (settings card page)

`/settings/ai-usage` (`pages/settings/AiUsageSettingsPage.tsx`) is a user card page: everyone sees their own tokens. It is built from the parts of §9.7n and asks only for `GET /api/ai-usage/me`.

- **Order:** a budget alert when there is one, Today, The last 30 days (with the period control, the totals and the five token types), Tokens per day, Where the tokens went, and a line that says who sets the limit.
- **Today** with a cap: `BudgetMeter`, what is left and the time until the count starts again. Without a cap: today's number and "No daily limit", with no meter and no alert.
- **Alerts:** amber near the cap, red at the cap, both inside the page.
- **Period:** 7, 30 or 90 days as toggle buttons of 44 px, kept in the address (`?days=7`). It changes every panel but Today.
- **States:** skeleton, `ErrorBanner` with retry, and "You have not used any AI tokens in this period" with Today still shown.
- Shot (`scripts/ux-screens/web.mjs`, light and dark, desktop and phone): `settings-ai-usage`.

![A person's own AI usage near the daily cap: today, the last 30 days, tokens per day and where the tokens went, dark](ux/screenshots/web-settings-ai-usage-desktop-dark.png)
*A person's own AI usage (sample data).*

### 9.7p Change history (admin card page)

`/admin/settings/change-history` (`pages/admin/ChangeHistoryPage.tsx`, `components/admin/ChangeHistoryForm.tsx`; settings in `docs/specs/SETTINGS.md`, design in `docs/specs/CHANGE-HISTORY.md`). Five cards in one column:

- **Retention:** two `WholeNumberField`s and **Save Changes**. At 0 the text under the field says that everything is kept. A shorter history is confirmed first (`useConfirm`, destructive): older versions are deleted at the next daily run and this cannot be undone. A longer one is saved at once.
- **Always kept, whatever the age:** what retention never deletes.
- **Stored today:** five `StatTile`s from `GET /api/change-history/stats` (two per row on a phone). When they cannot be read, a warning with **Try again** takes their place, and the settings still work.
- **Dates and times** and **Who can do what:** one short text each.

![The Change history page with the retention fields, what is always kept and what is stored, dark](ux/screenshots/web-admin-change-history-desktop-dark.png)

### 9.7q LLM providers (admin card page)

`/admin/settings/llm-providers` (`pages/admin/LlmProvidersPage.tsx`, `components/admin/LlmProviderCard.tsx`; rules in `docs/specs/LLM-PROVIDERS.md`). It is the pattern for **things that own a short list**: one outlined card per owner on the page itself, with the list inside.

- **Card head:** name, type chip, a second line for the address; to the right the last test, the switch and the icon actions, then **Add model**. Below `md` the actions go under the name and **Add model** to the foot of the card at full width.
- **List:** `ResponsiveList`: a table from `md`, divided entries inside the same card below it, never cards in a card.
- **Default:** a filled star is a mark, not a button; an outlined star is the action and asks first, naming the new and the former one.
- **What is off and why:** an action that can never work (deleting the default) is disabled with a tooltip. One that the server decides stays usable, and its refusal is a sentence in the same card.
- **Test before saving:** the dialog's main button is disabled until the test of exactly these values passed; every change clears the result. The three checks are listed with what to do about a failure. When Knecta knows the remedy, the result has a button for it ("Use Tool call and test again"), and a result below the fold is scrolled into view.
- **Rare settings** ("Step settings", "Advanced settings") are outlined accordions that are closed at first and say in the summary how many settings are changed.
- **Stored secrets:** an empty field with `********` as placeholder and "Leave this empty to keep it".
- **A switch for one provider type** ("OpenAI API", `components/admin/OpenAiApiSetting.tsx`): a section of its own below the cards, one switch for OpenAI and one for Azure OpenAI, only with `system_settings:read`. Each is shown when a provider of its type is saved, both when none is. Each row is at least 44 px high, says On or Off in words, saves at once and confirms with a snackbar; a failed save shows its error under that switch. Without `system_settings:write` they are disabled and the section says "Read-only". The section loads and fails on its own, so the cards stay.
- Shots (`scripts/ux-screens/web.mjs`, light and dark, desktop and phone): `admin-llm-providers`, `admin-llm-provider-checks`, `-provider-add`, `-provider-advanced`, `admin-llm-model-add`, `-model-steps`, `-model-steps-fine`, `-model-default`, `-model-refused`, `admin-llm-openai-api`; dark only: `-model-access`, `-model-advanced`, `-model-proposal`.

![A model with the model of one step changed, dark](ux/screenshots/web-admin-llm-model-steps-desktop-dark.png)
*Step settings of a model (sample data).*

### 9.8 Do / Don't (all patterns)

- Do keep the order: header, filters, error, skeleton, content, empty state.
- Do give icon-only buttons an `aria-label` that names the item.
- Don't set side padding, `100vh` or your own `Container` in a page.
- Don't show a blank page while loading: skeleton on first load, then content.

### 9.9 Long-running work

**What and why.** Work that runs on the server after the request that started it has answered. It looks and behaves the same everywhere: the person sees how far it is, a lost connection never reads as a failed job, and the page catches up by itself (epic #812). Mocks: `docs/ux/mocks/long-running-work/`. Excel export, check and import of a workbook (epic #1257) follow this section, for semantic models and ontologies, and so does a new semantic model from a workbook. Mocks in [`docs/ux/mocks/excel-workbooks/`](ux/mocks/excel-workbooks/), spec [`specs/EXCEL-WORKBOOKS.md`](specs/EXCEL-WORKBOOKS.md).

| Work | Card | Words |
|---|---|---|
| Ontology build | `OntologyBuildCard` | `buildText.ts` |
| Deletion of an ontology, of a semantic model | `OntologyDeletionCard`, `SemanticModelDeletionCard` | `deletionText.ts` beside each |
| Ontology Doctor's check-up | `DoctorProgressCard` | `doctorProgressText.ts` |
| Semantic model run (generation, regeneration) | `RunProgressCard` | `runs/runText.ts` |
| Synonym suggestions for many fields | `SynonymJobCard` | `synonymJob.ts` |
| Rebuild of the question usage | `RebuildUsage` | `rebuildText.ts` |
| Data import | `ImportProgressCard` | `importText.ts` |
| Excel export, check and import of a semantic model or an ontology, and a new model from a workbook | `ExcelExportCard`, `ExcelImportDialog`, `NewModelExcelDialog` | `excel/excelText.ts` |
| Check and import of a YAML or JSON file of an ontology or a semantic model | `ExcelImportDialog` | `excel/excelText.ts`, `excel/excelSubject.ts` |
| Export of an ontology as a complete package | `ExportOntologyDialog`, then the export card (`usePackageExport`) | `package/packageText.ts` |
| Import of a package: read, check, import | `OntologyPackagePage` (`PackageCards`, `PackageChoices`) | `package/packageText.ts` |
| Benchmark suite operations, generated semantics, public packs, component checks | `BenchmarkJobCard` | `benchmarkJobText.ts` |

The refresh of the value index has the compact form only. An answer benchmark is measured in trials, not steps: it keeps its own views (§9.7e, §9.7h) and follows the rules on the connection notice and polling. So does an answer in the Data Agent chat (#817).

**The card** (`ui/StepProgressCard.tsx`), for a job with named steps: an outlined card with a title, a status line ("Step 2 of 5" or the outcome, then the elapsed time), a large percentage and a bar, the steps as an ordered list, a foot and buttons. The caller gives every word.

- `percent` is what the API reported. `null` means it runs and the percentage is not known: the bar is indeterminate and no number shows. Left out means the job ended: no bar.
- Each step has an icon and a word for its state (waiting, running, done, failed, skipped), never colour alone. A running step may show its count and a thin bar.
- `tone` (`error` or `warning`) colours the border, the failed step and the bar.
- `role="status"` holds the step or the outcome, so it is announced when the step changes, not on each count or second. Bars have accessible names. The spinning icon stops under reduced motion.
- `notice` is the slot above the title for the connection notice. While it shows, the status line ends with "last update at HH:mm:ss" (`lastUpdateAt`) in place of the elapsed time.

**Stopped at the daily AI budget** (`TOKEN_BUDGET_EXCEEDED`, `docs/specs/AI-USAGE.md`). Nothing is broken, so the card has the `warning` tone and its status starts with "Stopped. It stopped because you reached today's AI budget. You can retry at 12:00 AM UTC.", then what is kept. The words are in `components/ai-usage/budgetText.ts`. The retry is a `BudgetRetryButton`: while the budget is used up it is off, with the reason beside it.

**The budget notice** (`components/ai-usage/AiBudgetNotice.tsx`) stands above every question box, only for a person who has a daily cap: amber with a close button near the cap, red without one at the cap. Both have `role="status"` and the link "See my usage". At the cap the `AskComposer` is off with `disabledReason` "You can ask again at 12:00 AM UTC".

**The compact form** (`ui/JobStatusCompact.tsx`), for a list row or a header card: the status chip and, when there is something to say, the percentage, a thin bar and one line ("Step 2 of 5 · …"). `percent` works as on the card; `fullWidth` for a phone card. One function per process fills it:

- `ontologyJobStatus` (`components/ontologies/ontologyJobStatus.ts`): an ontology's build or deletion, on the Ontologies list and the benchmark suite page.
- `runJobStatus` (`components/semantic-models/runs/runText.ts`): a generation run, on the semantic models list and its Runs tab with **See progress**, and on a model's page for a regeneration whose dialog is closed (`RegenerationStatus`).
- `modelJobStatus` (`components/semantic-models/deletion/deletionText.ts`): the deletion of a model, on the semantic models list. A row with a model that is being deleted shows the deletion, never a run.
- `suiteJobStatus` (`components/benchmarks/jobs/benchmarkJobText.ts`): an operation on a benchmark suite, on the Benchmarks page.
- `doctorJobStatus` (`doctorProgressText.ts`): a running check-up in the ontology page header: only the chip on the Doctor tab, where the card is, and the line and bar on the other tabs; the Doctor tab also carries a running mark. The ontologies list does not show a check-up.

The Excel reminder of a job whose dialog is closed (`useExcelPanel`, **See progress** or **See the result**) uses it too. The shared Excel parts take their routes from a base path (`ExcelRoutes`) and their words from the subject (`ExcelSubject`; the words of the kind of file are `ExcelSubject.words`, a `FileWords`: workbook by default, YAML or JSON); one hook, `useExcelPanel`, gives a page the menu action, the dialog and the cards. A further kind of file is added by words and routes, never by a second window or card.

**A file that is checked quickly** (`words.quick`, YAML and JSON): for the first second the start button is busy and no card shows, so a short job goes straight to its result. Only live work is held back.

The Data imports list (a live import), the synonym banner of the Tables tab and the value index (`ValueIndexStatus`) use it too. A list with several polls shows one connection notice.

**The connection notice** (`ui/ConnectionNotice.tsx`): amber, outlined, with an icon and `role="status"`: "Connection lost." and one sentence from the caller, which says that the work goes on (for example "This does not stop the build.") and ends with `CATCHES_UP`, "This page tries again every few seconds and catches up by itself.". It shows after 3 failed polls in a row and clears on the next success. The Data Agent chat shows it at once when the stream of an answer drops (or the request for it gets no answer), between the messages and the question box, outside the scrolling thread, so it stays in view however long the answer is: "Your answer is still being written on Knecta. This page catches up by itself; nothing needs to be asked again." It stays until the answer has ended. A chat opened while its answer is written shows the activity line from the stored activity, and the notice only after 3 failed polls. A failed poll is never a red error and never removes what is on screen. It sits inside the card of the work; elsewhere it stands with the view that it concerns.

**Polling** (`hooks/usePolling.ts`). Reading a `GET` is the source of truth for progress. `usePolling(fn, { active, intervalMs })` returns `{ failing, lastSuccessAt }`.

| Rule | Value |
|---|---|
| Interval | 3 s (`POLL_MS`) unless the caller says otherwise: Ontology Doctor 2 s, benchmark screens 5 s (the suite page follows one ontology build at 3 s), a stopped deletion 15 s, a value index that is not being refreshed 15 s, the header's work in progress 5 s, or 60 s while nothing runs (§6.8a) |
| Overlap | None: the next wait starts when the call before it has ended |
| After a failure | The wait doubles, up to 15 s (`POLL_MAX_WAIT_MS`), or stays at the interval if that is longer; a success resets it |
| `failing` | True after 3 failures in a row (`POLL_FAILING_AFTER`) |
| Hidden tab | No calls; one call at once when the tab shows again |
| End | `active: false` stops it and clears `failing` |

`fn` keeps what is on screen and rejects when the poll failed. A 404 is the caller's to decide (a deleted ontology or model is finished): it handles it and resolves. A screen that follows a job uses this hook and builds no timer loop of its own. Home's first-run block still polls with its own timer (§9.6). The event stream of a semantic model run only adds the log, the collapsed **Activity** section under the card.

**Words.** "Step x of n"; only the counts the API reports; **no remaining time**; elapsed time counted from the start the server recorded; "Started by {name} at {time}" where the API says who. "You can leave this page" says what goes on without the page, and "even if Knecta restarts" is added only where that is true (the deletion of an ontology or a semantic model, not a build, a run or an import). Step titles and error sentences live in the web, in one `…Text.ts` file per process; an error code is never shown raw.

**Cancel.** Only where the process supports it: a button on its view that asks first through `useConfirm` and calls the process's cancel route; a refused or failed request is said on the page. Semantic model runs (**Stop the run**), synonym suggestions (**Stop**), a usage rebuild (**Cancel**), data imports, answer benchmarks and the Ontology Doctor's check-up (**Stop the check-up**) ask. An ontology build, a deletion and the operations on a benchmark suite cannot be cancelled. The chat's **Stop** on an answer asks no confirmation.

**Shared type.** `types/jobProgress.ts` holds `JobProgressView`, the one shape a job's API returns (`kind`, `status`, `percent`, `stepIndex`, `stepCount`, `steps[]` with `key`, `state`, `done`, `total` and `errorCode`, the times, `startedBy`, `errorCode`, `canCancel`, `canRetry`). Every job returns it except the ontology build and the ontology deletion, which still return their own shapes. The card takes its step states from it (`JobStepState`).

<table>
<tr>
<td align="center"><b>Running</b><br><img src="ux/screenshots/web-semantic-model-run-running-desktop-dark.png" width="420" alt="The card of a generation run at step 2 of 6 with counts and Stop the run, dark"></td>
<td align="center"><b>Connection lost</b><br><img src="ux/screenshots/web-semantic-model-run-connection-lost-desktop-dark.png" width="420" alt="The same card with the amber connection notice and the time of the last update, dark"></td>
</tr>
<tr>
<td align="center"><b>Stopped</b><br><img src="ux/screenshots/web-semantic-model-run-stopped-desktop-dark.png" width="420" alt="The card of a run that stopped at step 3, with the reason and the next action, dark"></td>
<td align="center"><b>Compact form on a list</b><br><img src="ux/screenshots/web-semantic-models-desktop-dark.png" width="420" alt="The semantic models list with the chip, percentage, bar and step of a live run, dark"></td>
</tr>
</table>

Screenshots, in `scripts/ux-screens/web.mjs` (light and dark, desktop and phone). Each process has its states beside each other:

| Work | Shots |
|---|---|
| Semantic model run | `semantic-model-run-running`, `-run-connection-lost`, `-run-stopped`, `semantic-model-runs`; done is the Run report, `semantic-model-run-report` |
| Regeneration | `semantic-model-regeneration-status` (the model's page), `-running`, `-connection-lost`, `-stopped`, `-done` |
| Synonym suggestions | `semantic-model-bulk-synonyms-running`, `-connection-lost`, `semantic-model-bulk-synonyms` (the result) |
| Ontology build and deletion | `ontology-build-*`, `ontology-delete-*`, `ontologies-building`, `ontologies-deleting` |
| Deletion of a semantic model | `semantic-model-delete-*`, `semantic-models-deleting`, `semantic-models-deleted` |
| Ontology Doctor | `ontology-doctor-running`, `-running-full`, `-connection-lost`, `-run-cancelled`, `-run-failed` |
| Value index | `ontology-values-*` |
| Rebuild of the question usage | `admin-answers-settings` |
| Data import | `data-import-*`, `data-imports` |
| Package export | `package-export*`, `package-running`, `package-ready`, `package-failed` |
| Package import | `ontology-new-package`, `package-choose`, `package-checking`, `package-checked`, `package-importing`, `package-stopped`, `package-done`, `package-not-read` |
| YAML or JSON file, ontology and semantic model | `ontology-file-pick`, `-checking`, `-no-model`, `-other-model`, `-imported`; `semantic-model-import-pick`, `-checking`, `-impact`, `-problems`, `semantic-model-imported` |
| Sample data install and removal | `admin-sample-data-installing`, `-failed`, `-ready` |
| Benchmark suites, packs and checks | `benchmarks-suite-*`, `benchmarks-jobs-*`, `benchmarks-list` |
| Data Agent answer | `agent-connection-lost`, `agent-answer-in-progress`, `agent-answer-stopped` |
| Daily AI budget | `chat-budget-warning`, `chat-budget-reached`, `home-budget-reached` |

---

## 10. Status vocabulary and wording

### 10.1 StatusChip tones

**What and why.** One word means one colour everywhere. "Failed" is always red with an error icon; "Ready" is always green with a check. People learn the colours once.

| Tone | Statuses (backend value) | Chip colour | Icon (`@mui/icons-material`) |
|---|---|---|---|
| Draft | `draft` | default | `EditNote` |
| Waiting | `pending`, `queued` | default | `HourglassEmpty` |
| Live (in progress) | `planning`, `running`, `in_progress`, `generating`, `executing`, `creating`, `rebuilding`, `retrying`, `importing`, `parsing`, `converting`, `uploading`, `connecting`, `deleting` | **info** | `Autorenew` |
| Done | `completed`, `complete`, `succeeded`, `ready`, `active`, `healthy` | **success** | `CheckCircleOutlined` |
| Partial | `partial`, `degraded`, `needs_attention` | **warning** | `WarningAmber` |
| Failed | `failed`, `error`, `revoked`, `breaking`, `needs_treatment`, `deletion_stopped` | **error** | `ErrorOutlined` |
| Stopped | `cancelled`, `expired` | default | `Block` |
| Unresolved | `inconclusive` | default | `HelpOutline` |
| Note | `info` | **info** | `InfoOutlined` |
| Unknown | anything else | default, raw text | none |

Domain mapping, as seen in the app:

| Domain | Status values used |
|---|---|
| Semantic model | `draft`, `generating`, `ready`, `failed` |
| Model or import run | `pending`, `running`/`in_progress`, `completed`, `failed`, `cancelled`, `partial` |
| Ontology | `creating`, `ready`, `failed`; shown from its latest build also as `rebuilding` (a rebuild runs), `retrying` (a retry of the last build runs) and `partial` (ready, but a step failed), and `deleting` or `deletion_stopped` during a deletion. The Status filter keeps the first three |
| Data import | `pending`, `parsing`, `importing`, `completed`, `failed` |
| Connection test | rendered as "Connected" / "Failed" chips (success / error); "Not tested" (default, outlined) without a result |
| Access (`AccessChip`) | not a status: outlined, default colour, with an icon. Your own item: "Private", "Shared", "Everyone". Another person's: "Can use", "Can edit" |
| Access token | `active`, `expired`, `revoked` |
| Ontology Doctor finding severity | `breaking`, `degraded`, `inconclusive`, `info` |
| Ontology Doctor check-up | `healthy`, `needs_attention`, `needs_treatment` when completed; else `queued`, `running`, `failed`, `cancelled` |

The chip is `size="small"`, `maxWidth: 100%`, `flexShrink: 0`, carries `data-status` and an icon (`aria-hidden`), so colour is never the only signal.

### 10.2 Wording rules

| Rule | Example |
|---|---|
| Sentence case everywhere | "New semantic model", not "New Semantic Model" |
| Create buttons: "New &lt;thing&gt;" | "New connection", "New ontology" |
| Confirm titles are questions | "Delete this connection?" |
| Confirm button repeats the verb | "Delete", "Remove", not "OK" |
| Status labels: humanised, capitalised | "In progress", "Ready", "Failed" |
| Empty states say what to do | "No connections yet. Add one to start modelling." |
| Errors say what failed, then offer Retry | "Couldn't load connections." [Retry] |
| Settings card descriptions: one sentence with a full stop | "The email addresses allowed to sign in." |
| Success toasts: past tense | "Profile updated" |
| Failure toasts: "Failed to …" | "Failed to update theme" |
| Search placeholders say what is searched | "Search settings" |
| The CLI uses the same words (§12.9) | "Not authenticated" |

**"Table", not "dataset" (#1508).** In text a person reads (labels, buttons, messages, accessible names, help) a dataset of a semantic model is a **table**, and one from a query is a **table from a query**. `dataset` stays in code, route names, addresses, JSON, exported files, workbook sheet and column names, logs, prompts and the CLI. Where a table of the database and a table of the model meet in one sentence, say "table of the database" and "table of the semantic model". A word built from an element's kind goes through `kindWord` (`components/shell/flowText.ts`).

**The parts, told apart the same way.** The page headers, empty lists and home take each part's question and sentence from `FLOW` in `components/shell/flowText.ts`: connections ("Where is the data?"), semantic models ("What is in the data?"), ontologies ("What does the business mean?"). An empty list also names the next step.

Navigation names: use the **full label** (Chats, Semantic models, Data import, Administration) everywhere except the collapsed rail and the phone bar, which use the compact label (Chats, Models, Import, Admin). The feature itself is still called the Data Agent outside the navigation.

---

## 11. Accessibility

- **Contrast:** at least 4.5:1 for text in both modes (§2.3).
- **Focus:** always visible. Rail rows, the brand button and the rail toggle use a 2 px primary outline. Table rows that open on click are focusable (`tabIndex 0`) and show a 2 px primary outline on `:focus-visible`.
- **Names:** every icon-only button has an `aria-label`: `toggle theme`, `Account menu`, `Back`, `More`, `More destinations`, `Collapse navigation` / `Expand navigation`, `Hide chat list` / `Show chat list`, `Clear settings search`, and item-specific ones (`Delete connection {name}`).
- **Landmarks:** `<nav aria-label="Main navigation">` (rail and bottom bar, never both), `Console navigation` in console mode, `Conversations` in chat. One `<h1>` per page (from `PageHeader` or `AuthCard`; home and a chat draw their own); card titles are `<h2>`; hub card names `<h3>`.
- **Current page:** rail rows and More-sheet rows carry `aria-current="page"`.
- **Live regions:** `EmptyState` and loading skeletons use `role="status"`; `ErrorBanner` uses `role="alert"`; the hub's no-match line uses `role="status"`.
- **Touch targets:** at least 44 px below `sm` (header actions, back link, confirm buttons, list rows min 48 px, the 44×44 icon buttons).
- **Colour is never the only signal:** status chips have icon plus word; the active rail row has a background plus a coloured icon.
- **Reduced motion:** the rail's width transition is disabled under `prefers-reduced-motion: reduce`. Keep other layout transitions at `shorter` or less.
- **Keyboard:** rows open with Enter; dialogs trap focus (MUI); the destructive confirm focuses Cancel first.
- **CLI:** colour is never the only signal either: errors carry `✖`, success `✔`, and colour switches off with `NO_COLOR` (§12.8).

---

## 12. CLI design system

**What and why.** The CLI (`tools/app`, command name `app`) looks like the web app: the same petrol and copper, the same wordmark, the same words. It shows a banner, framed menus and tidy output. It also behaves well in pipes and in terminals without colour.

<table>
<tr>
<td align="center"><b>app --help</b><br><img src="ux/screenshots/cli-help.png" width="460" alt="CLI help with the brand banner"></td>
<td align="center"><b>Interactive main menu</b><br><img src="ux/screenshots/cli-menu.png" width="460" alt="CLI main menu in a frame"></td>
</tr>
</table>

Files: `tools/app/src/utils/brand.ts` (tokens, glyphs, banner, colour decision, painting), `utils/brand-mark.ts` (generated mark), `utils/output.ts` (helpers), `interactive/prompt-theme.ts` (menu look), `interactive/*-menu.ts` (menus), `src/index.ts` (entry: help text, colour flags).

### 12.1 Colour tokens

Terminals are mostly dark, so the CLI takes the web UI's **dark-mode** tokens.

| CLI token (`THEME`) | Value | Relation to the web palette | Used for |
|---|---|---|---|
| `primary` | `#6cb4e8` | `BRAND.dark.primary` | titles, header text, wordmark |
| `banner` | `#6cb4e8` | same as `primary` | the banner mark |
| `info` | `#9acff2` | `BRAND.dark.primaryLight` | info lines, URLs, the menu pointer |
| `accent` | `#fb923c` | `BRAND.dark.accent` (copper) | highlights (exported; the hub node is drawn in the primary colour in Braille) |
| `success` | `green` | terminal's named green | ✔ lines |
| `warning` | `yellow` | terminal's named yellow | warnings |
| `error` | `red` | terminal's named red | ✖ lines, errors |
| `dim` | `gray` | terminal's bright black (ANSI 90) | labels, rules, hints, borders |

Status colours stay the terminal's named green, yellow and red because every terminal palette tunes them for legibility. Contrast of the three hexes on a `#0d1117` terminal ground: primary 8.4:1, info 11.3:1, accent 8.4:1.

**Painting.** `paint(text, color, env, bold)` emits `38;2;r;g;b` (24-bit) when `COLORTERM` is `truecolor` or `24bit`; otherwise the nearest xterm-256 colour (`16 + 36·r + 6·g + b` with each channel rounded to 0–5). Named colours map to ANSI 31/32/33/90. Every coloured string goes through `style(token, text, bold?)`, which returns plain text when colour is off.

Shorthands (`c`): `c.primary`, `c.title` (bold primary), `c.info`, `c.infoBold`, `c.accent`, `c.success`, `c.warning`, `c.error`, `c.errorBold`, `c.dim`, `c.bold`.

### 12.2 Glyphs (no emoji)

| Name | Glyph | Use |
|---|---|---|
| `chevron` | `›` | breadcrumbs / hierarchy |
| `pointer` | `❯` | the selected menu row |
| `ellipsis` | `…` | truncated values |
| `bullet` | `•` | lists |
| `check` | `✔` | success lines |
| `cross` | `✖` | error lines and notices |
| `rule` | `─` | header underlines, separators, table rules |
| `dot` | `·` | separators in headers, hints, subtitles |

Box drawing for frames: `╭ ╮ ╰ ╯ │ ─ ├ ┤`.

### 12.3 Banner

`brandBanner(columns)` returns the banner lines for a terminal `columns` wide (`BANNER_BREAKPOINTS = { full: 60, compact: 26 }`):

| Columns | Form |
|---|---|
| ≥ 60 | **full:** the large Braille mark (7 rows) beside the wordmark `knecta` and the two-line tagline "Turn your databases into knowledge / your whole team can ask." |
| 26–59 | **compact:** the small mark (5 rows) with `knecta` on the middle row |
| < 26 | **narrow:** one line, `◉ knecta` |

`colorBanner(lines, on, env)` paints the mark in `banner` (petrol) and the wordmark bold petrol. It is plain text when colour is off. `helpBanner(output, env, argv)` prints the banner above `app --help` only (`isTopLevelHelp(args)`: exactly `--help`, `-h` or `help`, ignoring `--no-color`), ending with a blank line.

### 12.4 Frames, boxes and notices

<table>
<tr>
<td align="center"><b>Output helpers</b><br><img src="ux/screenshots/cli-output.png" width="460" alt="Header, fields, table, status lines, notice, URLs"></td>
<td align="center"><b>Connection box</b><br><img src="ux/screenshots/cli-connection-box.png" width="460" alt="Bordered connection info box"></td>
</tr>
<tr>
<td align="center" colspan="2"><b>Main menu at 40 columns (borderless frame, stacked hints)</b><br><img src="ux/screenshots/cli-menu-narrow.png" width="320" alt="Main menu at 40 columns"></td>
</tr>
</table>

Constants in `output.ts`: `NARROW_COLUMNS = 56`, `TINY_COLUMNS = 30`, field label width 10.

| Columns | Frame |
|---|---|
| ≥ 56 | round dim border `╭─╮ │ ╰─╯`, 2 columns of side padding, 1 blank row top and bottom; width = widest line + 4, at least 54, at most `columns - 2` |
| 30–55 | borderless: header, blank line, content, hints stacked one per line |
| < 30 | borderless and the header line is dropped too |

Frame content order: **header** (`frameHeader(title)` = bold petrol "Knecta", dim ` v{version}`, dim ` · `, bold title), a blank line, the content lines, a blank line, **key hints**.

**Key hints** (`keyHints(hints, columns)`): dim, joined by `  ·  `; one per line below 56 columns. The real menu uses `MENU_HINTS = ['↑↓ move', 'enter select', 'ctrl-c exit']`.

**Notice** (`noticeLines(message, hint?)`): bold red `✖ message`, then a dim hint line. Example: `✖ Not authenticated` / `Run \`app auth login\` to sign in.`

**Box** (`boxLines(lines, inner, paddingX = 2)`): a `null` entry draws a divider `├─┤`. `connectionBox(params)` builds the "Database Connection" box: a bold petrol title, divider, `Field` rows (Source, Host, Port, Database, User, Password masked, SSL), divider, the URL in the info colour, truncated with `…` so the box stays inside the terminal.

### 12.5 Helper API (`utils/output.ts`)

| Function | Signature | Prints / returns |
|---|---|---|
| `info` | `(message: string): void` | info colour line |
| `success` | `(message: string): void` | green `✔ message` |
| `warn` | `(message: string): void` | yellow line |
| `error` | `(message: string): void` | red `✖ message` (no glyph if the line starts with whitespace: an indented continuation) |
| `dim` | `(message: string): void` | dim line |
| `warnStderr` / `errorStderr` | `(message: string): void` | the same on stderr |
| `bold` | `(message: string): void` | bold line |
| `header` | `(title: string): void` | blank line, bold petrol title, dim `─` rule as long as the title |
| `field` | `(label: string, value: string): string` | dim label padded to 10, a space, the value |
| `keyValue` | `(key: string, value: string): void` | prints `field('key:', value)` |
| `tableHeader` | `(columns: string[], widths: number[]): void` | dim column names padded to widths (2-space gap), then a dim rule |
| `tableRow` | `(columns: string[], widths: number[]): void` | one padded row; width falls back to 20 |
| `blank` | `(): void` | an empty line |
| `step` | `(number: number, message: string): void` | dim `[n]` and an info message |
| `printServiceUrls` | `(includeOtel?: boolean): void` | `Field` rows for App, API, API reference, Health (and Uptrace), labels padded to 13 so the URLs line up, URLs in the info colour |
| `maskPassword` | `(password?: string): string` | first 2 characters plus up to 8 `*`; `(empty)` if none |
| `boxLines` | `(lines: Array<string \| null>, inner: number, paddingX?: number): string[]` | box lines |
| `frameHeader` | `(title: string): string` | the header line |
| `keyHints` | `(hints: readonly string[], columns?: number): string[]` | dim hint lines |
| `frameLines` | `(title, lines, hints?, columns?): string[]` | the frame as lines |
| `frame` | `(title, lines, hints?): void` | prints the frame |
| `noticeLines` / `notice` | `(message: string, hint?: string)` | the notice as lines / printed |
| `connectionBox` | `(params: { host; port; database; user; password; ssl: boolean; databaseUrl; source }): void` | the connection box |
| `terminalColumns` | `(): number` | `process.stdout.columns`, or 80 |
| `cliVersion` | `(): string` | version from `package.json` |

From `utils/brand.ts`: `GLYPHS`, `THEME`, `BRAND_COLORS`, `DISPLAY_NAME` (`Knecta`), `WORDMARK` (`knecta`), `TAGLINE`, `brandBanner`, `colorBanner`, `helpBanner`, `isTopLevelHelp`, `colorEnabled`, `setColorEnabled`, `isColorEnabled`, `paint`, `style`, `c`, `stripAnsi`, `visibleLength` (printed width, ANSI-aware: always use it to pad).

Use pattern for a command:

```ts
import * as output from '../utils/output.js';
output.header('Current user');
output.keyValue('Email', user.email);
output.keyValue('Status', c.success('active'));
output.success('Services started!');
output.notice('Not authenticated', 'Run `app auth login` to sign in.');
```

### 12.6 Menus and "breadcrumbs"

- **Entry:** `app` with no arguments, or `-i` / `--interactive`, starts the interactive menu (`showMainMenu`). Any other arguments run a normal command.
- **Main menu** (`interactive/main-menu.ts`): a framed header (`mainMenuFrame`: banner, blank line, dim subtitle `Server: {api url}  ·  {email}` when logged in), then a list prompt with the dim message "Choose an area". Rows are `label.padEnd(16)` plus a **dim description**, no icons: Development, Testing, Database, Authentication, API, Storage, Sync folder, Settings, a separator, **Exit** (prints a dim "Goodbye.").
- **Submenus** (`dev-menu.ts` and its siblings): each loops until **Back**. The prompt's message is `output.frameHeader('<Area>')`, for example `Knecta v1.0.0 · Development`. That header line is the CLI's breadcrumb: product, version, then the current area. The last row after a separator is always **Back**.
- **Prompt look** (`interactive/prompt-theme.ts`, `installPromptTheme()` once): no `?` prefix; the active row is `❯ ` in bold info colour, others are indented two spaces; separators are a dim `─` rule (14 wide); disabled rows are dim with their reason in brackets; `pageSize` 12 (shows every menu whole); the answered line shows the short label in the info colour; the cursor is hidden; key hints (`MENU_HINTS`) print under the list. The `list`, `confirm` and `input` prompts all drop the `?` prefix. Answers, keys and flows are inquirer's own.
- **Confirm and input prompts:** plain messages in sentence case ("Save this URL?", "Enter App URL (e.g., https://myapp.com):").
- **Key hints:** `MENU_HINTS` is `↑↓ move`, `enter select`, `ctrl-c exit`. There is no key that quits. The demo script prints the same constant.

### 12.7 Output conventions

- One thing per line. Sentence case. No emoji. A success line starts with `✔`, an error with `✖`.
- Group related output under a `header(title)`; show attributes as `keyValue` rows; show lists as `tableHeader` plus `tableRow`s and end with a dim count ("3 of 3 users").
- Warnings are plain yellow lines ("Warning: …"). Errors that need a next step use `notice(message, hint)`.
- Secrets are masked (`maskPassword`), URLs are in the info colour, anything secondary is dim.
- Long values are truncated with `…` rather than wrapping a box.

### 12.8 Colour rules

Colour is decided **once** at start-up (`isColorEnabled()` in `src/index.ts`) and applies to every helper and to chalk.

| Condition | Colour |
|---|---|
| `NO_COLOR` set to anything non-empty | off |
| `TERM=dumb` | off |
| `--no-color` argument (also declared as a commander option) | off |
| `FORCE_COLOR` set and not `''`, `0`, `false` | **on**, even when piped |
| stdout is a TTY | on |
| otherwise (a pipe or file) | off |

Order of precedence: `NO_COLOR`, `TERM=dumb` and `--no-color` beat `FORCE_COLOR`, which beats the TTY check. 24-bit colour needs `COLORTERM=truecolor` or `24bit`; otherwise the 256-colour fallback is used. With colour off, the banner and frames are plain text with the same layout. A closed pipe (`app … | head`) exits quietly on `EPIPE`.

### 12.9 Wording

Same rules as §10.2: sentence case, short, say what failed and what to do next ("Not authenticated", hint "Run `app auth login` to sign in."). Names match the web app (Semantic models, Data import, Administration areas).

### 12.10 Preview with the demo script

`tools/app/scripts/demo-output.mjs` prints every piece of the look with sample data: the banner, a framed main menu, a header with fields, a table, status lines, a notice and the connection box. It needs no server and no Docker.

```bash
npm -w tools/app run build                    # the script imports from dist/
node tools/app/scripts/demo-output.mjs        # colour on, even when piped
COLUMNS=40 node tools/app/scripts/demo-output.mjs   # try another width
NO_COLOR=1 node tools/app/scripts/demo-output.mjs   # plain text
node tools/app/scripts/demo-output.mjs --no-color
node tools/app/scripts/demo-output.mjs --screen diagnostics   # or doctor, prisma: one group of screens
node tools/app/bin/app.js --help              # banner above the help
```

To change the mark: edit the shapes in `tools/app/scripts/render-brand-mark.mjs`, run `node tools/app/scripts/render-brand-mark.mjs` (add `--print` to preview), and commit the regenerated `brand-mark.ts`.

### 12.11 Do / Don't

- Do route every coloured string through `c.*` or `style`. Do pad with `visibleLength`, never `.length`.
- Do keep the menu rows as label plus a dim description. Do end every submenu with Back.
- Don't hard-code ANSI escapes outside `brand.ts`. Don't use emoji. Don't colour with chalk directly.
- Don't print a banner on a command other than top-level help and the interactive menu.

### 12.12 Acceptance checks

- [ ] `app --help` shows the banner (full at 80 columns, compact at 40, one line at 20) and then the normal help.
- [ ] `app | cat` and `NO_COLOR=1 app --help` print no escape codes.
- [ ] `FORCE_COLOR=1 app --help | cat` prints colour.
- [ ] The main menu frame is bordered at ≥ 56 columns and borderless below.
- [ ] Every submenu header reads `Knecta v{version} · {Area}` and ends with Back.
- [ ] The three hexes of §12.1 appear only in `brand.ts`.

---

## 13. Screenshots: how to regenerate

**What and why.** The screenshots in this document are produced by two scripts, so they never go stale: run them after any visible UI change. They need no API, database or sign-in: the web script answers every `/api` request from built-in fixtures, and the CLI script photographs the CLI's own demo output.

### 13.1 The no-headless rule

Screenshots are taken in a **real, headful Chromium window** (`chromium.launch({ headless: false })`). Never use headless mode or a headless shell, in scripts, tests or CI. On a machine without a desktop (CI, a container), run under a virtual display with `xvfb-run -a`.

### 13.2 Web

Script: `scripts/ux-screens/web.mjs`. It serves the production build with `vite preview` on port 4319, intercepts `**/api/**` with Playwright routes (fixtures: connections, models, ontologies, imports, chats, the home summary, LLM providers, users, allowlist, user and system settings; shapes follow `apps/web/src/types`), sets `localStorage` `theme_mode` and `knecta.railCollapsed` before load, and photographs at device scale 2.

```bash
npm -w apps/web run build
xvfb-run -a node scripts/ux-screens/web.mjs                 # every shot
xvfb-run -a node scripts/ux-screens/web.mjs home agent     # only these names
```

Needs `playwright` resolvable from the repo root and a Chromium it can launch (headful). Viewports: desktop 1440×900, phone 390×844 (mobile, touch), tablet 768×900, `w360` 360×780, `w900` 900×900, `w1024` 1024×900. The shots of the new semantic model's first step and of the New connection page use a 900×1180 tablet instead.

Output: `docs/ux/screenshots/web-<name>-<desktop|phone|tablet|w360|w900|w1024>-<light|dark>.png`.

| Name | Path | Viewports | Modes |
|---|---|---|---|
| `home` | `/` | desktop, phone | light, dark |
| `home-research` | `/` (full height, with the Deep research tag) | desktop, phone | light, dark |
| `ask-options` | `/` (the plus menu, #1394) | desktop, phone | dark |
| `ask-models` | `/` (the model list) | desktop, phone | dark |
| `ask-deep-research` | `/` (Deep research on) | desktop, phone, w360 | dark |
| `ask-one-model` | `/` (the plus menu with one model) | desktop, phone | dark |
| `ask-long-names`, `ask-long-names-list` | `/` (longest names; the list with them) | desktop, w360 | dark |
| `home-first-run` | `/` (first-run summary fixture) | desktop, phone | light, dark |
| `home-first-run-connect` | `/` (nothing connected yet) | desktop, phone | dark |
| `connections` | `/connections` | desktop, phone | light, dark |
| `connection-query-history` | `/connections` (the edit dialog, "Query history") | desktop, phone | dark |
| `access-connections`, `access-connections-used`, `access-semantic-models`, `access-ontologies` | the three lists with owner and access; `-used` with "Can use" only | desktop, phone | light, dark |
| `access-share-connection`, `access-share-semantic-model`, `access-share-ontology` | the Share dialog | desktop, phone | light, dark |
| `access-share-search`, `access-share-everyone` | searching a person or group; the question before everyone | desktop, phone | dark |
| `access-ontology-can-use`, `access-overview-without-connection` | an ontology with "Can use"; Overview of a model without its connection | desktop, phone | dark |
| `access-model-without-connection` | a model without its connection | desktop, phone | light, dark |
| `access-groups`, `access-new-group` | `/admin/settings/groups`; the dialog of a new group | desktop, phone | light, dark |
| `access-delete-group` | `/admin/settings/groups` (the question before deleting) | desktop, phone | dark |
| `access-review`, `access-change-owner` | `/admin/settings/access-review`; the Change owner dialog | desktop, phone | light, dark |
| `access-review-manage`, `access-connections-switch` | `/admin/settings/access-review` (the Manage menu; the question before Contributors may create connections) | desktop, phone | dark |
| `semantic-models` | `/semantic-models` (with live runs) | desktop, phone | light, dark |
| `semantic-model-detail` | `/semantic-models/m-1` | desktop | light, dark |
| `semantic-model-metrics` | `/semantic-models/m-1/metrics` | desktop, phone | light, dark |
| `semantic-model-import` | `/semantic-models/m-1?document=d-p` (a checked YAML file) | desktop, phone | light, dark |
| `semantic-model-import-pick` | `/semantic-models/m-1` (Import, YAML or JSON) | desktop, phone | light, dark |
| `semantic-model-import-checking` | `/semantic-models/m-1?document=d-r` | desktop, phone | light, dark |
| `semantic-model-import-impact` | `/semantic-models/m-1?document=d-i` (concepts that lose their data) | desktop, phone | light, dark |
| `semantic-model-import-problems` | `/semantic-models/m-1?document=d-x` | desktop, phone | light, dark |
| `semantic-model-imported` | `/semantic-models/m-1?document=d-d` | desktop, phone | light, dark |
| `semantic-model-validate` | `/semantic-models/m-1` | desktop, phone | light, dark |
| `semantic-model-relationships` | `/semantic-models/m-1/relationships` | desktop, phone | light, dark |
| `semantic-model-relationships-list` | `/semantic-models/m-1/relationships` | phone | light, dark |
| `semantic-model-metrics-list` | `/semantic-models/m-1/metrics` | phone | light, dark |
| `semantic-model-history` | `/semantic-models/m-1/history` | desktop, phone | light, dark |
| `semantic-model-history-filters` | `/semantic-models/m-1/history?who=u-maria` | phone | light, dark |
| `semantic-model-history-empty` | `/semantic-models/m-1/history?change=check` | desktop, phone | dark |
| `semantic-model-version` | `/semantic-models/m-1/history/48` | desktop, phone | light, dark |
| `semantic-model-version-elements` | `/semantic-models/m-1/history/48` | phone | dark |
| `semantic-model-version-pin` | `/semantic-models/m-1/history/44` | desktop, phone | dark |
| `semantic-model-compare` | `/semantic-models/m-1/history/compare?from=44&to=48` | desktop, phone | light, dark |
| `semantic-model-element-history` | `/semantic-models/m-1/history/elements/l-net` | desktop, phone | light, dark |
| `semantic-model-element-history-compare` | `/semantic-models/m-1/history/elements/l-net?version=44` | phone | light, dark |
| `semantic-model-restore-element`, `semantic-model-restored` | `/semantic-models/m-1/history/elements/l-net` | desktop, phone | light, dark |
| `semantic-model-restore-refused`, `semantic-model-restored-validated` | `/semantic-models/m-1/history/elements/l-net` | desktop, phone | dark |
| `semantic-model-restore-whole` | `/semantic-models/m-1/history` | desktop, phone | light, dark |
| `semantic-model-run-report` | `/semantic-models/m-1/run-report` | desktop, phone | light, dark |
| `semantic-model-run-report-regeneration` | `/semantic-models/m-1/run-report?run=r-2` | desktop, phone | light, dark |
| `semantic-model-run-running` | `/semantic-models/runs/r-live` | desktop, phone | light, dark |
| `semantic-model-run-connection-lost` | `/semantic-models/runs/r-live` (three polls failed) | desktop, phone | light, dark |
| `semantic-model-run-stopped` | `/semantic-models/runs/r-stopped` | desktop, phone | light, dark |
| `semantic-model-run-key-refused` | `/semantic-models/runs/r-key` (the AI provider refused the key) | desktop, phone | light, dark |
| `semantic-model-regeneration-running` | `/semantic-models/m-1` (a live regeneration, its dialog open) | desktop, phone | light, dark |
| `semantic-model-regeneration-status` | `/semantic-models/m-1` (its status card on the page) | desktop, phone | light, dark |
| `semantic-model-regeneration-connection-lost` | `/semantic-models/m-1` (three polls failed) | desktop, phone | light, dark |
| `semantic-model-regeneration-stopped` | `/semantic-models/m-1` (it failed while its dialog is open) | desktop, phone | light, dark |
| `semantic-model-regeneration-done` | `/semantic-models/m-1` (it ended while its dialog is open) | desktop, phone | light, dark |
| `semantic-model-runs` | `/semantic-models` | desktop, phone | light, dark |
| `semantic-model-wizard-name` | `/semantic-models/new` (step Name) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-name-taken` | `/semantic-models/new` (a name that is taken) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-connections` | `/semantic-models/new` (step Connections) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-query-history` | `/semantic-models/new` (step Connections, the query history of each card) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-query-history-ask` | `/semantic-models/new` (what to ask for, SQL files added, a source that did not answer) | desktop, phone | dark |
| `semantic-model-wizard-query-history-off` | `/semantic-models/new` (a login that looks back 7 days; switched off on the connection) | desktop, phone | dark |
| `semantic-model-wizard-tables-queried` | `/semantic-models/new?draft=d-tables` (the tables people query, most queried first) | desktop, tablet, phone | dark |
| `semantic-model-wizard-generate-no-provider` | `/semantic-models/new?draft=d-generate` (step Generate without an AI provider) | desktop, phone | light, dark |
| `semantic-model-wizard-generate` | `/semantic-models/new` (step Generate) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-generate-reading` | `/semantic-models/new` (a file still being read) | desktop, phone | light, dark |
| `semantic-model-wizard-resume` | `/semantic-models/new` (the offer of an unfinished draft) | desktop, phone | light, dark |
| `semantic-model-wizard-tables-search` | `/semantic-models/new` (search results) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-browse` | `/semantic-models/new` (databases, schemas and a schema to take whole) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-tray` | `/semantic-models/new` (a selection built in three ways) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-partial` | `/semantic-models/new` (a search answered in part) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-over-limit` | `/semantic-models/new` (a search with more than 2,000 matches) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-documents` | `/semantic-models/new` (the tables named in the documents) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-lake` | `/semantic-models/new` (a file storage connection) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-added` | `/semantic-models/new` (the notice after all of a search is added) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-selection` | `/semantic-models/new` (the selected tables) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-scope` | `/semantic-models/new` (a scope list open) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-tables-columns` | `/semantic-models/new` (the columns of a table) | desktop, tablet, phone | light, dark |
| `connection-new` | `/connections/new` | desktop, tablet, phone | light, dark |
| `connection-new-from-wizard` | `/connections/new` (reached from the wizard) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-context-empty` | `/semantic-models/new` (step Context, nothing written) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-context` | `/semantic-models/new` (step Context) | desktop, tablet, phone | light, dark |
| `semantic-model-wizard-context-selected` | `/semantic-models/new` (step Context, a context read in parts) | desktop, phone | light, dark |
| `semantic-model-wizard-context-over` | `/semantic-models/new` (step Context, a typed text too large for the model) | desktop, phone | light, dark |
| `semantic-model-run-connections` | `/semantic-models/new` (a run over two connections) | desktop, phone | light, dark |
| `semantic-model-runs-connections` | `/semantic-models` (the Runs tab) | desktop, phone | light, dark |
| `semantic-model-run-report-connections` | `/semantic-models/m-1/run-report` (with what the agent read and could not use) | desktop, phone | light, dark |
| `semantic-model-run-report-query-history` | `/semantic-models/m-1/run-report` (query history read and not supported) | desktop, phone | dark |
| `semantic-model-run-report-blocks` | `/semantic-models/m-1/run-report` (every block of what the agent read and built) | desktop, phone | light, dark |
| `semantic-model-yaml` | `/semantic-models/m-1/yaml` | desktop, phone | light, dark |
| `semantic-model-overview-connections` | `/semantic-models/m-1` | desktop, phone | light, dark |
| `semantic-model-ai-instructions-edit` | `/semantic-models/m-1` ("Instructions for AI" in edit mode) | desktop, phone | light, dark |
| `semantic-model-ai-instructions-saved` | `/semantic-models/m-1` (after a save, with the out-of-date ontology) | desktop, phone | light, dark |
| `semantic-model-relationships-across` | `/semantic-models/m-1/relationships` (the filter and a relationship's panel) | desktop, phone | light, dark |
| `semantic-model-relationships-across-list` | `/semantic-models/m-1/relationships` | phone | light, dark |
| `semantic-model-datasets-connection-filter` | `/semantic-models/m-1/datasets` | desktop, phone | light, dark |
| `semantic-model-datasets` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date` | desktop, phone | light, dark |
| `semantic-model-remap-row` | `/semantic-models/m-1/datasets?dataset=orders` (full height, with "Change source column" on each field) | desktop, phone | light, dark |
| `semantic-model-remap` | `/semantic-models/m-1/datasets?dataset=orders` (the remap dialog with its preview) | desktop, phone | light, dark |
| `semantic-model-remap-applied` | `/semantic-models/m-1/datasets?dataset=orders` (the dialog after the change, with what is left to do) | desktop, phone | light, dark |
| `semantic-model-remap-stale` | `/semantic-models/m-1/datasets?dataset=orders` (the model changed meanwhile: Reload) | desktop, phone | light, dark |
| `semantic-model-add-dataset-choice` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (Add table: from a table, from a query or by hand) | desktop, phone | dark |
| `semantic-model-add-dataset-tables` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (the tables that are not in the model) | desktop, phone | dark |
| `semantic-model-add-dataset-form` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (the dataset editor, full height) | desktop, phone | dark |
| `semantic-model-add-dataset-yaml` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (its YAML with a problem on its line) | desktop, phone | dark |
| `semantic-model-add-dataset-relationships` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (its relationships after a check) | desktop, phone | dark |
| `semantic-model-edit-dataset` | `/semantic-models/m-1/datasets?dataset=orders` (a stored dataset in the editor, full height) | desktop, phone | dark |
| `semantic-model-edit-dataset-field` | `/semantic-models/m-1/datasets?dataset=orders` (one of its fields with a new name) | desktop, phone | dark |
| `semantic-model-edit-dataset-rename` | `/semantic-models/m-1/datasets?dataset=orders` (what the rename changes in the model) | desktop, phone | dark |
| `semantic-model-regenerate` | `/semantic-models/m-1/datasets?dataset=orders` | desktop, phone | light, dark |
| `semantic-model-drift` | `/semantic-models/m-1` | desktop, phone | light, dark |
| `semantic-model-drift-connections` | `/semantic-models/m-1` (schema changes of a model over several connections, full height) | desktop, phone | light, dark |
| `semantic-model-dataset-connection` | `/semantic-models/m-1/datasets?dataset=orders` (the connection in the dataset list and detail, full height) | desktop, phone | light, dark |
| `semantic-model-add-dataset-connection` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (which connection the table is on) | desktop, phone | light, dark |
| `semantic-model-query-dataset-choice` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (Add table with From a query chosen) | desktop, phone | light, dark |
| `semantic-model-query-dataset-source` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (choosing the connection the query reads) | desktop, phone | dark |
| `semantic-model-query-dataset-new-connection` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (a connection the model does not have yet) | desktop, phone | dark |
| `semantic-model-query-dataset-connection-changed` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (the connection changed after a test) | desktop, phone | dark |
| `semantic-model-query-dataset-empty` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (the empty query step) | desktop, phone | light, dark |
| `semantic-model-query-dataset-ask-ai` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (the Ask AI panel) | desktop, phone | light, dark |
| `semantic-model-query-dataset-tested` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (a passed test with its rows) | desktop, phone | light, dark |
| `semantic-model-query-dataset-tested-checks` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (its Checks tab) | desktop, phone | light, dark |
| `semantic-model-query-dataset-tested-columns` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (its Columns tab) | desktop, phone | light, dark |
| `semantic-model-query-dataset-tested-no-session` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (an engine with no read-only session) | desktop, phone | light, dark |
| `semantic-model-query-dataset-blocked` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (a query refused by the read-only rules) | desktop, phone | light, dark |
| `semantic-model-query-dataset-failed` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (a test that did not pass) | desktop, phone | light, dark |
| `semantic-model-query-dataset-dataset` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (the dataset step) | desktop, phone | light, dark |
| `semantic-model-query-dataset-connections` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (a query over two connections) | desktop, phone | light, dark |
| `semantic-model-query-dataset-connections-result` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (the rows read on each connection) | desktop, phone | light, dark |
| `semantic-model-query-dataset-connections-too-large` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (a table over the row limit) | desktop, phone | light, dark |
| `semantic-model-query-dataset-connections-type-not-supported` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (a table refused for a column type that cannot be carried exactly) | desktop, phone | light, dark |
| `semantic-model-query-dataset-connections-dataset` | `/semantic-models/m-1/datasets?dataset=orders&addDataset=1` (the dataset step over two connections) | desktop, phone | light, dark |
| `semantic-model-query-dataset-card` | `/semantic-models/m-1/datasets?dataset=customers_360` (a stored query dataset) | desktop, phone | light, dark |
| `semantic-model-query-dataset-card-connections` | `/semantic-models/m-1/datasets?dataset=customer_support` (one over two connections) | desktop, phone | light, dark |
| `semantic-model-query-dataset-stored` | `/semantic-models/m-1/datasets?dataset=customers_360&edit=1` (the editor with the query as the source) | desktop, phone | light, dark |
| `semantic-model-query-dataset-drift` | `/semantic-models/m-1` (schema changes with query datasets) | desktop, phone | light, dark |
| `semantic-model-import-connections` | `/semantic-models/m-1?document=d-m` (import: a connection chosen for each source of the file) | desktop, phone | light, dark |
| `semantic-model-import-connections-checked` | `/semantic-models/m-1?document=d-n` (import: the checked file, per connection) | desktop, phone | light, dark |
| `semantic-model-proposal` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.status` | desktop, phone | light, dark |
| `semantic-model-datasets-field` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date` | phone | light, dark |
| `ontologies` | `/ontologies` | desktop, phone | light, dark |
| `ontologies-building` | `/ontologies` (builds that run, lost a part or failed) | desktop, phone | light, dark |
| `ontology-build-running` | `/ontologies/o-b1` (a first build) | desktop, phone | light, dark |
| `ontology-build-connection-lost` | `/ontologies/o-b1` (three polls failed) | desktop, phone | light, dark |
| `ontology-build-rebuilding` | `/ontologies/o-b2` (a rebuild) | desktop, phone | light, dark |
| `ontology-build-partial` | `/ontologies/o-b3` (a partial build) | desktop, phone | light, dark |
| `ontology-build-retrying` | `/ontologies/o-b3` (a retry from step 4) | desktop, phone | light, dark |
| `ontology-build-report` | `/ontologies/o-b2` (what a rebuild reported) | desktop, phone | light, dark |
| `ontology-build-failed-old` | `/ontologies/o-b5` (failed before builds were recorded) | desktop, phone | light, dark |
| `ontology-build-no-search` | `/ontologies/o-b2` (ready, search by meaning skipped) | desktop, phone | light, dark |
| `ontology-build-failed` | `/ontologies/o-b5` (a failed build) | desktop, phone | light, dark |
| `ontology-detail` | `/ontologies/o-1 (Business view; a phone opens on Browse)` | desktop, phone | light, dark |
| `ontology-business` | `/ontologies/o-1?entry=explore (the graph on a phone)` | phone | light, dark |
| `ontologies-business-only` | `/ontologies` (with a business-only ontology) | desktop, phone | dark |
| `ontology-new` | `/ontologies` (opens "New ontology") | desktop, phone | dark |
| `ontology-new-business` | `/ontologies` ("From the business" chosen) | desktop, phone | dark |
| `ontology-business-only` | `/ontologies/o-supply` (no data connected) | desktop, phone | dark |
| `ontology-business-only-graph` | `/ontologies/o-supply?entry=explore` (full screen on a desktop) | desktop, phone | dark |
| `ontology-readable-links` | `/ontologies/o-supply?entry=explore` (five concepts with many links between them; full screen on a desktop) | desktop, phone | dark |
| `ontology-business-only-empty` | `/ontologies/o-new` (no concepts yet) | desktop, phone | dark |
| `ontology-business-only-mapping` | `/ontologies/o-supply?view=mapping` (waits for data) | desktop, phone | dark |
| `ontology-business-only-verified` | `/ontologies/o-supply?section=verified` (waits for data) | desktop, phone | dark |
| `ontology-data-gaps` | `/ontologies/o-supply?section=gaps` | desktop, phone | dark |
| `ontology-data-gaps-older-answers` | `/ontologies/o-supply?section=gaps` (some answers are from before gaps were recorded) | desktop, phone | dark |
| `ontology-data-gaps-not-recorded` | `/ontologies/o-supply?section=gaps` (usage is not recorded) | desktop, phone | dark |
| `ontology-data-gaps-with-data` | `/ontologies/o-1?section=gaps` (an ontology with data) | desktop, phone | dark |
| `ontology-business-only-concept` | `/ontologies/o-supply?entry=explore&concept=Contract&tab=data` (the Data tab of a concept) | desktop, phone | dark |
| `ontology-connect-data` | `/ontologies/o-supply` ("Connect data" opened) | desktop, phone | dark |
| `ontology-connect-building` | `/ontologies/o-supply` (the graph is built after connecting) | desktop, phone | dark |
| `ontology-connect-failed` | `/ontologies/o-supply` (that build failed) | desktop, phone | dark |
| `ontology-connect-concepts` | `/ontologies/o-supply/connect` (three concepts confirmed; a phone shows the list) | desktop, phone | dark |
| `ontology-connect-concept` | `/ontologies/o-supply/connect?concept=Supplier` | phone | dark |
| `ontology-connect-query-table` | `/ontologies/o-supply/connect?concept=Supplier` (the chooser with a table from a query highlighted; a phone shows its preview) | desktop, phone | light, dark |
| `ontology-connect-query-table-chosen` | `/ontologies/o-supply/connect?concept=Supplier` (a table from a query is chosen for the concept) | desktop, phone | light, dark |
| `ontology-connect-no-table` | `/ontologies/o-supply/connect?concept=RiskAssessment` (no table fits) | desktop, phone | light, dark |
| `ontology-connect-model-changed` | the same, after the semantic model got two new tables | desktop, phone | light, dark |
| `ontology-connect-rebuilding` | `/ontologies/o-supply/connect` (the graph is being rebuilt) | desktop, phone | dark |
| `ontology-connect-rebuild-failed` | `/ontologies/o-supply/connect` (the rebuild failed) | desktop, phone | dark |
| `semantic-model-add-for-concept` | `/semantic-models/m-1?addDataset=1&forOntology=o-supply&forConcept=RiskAssessment` | desktop, phone | dark |
| `semantic-model-back-to-concept` | the same, after the table was saved | desktop, phone | dark |
| `ontology-connect-field` | `/ontologies/o-supply/connect?concept=Supplier` (choosing a field) | desktop, phone | dark |
| `ontology-connect-changed` | `/ontologies/o-supply/connect` (someone else changed the ontology) | desktop, phone | dark |
| `ontology-connected` | `/ontologies/o-supply/connect` (the ontology page after connecting four concepts) | desktop, phone | dark |
| `ontology-mapping` | `/ontologies/o-1?view=mapping` | desktop, phone | light, dark |
| `ontology-domains` | `/ontologies/o-2 (a phone: ?entry=domains)` | desktop, phone | light, dark |
| `ontology-overview` | `/ontologies/o-2?entry=overview` | desktop, phone | light, dark |
| `ontology-overview-names` | `/ontologies/o-1?entry=overview` | desktop, phone | light, dark |
| `ontology-overview-attributes` | `/ontologies/o-1?entry=overview&show=attributes` | desktop, phone | light, dark |
| `ontology-overview-flow` | `/ontologies/o-1?entry=overview&arrange=flow` | desktop, phone | light, dark |
| `ontology-overview-grid` | `/ontologies/o-1?entry=overview&arrange=grid&show=dots` | desktop | light, dark |
| `ontology-overview-scale-names` | `/ontologies/o-2?entry=overview&show=names` | desktop | light, dark |
| `ontology-overview-scale-attributes` | `/ontologies/o-2?entry=overview&show=attributes` | desktop | light, dark |
| `ontology-overview-scale-flow` | `/ontologies/o-2?entry=overview&arrange=flow` | desktop | light, dark |
| `ontology-overview-scale-cards` | `/ontologies/o-2?entry=overview&show=attributes` (after "Zoom in") | desktop | light, dark |
| `ontology-explore-search` | `/ontologies/o-2?entry=explore with a search` | desktop, phone | light, dark |
| `ontology-browse` | `/ontologies/o-2?entry=browse` | desktop, phone | light, dark |
| `ontology-glossary` | `/ontologies/o-2?section=glossary` | desktop, phone | light, dark |
| `ontology-highlight` | `/ontologies/o-1?concept=Customer (neighbours lit)` | desktop | light, dark |
| `ontology-physical` | `/ontologies/o-1?view=physical` | desktop, phone | light, dark |
| `ontology-over-limit` | `/ontologies/o-2?entry=overview` (a layer above the safety limit) | desktop, phone | light, dark |
| `ontology-over-limit-glossary` | `/ontologies/o-2?section=glossary` (the same) | desktop, phone | light, dark |
| `ontology-physical-large` | `/ontologies/o-9?view=physical` (2,000 datasets) | desktop, phone | light, dark |
| `ontology-physical-large-search` | the same, with a search typed | desktop, phone | light, dark |
| `ontology-physical-large-dataset` | the same, with a dataset found and opened | desktop, phone | light, dark |
| `ontology-concept` | `/ontologies/o-1?concept=Customer (drawer, Overview)` | desktop, phone | light, dark |
| `ontology-concept-data` | ...?concept=Customer&tab=data | desktop, phone | light, dark |
| `ontology-concept-unconnected` | ...?concept=WeatherReading (the unconnected case) | desktop, phone | light, dark |
| `ontology-physical-fields` | `/ontologies/o-1?view=physical (turns on Show Fields)` | desktop | light, dark |
| `ontology-concept-yaml` | ...?concept=Customer&tab=yaml | desktop, phone | light, dark |
| `ontology-concept-download` | the YAML tab with the Download menu open | desktop | light, dark |
| `ontology-concept-yaml-edit` | the YAML editor with a problem on its line | desktop, phone | light, dark |
| `chats` | `/agent` (the Chats page, full height) | desktop, phone | light, dark |
| `agent` | `/agent/ch-1` | desktop, 360 px (`w360`), phone | light, dark |
| `chat-budget-warning`, `chat-budget-reached` | `/agent/ch-2` (near the daily AI budget, and at it) | desktop, phone | light, dark |
| `home-budget-reached` | `/` (at the daily AI budget) | desktop, phone | light, dark |
| `agent-more-menu` | `/agent/ch-1` (opens "More actions") | desktop, phone | dark |
| `agent-chat-diagnostics-menu` | `/agent/ch-1` (More actions, then "Download chat diagnostics") | desktop, phone | dark |
| `agent-diagnostics-menu` | `/agent/ch-6` (Insights, "Download diagnostics" with Full chosen) | desktop, phone | dark |
| `agent-verified` | `/agent/ch-3` (a verified answer) | desktop, phone | light, dark |
| `agent-evidence` | `/agent/ch-4` (opens "How this was answered") | desktop, phone | light, dark |
| `agent-options` | `/agent/ch-6` (the plus menu with web search, #1394) | desktop, phone | dark |
| `agent-model-list` | `/agent/ch-6` (the list from the model's name) | desktop, phone | dark |
| `agent-long-names` | `/agent/ch-6` (longest names) | desktop, w360 | dark |
| `agent-model-removed` | `/agent/ch-6` (the model was taken away) | desktop, phone | dark |
| `agent-answer-numbers` | `/agent/ch-years` (a result by year, number formats) | desktop, phone | dark |
| `agent-chart-line`, `-bar`, `-bar-horizontal`, `-bar-percent`, `-pie`, `-scatter`, `-table` | `/agent/ch-charts` (charts and their Table view, number formats) | desktop, phone | dark |
| `agent-answer-card` | `/agent/ch-5` (the answer card) | desktop, phone | light, dark |
| `agent-answer-card-table` | `/agent/ch-5` (the result table of the card) | desktop, phone | light, dark |
| `ontology-verified-queries` | `/ontologies/o-1 (Verified queries tab)` | desktop, phone | light, dark |
| `verified-query-dialog` | `/agent/ch-3` (opens "Save as verified query") | desktop | light, dark |
| `agent-insights` | `/agent/ch-6` (opens Insights) | desktop, phone | light, dark |
| `agent-insights-research` | `/agent/ch-7` (Insights of a research answer) | desktop, phone | light, dark |
| `agent-research-toggle` | `/agent/ch-6` (chooses Deep research in the composer) | desktop, phone | light, dark |
| `agent-research-running` | `/agent/ch-8` (a research run under way) | desktop, phone | light, dark |
| `agent-research-report` | `/agent/ch-9` (the report) | desktop, phone | light, dark |
| `agent-research-findings` | `/agent/ch-9` (the findings) | desktop, phone | light, dark |
| `agent-research-steps` | `/agent/ch-8` (a sub-question that searched again, log open) | desktop | light, dark |
| `agent-research-exploration` | `/agent/ch-860` (the exploration of a finding, open) | desktop, phone, w360 | light, dark |
| `agent-research-queries` | `/agent/ch-9` (the queries of a finding) | desktop | light, dark |
| `agent-feedback` | `/agent/ch-2` (answer feedback) | desktop, phone | light, dark |
| `agent-feedback-form` | `/agent/ch-2` (the feedback form) | desktop, phone | light, dark |
| `agent-feedback-off` | `/agent/ch-2` (feedback switched off, a rating already given) | desktop, phone | dark |
| `ontology-review` | `/ontologies/o-2?section=review` | desktop, phone | light, dark |
| `ontology-review-recorded` | `/ontologies/o-2?section=review` (a queue item with a recorded review) | desktop, phone | dark |
| `ontology-review-form` | `/ontologies/o-2?section=review` (the recorded review open in the form) | desktop, phone | dark |
| `ontology-review-form-end` | `/ontologies/o-2?section=review` (the end of the form) | desktop, phone | dark |
| `ontology-review-causes` | `/ontologies/o-2?section=review` (the list of causes) | desktop, phone | dark |
| `ontology-doctor` | `/ontologies/o-1?section=doctor` (findings, full height) | desktop, phone | light, dark |
| `ontology-doctor-finding` | `/ontologies/o-1?section=doctor&finding=f-1` (one finding: a likely rename, its impact and treatment) | desktop, phone | light, dark |
| `ontology-doctor-remap` | `/ontologies/o-1?section=doctor&finding=f-1` (the remap dialog opened from step 1) | desktop, phone | dark |
| `ontology-doctor-finding-table` | `/ontologies/o-1?section=doctor&finding=f-3` (a removed table, with a long list of fields) | desktop, phone | dark |
| `ontology-doctor-finding-unreadable` | `/ontologies/o-1?section=doctor&finding=f-6` (a table that could not be read) | desktop, phone | dark |
| `ontology-doctor-finding-missing` | `/ontologies/o-1?section=doctor&finding=f-99` (a finding that is not in the check-up) | desktop, phone | dark |
| `ontology-doctor-export-menu` | `/ontologies/o-1?section=doctor` (the **Export report** menu) | desktop, phone | dark |
| `ontology-doctor-query-datasets` | `/ontologies/o-1?section=doctor` (findings about datasets from a query) | desktop, phone | light, dark |
| `ontology-doctor-query-dataset-table-removed` | `/ontologies/o-1?section=doctor&finding=q-1` (a removed table) | desktop, phone | light, dark |
| `ontology-doctor-query-dataset-dry-run-failed` | `/ontologies/o-1?section=doctor&finding=q-2` (a query that no longer runs) | desktop, phone | light, dark |
| `ontology-doctor-query-dataset-key-not-unique` | `/ontologies/o-1?section=doctor&finding=q-3` (a repeated key) | desktop, phone | light, dark |
| `ontology-doctor-query-dataset-input-type` | `/ontologies/o-1?section=doctor&finding=q-4` (a column type that cannot be carried, with "What to do") | desktop, phone | light, dark |
| `ontology-doctor-export` | `/ontologies/o-1?section=doctor&view=export` (the Export section, sample open) | desktop, phone | light, dark |
| `ontology-doctor-healthy` | `/ontologies/o-1?section=doctor` (a healthy verdict) | desktop, phone | light, dark |
| `ontology-doctor-partial` | `/ontologies/o-1?section=doctor` (nothing found, one layer partly examined, full results older than the model) | desktop, phone | dark |
| `ontology-doctor-first-run` | `/ontologies/o-1?section=doctor` (no check-up yet) | desktop, phone | dark |
| `ontology-doctor-running` | `/ontologies/o-1?section=doctor` (a check-up under way) | desktop, phone | light, dark |
| `ontology-doctor-running-full` | `/ontologies/o-1?section=doctor` (a full examination under way) | desktop, phone | light, dark |
| `ontology-doctor-stop-confirm` | `/ontologies/o-1?section=doctor` (the question before a check-up is stopped) | desktop, phone | dark |
| `ontology-doctor-connection-lost` | `/ontologies/o-1?section=doctor` (three polls failed) | desktop, phone | light, dark |
| `ontology-doctor-running-header` | `/ontologies/o-1?section=verified` (the header of another tab while a check-up runs) | desktop, phone | light, dark |
| `ontology-doctor-run-failed` | `/ontologies/o-1?section=doctor&run=dr-failed` (the step a check-up failed at) | desktop, phone | light, dark |
| `ontology-doctor-run-cancelled` | `/ontologies/o-1?section=doctor&run=dr-h7` (a check-up that was cancelled) | desktop, phone | light, dark |
| `ontology-doctor-full-confirm` | `/ontologies/o-1?section=doctor` (the question before a full examination) | desktop, phone | dark |
| `ontology-history` | `/ontologies/o-1?section=history` | desktop, phone | dark |
| `ontology-history-deleted` | `/ontologies/o-1?section=history&version=112` | desktop, phone | dark |
| `ontology-history-changed` | `/ontologies/o-1?section=history&version=109` | desktop, phone | dark |
| `ontology-history-restore`, `ontology-history-restored` | `/ontologies/o-1?section=history&version=112` | desktop, phone | dark |
| `ontology-history-version` | `/ontologies/o-1/history/109` | desktop, phone | dark |
| `ontology-history-concept` | `/ontologies/o-1/history/elements/l-tier` | desktop, phone | dark |
| `ontology-doctor-failed` | `/ontologies/o-1?section=doctor` (the last check-up failed) | desktop, phone | light, dark |
| `ontology-doctor-disabled` | `/ontologies/o-1?section=doctor` (the Doctor switched off) | desktop | dark |
| `ontology-doctor-history` | `/ontologies/o-1?section=doctor&view=history` (the check-ups kept) | desktop, phone | light, dark |
| `ontology-doctor-past-run` | `/ontologies/o-1?section=doctor&run=dr-past` (a past check-up) | desktop, phone | light, dark |
| `ontology-doctor-acknowledged` | `/ontologies/o-1?section=doctor` (the Acknowledged group, open) | desktop, phone | light, dark |
| `ontology-doctor-acknowledge` | `/ontologies/o-1?section=doctor&finding=f-1` (the dialog to acknowledge a finding) | desktop, phone | light, dark |
| `ontology-doctor-finding-acknowledged` | `/ontologies/o-1?section=doctor&finding=f-2` (a finding that is acknowledged) | desktop, phone | dark |
| `ontology-doctor-schedule` | `/ontologies/o-1?section=doctor&view=schedule` (Mexico City time) | desktop, phone | light, dark |
| `ontology-doctor-schedule-readonly` | `/ontologies/o-1?section=doctor&view=schedule` (a reader, the Doctor switched off) | desktop, phone | dark |
| `agent-streaming` | `/agent/ch-1` (while an answer is written) | 360 px (`w360`), phone, tablet, 900 px, 1024 px, desktop | light, dark |
| `agent-answered` | `/agent/ch-1` (answered, progress folded) | 360 px (`w360`), phone, tablet, desktop | light, dark |
| `agent-insights-sheet` | `/agent/ch-6` (Insights as a sheet) | 360 px (`w360`) | light, dark |
| `agent-query-dataset` | `/agent/ch-677` (an answer over a query dataset) | desktop, phone | light, dark |
| `agent-query-dataset-queries` | `/agent/ch-677` (its SQL) | desktop, phone | light, dark |
| `agent-query-dataset-refusal` | `/agent/ch-677-no` (cannot answer: a query dataset cannot be read) | desktop, phone | light, dark |
| `agent-missing-data` | `/agent/ch-gaps` (a refusal with its missing items) | desktop, phone | dark |
| `agent-partial-answer` | `/agent/ch-partial` (an answer that leaves an item out) | desktop, phone | dark |
| `shared-missing-data` | `/share/ch-gaps` (the refusal in a shared chat, no links) | desktop, phone | dark |
| `data-imports` | `/data-imports` | desktop, phone | light, dark |
| `data-import-running` | `/data-imports/i-2` (a run is live) | desktop, phone | light, dark |
| `data-import-running-again` | `/data-imports/i-2` (it runs again) | desktop, phone | light, dark |
| `data-import-connection-lost` | `/data-imports/i-2` (three polls failed) | desktop, phone | light, dark |
| `data-import-done` | `/data-imports/i-2` (it ended while its page is open) | desktop, phone | light, dark |
| `data-import-partial` | `/data-imports/i-2` (a sheet failed) | desktop, phone | light, dark |
| `data-import-failed` | `/data-imports/i-2` (it failed) | desktop, phone | light, dark |
| `data-import-cancelled` | `/data-imports/i-2` (it was cancelled) | desktop, phone | light, dark |
| `settings-hub` | `/settings` | desktop, phone | light, dark |
| `settings-ai-model` | `/settings/ai-model` | desktop, phone | light, dark |
| `settings-appearance` | `/settings/appearance` | desktop, phone | light, dark |
| `admin-hub` | `/admin/settings` | desktop, phone | light, dark |
| `admin-users` | `/admin/settings/users` | desktop, phone | light, dark |
| `settings-security` | `/settings/security` | desktop, phone | light, dark |
| `settings-change-password` | `/settings/security` | desktop, phone | light, dark |
| `admin-add-user-sso` | `/admin/settings/users` | desktop, phone | light, dark |
| `admin-add-user-password` | `/admin/settings/users` | desktop, phone | light, dark |
| `admin-set-password` | `/admin/settings/users` | desktop, phone | light, dark |
| `admin-users-token-cap` | `/admin/settings/users` ("Set daily token cap" of one person) | desktop, phone | dark |
| `admin-authentication` | `/admin/settings/authentication` | desktop, phone | light, dark |
| `admin-llm-providers` | `/admin/settings/llm-providers` | desktop, phone | light, dark |
| `admin-llm-provider-checks` | `/admin/settings/llm-providers` (the checks of a last test open) | desktop, phone | light, dark |
| `admin-llm-provider-add`, `admin-llm-provider-advanced` | `/admin/settings/llm-providers` (adding a server of one's own) | desktop, phone | light, dark |
| `admin-llm-model-add`, `admin-llm-model-steps`, `admin-llm-model-steps-fine` | `/admin/settings/llm-providers` (the model dialog) | desktop, phone | light, dark |
| `admin-llm-model-access` | `/admin/settings/llm-providers` (who can use a model: the Share dialog) | desktop, phone | dark |
| `admin-llm-model-advanced`, `admin-llm-model-proposal` | `/admin/settings/llm-providers` (context window and prices; another way of structured output proposed) | desktop, phone | dark |
| `admin-llm-model-default`, `admin-llm-model-refused` | `/admin/settings/llm-providers` (the default question; a refused switch) | desktop, phone | light, dark |
| `admin-llm-openai-api` | `/admin/settings/llm-providers` (the OpenAI API switches) | desktop, phone | light, dark |
| `admin-agents-models` | `/admin/settings/agents` (where the Data Agent's models are chosen) | desktop, phone | light, dark |
| `admin-deep-research` | `/admin/settings/deep-research` | desktop, phone | light, dark |
| `admin-agents-research-phases` | `/admin/settings/agents` | desktop, phone | light, dark |
| `oauth-consent` | `/oauth/consent?request=req-demo` | desktop, phone | light, dark |
| `settings-connected-apps` | `/settings/connected-apps` | desktop, phone | light, dark |
| `settings-ai-usage` | `/settings/ai-usage` (full page, near the daily cap) | desktop, phone | light, dark |
| `admin-ai-clients` | `/admin/settings/ai-clients` (full page) | desktop, phone | light, dark |
| `admin-about` | `/admin/settings/about` | desktop, phone | light, dark |
| `admin-semantic-models` | `/admin/settings/semantic-models` | desktop, phone | light, dark |
| `admin-ontology-doctor` | `/admin/settings/ontology-doctor` (Mexico City time) | desktop, phone | light, dark |
| `admin-answers` | `/admin/settings/answers?ontology=o-1` (tall) | desktop, phone | dark |
| `admin-answers-to-verify` | `/admin/settings/answers?ontology=o-1&outcome=answer&rating=up&verified=no&savable=yes` (tall) | desktop, phone | dark |
| `admin-answers-empty` | `/admin/settings/answers` (no ontology chosen) | desktop, phone | dark |
| `admin-answers-download` | `/admin/settings/answers?ontology=o-1` (Download menu open) | desktop, phone | dark |
| `admin-answers-insights` | `/admin/settings/answers?ontology=o-1&tab=insights` (tall) | desktop, phone | dark |
| `admin-answers-questions` | `/admin/settings/answers?ontology=o-1&tab=questions` (tall) | desktop, phone | dark |
| `admin-answers-questions-unused` | `/admin/settings/answers?ontology=o-1&tab=questions&kind=field&used=no` (tall) | desktop, phone | dark |
| `admin-answers-suggestions` | `/admin/settings/answers?ontology=o-1&tab=questions` (the first block, dismissed list open) | desktop, phone | dark |
| `admin-answer` | `/admin/settings/answers/o-1/am-1` (tall) | desktop, phone | dark |
| `admin-answer-saved` | `/admin/settings/answers/o-1/am-1-saved` (tall) | desktop, phone | dark |
| `admin-answers-settings` | `/admin/settings/answers?tab=settings&ontology=o-1` (a usage rebuild runs; tall) | desktop, phone | dark |
| `admin-answers-shorten` | `/admin/settings/answers?tab=settings` (30 days, then the confirmation) | desktop, phone | dark |
| `admin-answers-off` | `/admin/settings/answers?ontology=o-1` (Answers switched off) | desktop, phone | dark |
| `admin-ai-usage` | `/admin/settings/ai-usage` (full page) | desktop, phone | light, dark |
| `admin-ai-usage-export` | `/admin/settings/ai-usage` (Export menu open) | desktop, phone | dark |
| `admin-ai-usage-person` | `/admin/settings/ai-usage/users/u-6` (full page, cap reached) | desktop, phone | light, dark |
| `admin-token-budgets` | `/admin/settings/token-budgets` (full page) | desktop, phone | light, dark |
| `admin-change-history` | `/admin/settings/change-history` (tall) | desktop, phone | dark |
| `admin-change-history-shorten` | `/admin/settings/change-history` (90 days, then the confirmation) | desktop, phone | dark |
| `admin-api-reference` | `/admin/settings/api-reference` (tall) | desktop, phone | light, dark |
| `admin-api-reference-off` | `/admin/settings/api-reference` (the reference switched off, tall) | desktop, phone | dark |
| `settings-access-tokens` | `/settings/tokens` (tall) | desktop, phone | light, dark |
| `semantic-model-domains` | `/semantic-models/m-1/domains` | desktop, phone | light, dark |
| `semantic-model-domains-suggest` | `/semantic-models/m-1/domains` (opens "Review the suggested domains") | desktop, phone | light, dark |
| `ontology-domains-menu` | `/ontologies/o-2?entry=domains` (opens "Edit domains") | desktop, phone | light, dark |
| `ontology-domains-suggest` | `/ontologies/o-2?entry=domains` (opens "Review the suggested domains") | desktop, phone | light, dark |
| `ontology-browse-assign` | `/ontologies/o-2?entry=browse` (opens "Assign domain…") | desktop, phone | light, dark |
| `rail-collapsed` | `/semantic-models` | tablet | light, dark |
| `phone-more-sheet` | `/` (clicks "More destinations") | phone | light, dark |
| `user-menu` | `/connections` (opens "Account menu") | desktop | light, dark |
| `confirm-dialog` | `/connections` (clicks "Delete connection …") | desktop | light, dark |
| `benchmarks-list` | `/admin/settings/benchmarks` | desktop, phone | light, dark |
| `benchmarks-new` | `/admin/settings/benchmarks/new?from=<id>` | desktop, phone | light, dark |
| `benchmarks-detail` | `/admin/settings/benchmarks/<id>` | desktop, phone | light, dark |
| `benchmarks-compare` | `/admin/settings/benchmarks/<id>/compare/<id>` | desktop, phone | light, dark |
| `benchmarks-trial` | `/admin/settings/benchmarks/<id>/trials/<trialId>` | desktop, phone | light, dark |
| `benchmarks-suite` | `/admin/settings/benchmarks/suites/knecta-fixture` | desktop, phone | light, dark |
| `benchmarks-suite-rebuilding` | `/admin/settings/benchmarks/suites/knecta-fixture` (its ontology is being rebuilt) | desktop, phone | light, dark |
| `benchmarks-suite-partial` | the same, with a partial build of its ontology | desktop, phone | light, dark |
| `benchmarks-suite-installing` | `/admin/settings/benchmarks/suites/knecta-fixture` (it is being installed) | desktop, phone | light, dark |
| `benchmarks-suite-connection-lost` | `/admin/settings/benchmarks/suites/knecta-fixture` (three polls failed) | desktop, phone | light, dark |
| `benchmarks-suite-install-failed` | `/admin/settings/benchmarks/suites/knecta-fixture` (the installation failed) | desktop, phone | light, dark |
| `benchmarks-suite-uninstalling` | `/admin/settings/benchmarks/suites/knecta-fixture` (it is being uninstalled) | desktop, phone | light, dark |
| `benchmarks-suite-uninstall-failed` | `/admin/settings/benchmarks/suites/knecta-fixture` (the uninstallation failed) | desktop, phone | light, dark |
| `benchmarks-suite-not-installed` | `/admin/settings/benchmarks/suites/knecta-fixture` (after it was uninstalled) | desktop, phone | light, dark |
| `benchmarks-suite-generating` | `/admin/settings/benchmarks/suites/knecta-fixture` (its semantics are being generated) | desktop, phone | light, dark |
| `benchmarks-suite-generating-connection-lost` | `/admin/settings/benchmarks/suites/knecta-fixture` (three polls failed) | desktop, phone | light, dark |
| `benchmarks-suite-generation-failed` | `/admin/settings/benchmarks/suites/knecta-fixture` (the generation failed) | desktop, phone | light, dark |
| `benchmarks-jobs-running` | `/admin/settings/benchmarks` (a suite, a public pack and the checks run) | desktop, phone | light, dark |
| `benchmarks-jobs-connection-lost` | `/admin/settings/benchmarks` (three polls failed) | desktop, phone | light, dark |
| `benchmarks-jobs-failed` | `/admin/settings/benchmarks` (each of them failed) | desktop, phone | light, dark |
| `login` | `/login` (signed out) | desktop, phone | light, dark |
| `login-password` | `/login` | desktop, phone | light, dark |
| `login-password-only` | `/login` | desktop | dark |
| `login-wrong-password` | `/login` | desktop | light, dark |
| `login-locked` | `/login` | desktop, phone | dark |
| `login-password-changed` | `/login?passwordChanged=1` | desktop | dark |
| `sign-in-cancelled` | `/auth/callback?error=sign_in_cancelled` | desktop, phone | light, dark |
| `sign-in-expired` | `/auth/callback?error=sign_in_expired` | phone | dark |
| `forgot-password` | `/forgot-password` | desktop, phone | light, dark |
| `change-password` | `/change-password` | desktop, phone | light, dark |
| `device-activate` | `/activate?code=KNCT-7Q4M` (approve or deny a device) | desktop, phone | dark |
| `connections-linked` | `/connections?connection=c-3` | desktop, phone | dark |
| `semantic-models-connections` | `/semantic-models` | desktop, phone | light, dark |
| `semantic-models-empty` | `/semantic-models` (no model yet, two ways to start) | desktop, phone | light, dark |
| `semantic-model-from-file-sources` | `/semantic-models?document=...` (a new model from a file, databases without a connection) | desktop, phone | light, dark |
| `semantic-model-from-file-checked` | `/semantic-models?document=...` (the same, file checked) | desktop, phone | light, dark |
| `semantic-model-from-file-problems` | `/semantic-models?document=...` (the same, a file with problems) | desktop, phone | light, dark |
| `excel-new-pick` | `/semantic-models` (a new model from an Excel workbook, choosing the file) | desktop, phone | light, dark |
| `excel-new-sources` | `/semantic-models?excel=x-n-sources` (choosing a connection per source) | desktop, phone | light, dark |
| `excel-new-preview` | `/semantic-models?excel=x-n-preview` (what the workbook would create) | desktop, phone | light, dark |
| `semantic-model-import-ossie-03` | `/semantic-models/m-1` | desktop, phone | dark |
| `semantic-model-metric-editor` | `/semantic-models/m-1/metrics` | desktop, phone | dark |
| `semantic-model-metric-editor-checks` | `/semantic-models/m-1/metrics` | phone | dark |
| `semantic-model-metric-editor-ask` | `/semantic-models/m-1/metrics` | desktop, phone | dark |
| `semantic-model-metric-editor-insert` | `/semantic-models/m-1/metrics` | desktop, phone | dark |
| `semantic-model-metric-editor-warning` | `/semantic-models/m-1/metrics` | desktop, phone | dark |
| `semantic-model-metric-editor-failed` | `/semantic-models/m-1/metrics` | desktop, phone | dark |
| `semantic-model-metric-editor-suggest` | `/semantic-models/m-1/metrics` | desktop, phone | dark |
| `semantic-model-number-format-metric` | `/semantic-models/m-1/metrics` (a new metric as an amount in USD) | desktop, phone | dark |
| `semantic-model-number-format-field` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.tax_amount` (the field panel) | desktop, phone | dark |
| `semantic-model-number-format-percent` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.tax_rate` (a percent with no storage chosen) | desktop, phone | dark |
| `semantic-model-number-format-percent-save` | the same, at the buttons that are off | desktop | dark |
| `semantic-model-relationship-editor` | `/semantic-models/m-1/relationships` | desktop, phone | light, dark |
| `semantic-model-relationship-editor-warning` | `/semantic-models/m-1/relationships` | desktop, phone | light, dark |
| `semantic-model-relationship-editor-failed` | `/semantic-models/m-1/relationships` | desktop, phone | light, dark |
| `semantic-model-relationship-editor-ai` | `/semantic-models/m-1/relationships` | desktop, phone | light, dark |
| `semantic-model-relationship-editor-yaml` | `/semantic-models/m-1/relationships` | desktop, phone | light, dark |
| `semantic-model-editor-stale-new` | `/semantic-models/m-1/relationships` | desktop, phone | dark |
| `semantic-model-editor-stale` | `/semantic-models/m-1/relationships` | desktop, phone | dark |
| `semantic-model-edit-dataset-columns` | `/semantic-models/m-1/datasets?dataset=orders` | desktop, phone | dark |
| `semantic-model-datasets-list` | `/semantic-models/m-1/datasets` | phone | dark |
| `semantic-model-accept-all` | `/semantic-models/m-1/datasets?dataset=orders` | desktop, phone | light, dark |
| `semantic-model-accept-all-dataset` | `/semantic-models/m-1/datasets?dataset=orders` | desktop, phone | light, dark |
| `semantic-model-reopen` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.customer_id` | desktop, phone | light, dark |
| `semantic-model-synonyms-banner` | `/semantic-models/m-1/datasets?dataset=orders` | desktop, phone | light, dark |
| `semantic-model-bulk-synonyms` | `/semantic-models/m-1/datasets?dataset=orders` | desktop, phone | light, dark |
| `semantic-model-bulk-synonyms-running` | `/semantic-models/m-1/datasets?dataset=orders` (the job runs) | desktop, phone | light, dark |
| `semantic-model-bulk-synonyms-connection-lost` | `/semantic-models/m-1/datasets?dataset=orders` (three polls failed) | desktop, phone | light, dark |
| `semantic-model-bulk-synonyms-stopped` | `/semantic-models/m-1/datasets?dataset=orders` (it was stopped, with what was answered) | desktop, phone | light, dark |
| `semantic-model-synonyms-banner-running` | `/semantic-models/m-1/datasets?dataset=orders` (the banner of a running job) | desktop, phone | light, dark |
| `semantic-model-synonyms-banner-waiting` | `/semantic-models/m-1/datasets?dataset=orders` (suggestions wait for a person) | desktop, phone | light, dark |
| `semantic-model-suggest-synonyms` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date` | desktop, phone | light, dark |
| `semantic-model-suggest-description` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date` | desktop, phone | light, dark |
| `semantic-model-context` | `/semantic-models/m-1` | desktop, phone | light, dark |
| `semantic-model-context-card` | `/semantic-models/m-1` (the Context card) | desktop, phone | light, dark |
| `semantic-model-context-card-empty` | `/semantic-models/m-1` (no context) | desktop, phone | light, dark |
| `semantic-model-context-card-many` | `/semantic-models/m-1` (long notes and 50 files) | desktop, phone | dark |
| `semantic-model-context-card-edit` | `/semantic-models/m-1` (editing from the card) | desktop, phone | light, dark |
| `semantic-model-context-impact` | `/semantic-models/m-1` (what the change affects) | desktop, phone | light, dark |
| `semantic-model-context-impact-everything` | `/semantic-models/m-1` (a changed note: the whole model) | desktop, phone | dark |
| `semantic-model-context-updated` | `/semantic-models/m-1` (after the update, new versions wait) | desktop, phone | light, dark |
| `semantic-model-context-not-started` | `/semantic-models/m-1` (saved, the update did not start) | desktop, phone | dark |
| `semantic-model-history-context` | `/semantic-models/m-1/history` (a changed context and its update) | desktop, phone | light, dark |
| `semantic-model-context-editor` | `/semantic-models/m-1` | desktop, phone | light, dark |
| `semantic-model-context-files` | `/semantic-models/m-1` (the context editor with files in every reading state) | desktop, phone | light, dark |
| `semantic-model-context-editor-selected` | `/semantic-models/m-1` (a model that reads less: the context is read in parts) | desktop, phone | light, dark |
| `semantic-model-context-edit` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date` | desktop, phone | light, dark |
| `semantic-model-relationship-source` | `/semantic-models/m-1/relationships` | desktop, phone | dark |
| `semantic-model-metric-source` | `/semantic-models/m-1/metrics` | desktop, phone | dark |
| `semantic-model-field-source` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date` | desktop, phone | dark |
| `semantic-model-dataset-source` | `/semantic-models/m-1/datasets?dataset=orders` | desktop, phone | dark |
| `semantic-model-run-report-source` | `/semantic-models/m-1/run-report` | desktop, phone | dark |
| `semantic-model-review-first` | `/semantic-models/m-1` (Overview, what to review first and why) | desktop, phone | light, dark |
| `semantic-model-review-first-empty` | `/semantic-models/m-1` (the same with nothing left to review) | phone | light |
| `semantic-model-review-order-relationships` | `/semantic-models/m-1/relationships` (ordered by Review first) | desktop, phone | light, dark |
| `semantic-model-review-order-metrics` | `/semantic-models/m-1/metrics?source=names_only` (only those with no source beyond names) | desktop, phone | light, dark |
| `semantic-model-review-order-datasets` | `/semantic-models/m-1/datasets` (ordered by Review first) | desktop, phone | light, dark |
| `semantic-model-review-order-fields` | `/semantic-models/m-1/datasets?dataset=orders` (fields with where each comes from) | phone | light |
| `semantic-model-context-section` | `/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date` | desktop, phone | dark |
| `semantic-model-regenerate-context` | `/semantic-models/m-1/datasets?dataset=orders` | desktop, phone | light, dark |
| `semantic-model-regenerate-context-override` | `/semantic-models/m-1/datasets?dataset=orders` | desktop, phone | light, dark |
| `semantic-model-in-use` | `/semantic-models/m-1` | desktop, phone | light, dark |
| `semantic-models-deleting` | `/semantic-models` (models being deleted) | desktop, phone | light, dark |
| `semantic-model-delete-running` | `/semantic-models/m-d1` (its deletion runs) | desktop, phone | light, dark |
| `semantic-model-delete-connection-lost` | `/semantic-models/m-d1` (three polls failed) | desktop, phone | light, dark |
| `semantic-model-delete-stopped` | `/semantic-models/m-d1` (its deletion stopped) | desktop, phone | light, dark |
| `semantic-models-deleted` | `/semantic-models` (after the deletion) | desktop, phone | light, dark |
| `ontology-values-running` | `/ontologies/o-1` (the value index is refreshed) | desktop, phone | light, dark |
| `ontology-values-connection-lost` | `/ontologies/o-1` (three polls failed) | desktop, phone | light, dark |
| `ontology-values-done` | `/ontologies/o-1` (the refresh ended) | desktop, phone | light, dark |
| `ontology-values-failed` | `/ontologies/o-1` (the refresh failed) | desktop, phone | light, dark |
| `ontologies-deleting` | `/ontologies` | desktop, phone | light, dark |
| `ontologies-deleted` | `/ontologies` | desktop, phone | light, dark |
| `ontology-delete-confirm` | `/ontologies` | desktop, phone | light, dark |
| `ontology-delete-confirm-no-counts` | `/ontologies` | desktop, phone | light, dark |
| `ontology-delete-running` | `/ontologies/o-d1` | desktop, phone | light, dark |
| `ontology-delete-connection-lost` | `/ontologies/o-d1` (three polls failed) | desktop, phone | light, dark |
| `ontology-delete-stopped` | `/ontologies/o-d1` | desktop, phone | light, dark |
| `ontology-physical-large-fields` | `/ontologies/o-9?view=physical` | desktop, phone | dark |
| `ontology-fullscreen-domains` | `/ontologies/o-2` | desktop, phone | light, dark |
| `ontology-fullscreen-drawer` | `/ontologies/o-1?entry=explore&concept=Customer` | desktop, phone | light, dark |
| `ontology-fullscreen-search` | `/ontologies/o-2?entry=explore&centre=Well&q=…` | desktop | light, dark |
| `ontology-fullscreen-physical` | `/ontologies/o-1?view=physical` | desktop | light, dark |
| `ontology-fullscreen-view-menu` | `/ontologies/o-2?entry=explore&centre=Well` | phone | light, dark |
| `ontology-download-png` | `/ontologies/o-1?entry=explore` | desktop, phone | light, dark |
| `ontology-download-png-large` | `/ontologies/o-2?entry=overview&show=attributes` | desktop | light, dark |
| `ontology-verified-queries-sources` | `/ontologies/o-1?section=verified` | desktop, phone | dark |
| `verified-query-source-needed` | `/ontologies/o-1?section=verified` | desktop, phone | dark |
| `verified-query-source-choice` | `/ontologies/o-1?section=verified` | desktop, phone | dark |
| `ontology-doctor-finding-connection` | `/ontologies/o-1?section=doctor&finding=f-6` | desktop, phone | dark |
| `agent-list-hidden` | `/agent/ch-1` | desktop | light, dark |
| `work-in-progress` | `/` (the panel open) | desktop, phone | light, dark |
| `work-in-progress-button` | `/` | desktop, phone, w360 | light, dark |
| `work-in-progress-incomplete` | `/` (a job type could not be read) | desktop, phone | dark |
| `agent-cross-connection` | `/agent/ch-649` | desktop, phone | light, dark |
| `agent-cross-connection-evidence` | `/agent/ch-649` | desktop, phone | light, dark |
| `agent-cross-connection-queries` | `/agent/ch-649` | desktop, phone | light, dark |
| `agent-connection-refusal` | `/agent/ch-649-no` | desktop, phone | light, dark |
| `agent-activity-line` | `/agent/ch-1` | desktop, phone | light, dark |
| `agent-activity-log` | `/agent/ch-1` | desktop, phone | light, dark |
| `agent-activity-slow` | `/agent/ch-1` | desktop, phone | light, dark |
| `agent-activity-done` | `/agent/ch-1` | desktop, phone | light, dark |
| `agent-activity-research` | `/agent/ch-8` | desktop, phone | light, dark |
| `agent-connection-lost` | `/agent/ch-8` | desktop, phone | light, dark |
| `agent-answer-in-progress` | `/agent/ch-8` | desktop, phone | light, dark |
| `agent-answer-stopped` | `/agent/ch-8` | desktop, phone | light, dark |
| `admin-authentication-readonly` | `/admin/settings/authentication` | desktop, phone | light, dark |
| `admin-authentication-turn-off` | `/admin/settings/authentication` | desktop, phone | light, dark |
| `admin-agents-live-activity` | `/admin/settings/agents` | desktop, phone | light, dark |
| `benchmark-suite-two-sources` | `/admin/settings/benchmarks/suites/knecta-two-sources` | desktop, phone | light, dark |
| `admin-sample-data-not-installed` | `/admin/settings/sample-data` | desktop, phone | dark |
| `admin-sample-data-blocked` | `/admin/settings/sample-data` | desktop, phone | dark |
| `admin-sample-data-installing` | `/admin/settings/sample-data` | desktop, phone | dark |
| `admin-sample-data-failed` | `/admin/settings/sample-data` | desktop, phone | dark |
| `admin-sample-data-ready` | `/admin/settings/sample-data` | desktop, phone | dark |
| `admin-sample-data-no-embeddings` | `/admin/settings/sample-data` | desktop, phone | dark |
| `admin-sample-data-remove` | `/admin/settings/sample-data` | desktop, phone | dark |
| `admin-sample-data-in-use` | `/admin/settings/sample-data` | desktop, phone | dark |
| `excel-export-menu` | `/semantic-models/m-1` (the Export menu with Excel) | desktop, phone | light, dark |
| `excel-export-running` | `/semantic-models/m-1?excel=x-1` (writing the workbook) | desktop, phone | light, dark |
| `excel-export-ready` | `/semantic-models/m-1?excel=x-1` (workbook ready to download) | desktop, phone | light, dark |
| `excel-export-failed` | `/semantic-models/m-1?excel=x-1` (the export failed) | desktop, phone | light, dark |
| `excel-export-connection-lost` | `/semantic-models/m-1?excel=x-1` (progress cannot be read) | desktop, phone | light, dark |
| `excel-import-pick` | `/semantic-models/m-1` (choosing the workbook to import) | desktop, phone | light, dark |
| `excel-import-checking` | `/semantic-models/m-1?excel=x-2` (checking the workbook) | desktop, phone | light, dark |
| `excel-import-connection-lost` | `/semantic-models/m-1?excel=x-2` (progress cannot be read) | desktop, phone | light, dark |
| `excel-import-preview` | `/semantic-models/m-1?excel=x-2` (the changes found) | desktop, phone | light, dark |
| `excel-import-problems` | `/semantic-models/m-1?excel=x-2` (rows that need fixing) | desktop, phone | light, dark |
| `excel-import-outdated` | `/semantic-models/m-1?excel=x-2` (the model changed after the export) | desktop, phone | light, dark |
| `excel-imported` | `/semantic-models/m-1?excel=x-3` (import done) | desktop, phone | light, dark |
| `excel-ontology-empty` | `/ontologies/o-new` (an ontology without concepts) | desktop, phone | light, dark |
| `excel-ontology-first-import` | `/ontologies/o-ws` (the first import of an empty ontology) | desktop, phone | dark |
| `excel-ontology-export-menu` | `/ontologies/o-supply` (the Export window) | desktop, phone | light, dark |
| `package-export` | `/ontologies/o-supply` (the Export window, complete package) | desktop, phone | light, dark |
| `package-export-hidden-model` | `/ontologies/o-supply` (a semantic model the person cannot use) | desktop, phone | light, dark |
| `package-export-files` | `/ontologies/o-supply` (separate files) | desktop, phone | light, dark |
| `package-running` | `/ontologies/o-supply?package=p-1` (preparing the package) | desktop, phone | light, dark |
| `package-ready` | `/ontologies/o-supply?package=p-1` (package ready to download) | desktop, phone | light, dark |
| `package-failed` | `/ontologies/o-supply?package=p-1` (the package could not be made) | desktop, phone | light, dark |
| `ontology-new-package` | `/ontologies` (New ontology, from a Knecta package) | desktop, phone | dark |
| `package-choose` | `/ontologies/import/pk-1` (a connection for each source, the names) | desktop, phone | dark |
| `package-checking`, `package-checked` | `/ontologies/import/pk-1` (the check, and its result) | desktop, phone | dark |
| `package-importing`, `package-stopped`, `package-done` | `/ontologies/import/pk-1` (the import) | desktop, phone | dark |
| `package-not-read` | `/ontologies/import/pk-1` (the file could not be read) | desktop, phone | dark |
| `ontology-detail-flow` | `/ontologies/o-1` (How it fits together, open) | desktop, phone | light, dark |
| `ontology-detail-flow-hidden` | `/ontologies/o-1` (hidden) | desktop, phone | dark |
| `ontology-model-hidden` | `/ontologies/o-1` (a semantic model the person cannot use) | desktop, phone | dark |
| `ontology-concept-data-path` | `/ontologies/o-1?...&concept=Customer&tab=data` (concept, table, connection) | desktop, phone | light, dark |
| `semantic-model-flow` | `/semantic-models/m-1` (the strip and what each table gives data to) | desktop, phone | light, dark |
| `ontology-connect-choose-table` | `/ontologies/o-supply/connect?concept=Supplier` (the table chooser) | desktop, phone | light, dark |
| `ontology-connect-table-preview` | the same, the preview of one table | phone | light, dark |
| `excel-import-impact` | `/semantic-models/m-1?excel=x-2` (a workbook that takes data from concepts) | desktop, phone | light, dark |
| `ontology-file-pick`, `ontology-file-checking`, `ontology-file-imported` | `/ontologies/o-supply` (a YAML or JSON file of an ontology) | desktop, phone | light, dark |
| `ontology-file-no-model`, `ontology-file-other-model` | the same, data links without a semantic model, or of another one | desktop, phone | light, dark |
| `excel-ontology-import-pick` | `/ontologies/o-new` (choosing the workbook to import) | desktop, phone | light, dark |
| `excel-ontology-import-checking` | `/ontologies/o-supply?excel=o-k` (checking the workbook) | desktop, phone | light, dark |
| `excel-ontology-import-preview` | `/ontologies/o-supply?excel=o-k` (the changes found) | desktop, phone | light, dark |
| `excel-ontology-imported` | `/ontologies/o-supply?excel=o-i` (import done) | desktop, phone | light, dark |
| `ontology-new-file` | `/ontologies` (New ontology, from a file) | desktop, phone | dark |
| `ontology-new-yaml` | `/ontologies` (New ontology, from a YAML file) | desktop, phone | dark |
| `domains-empty-ontology` | `/ontologies/o-new` (domains of an ontology without concepts) | desktop, phone | dark |
| `domains-add` | `/ontologies/o-new` (adding a domain) | desktop, phone | dark |
| `domains-without-concepts` | `/ontologies/o-areas` (domains that have no concepts yet) | desktop, phone | dark |
| `domains-edit` | `/ontologies/o-areas` (editing a domain) | desktop, phone | dark |
| `domains-list` | `/ontologies/o-areas` (choosing the domain of a new concept) | desktop, phone | dark |
| `ontology-connected-graph` | `/ontologies/o-supply?entry=explore` (after data was connected) | desktop | dark |
| `ontology-connected-gaps` | `/ontologies/o-supply?section=gaps` (after data was connected) | desktop, phone | dark |
| `ontology-connected-history` | `/ontologies/o-supply?section=history` (after data was connected) | desktop, phone | dark |
| `ontology-concept-form` | `/ontologies/o-supply?entry=explore&centre=Contract` (New concept) | desktop, phone | dark |
| `ontology-concept-form-relationships` | `/ontologies/o-supply?entry=explore&centre=Contract` (its relationships) | desktop, phone | dark |
| `ontology-concept-form-edit` | `/ontologies/o-supply?concept=Supplier&centre=Supplier` (editing a concept) | desktop, phone | dark |
| `ontology-concept-form-problems` | `/ontologies/o-supply?concept=Supplier&centre=Supplier` (problems beside their fields) | desktop, phone | dark |
| `ontology-concept-form-saved` | `/ontologies/o-supply?concept=Supplier&centre=Supplier` (saved) | desktop, phone | dark |
| `ontology-concept-form-remove` | `/ontologies/o-supply?concept=Supplier&centre=Supplier` (removing an entry) | desktop, phone | dark |
| `settings-profile` | `/settings/profile` | desktop, phone | light, dark |
| `settings-profile-saved` | `/settings/profile` (saved) | desktop, phone | light, dark |
| `list-time-tooltip` | `/admin/settings/users` (the full time of a relative one) | desktop | light, dark |
| `admin-web-search` | `/admin/settings/web-search` | desktop, phone | light, dark |
| `admin-agents-partial-answer` | `/admin/settings/agents` (the partial answer setting) | desktop, phone | light, dark |
| `admin-agents-partial-answer-on` | `/admin/settings/agents` (the same, switched on) | desktop, phone | light, dark |

To add a screen: add an entry to `SHOTS` (and any fixtures its API calls need to `respond()`), rebuild, run the script with its name, then reference `ux/screenshots/web-<name>-…png` here.

### 13.3 CLI

Script: `scripts/ux-screens/cli.mjs`. It runs the CLI's demo (`tools/app/scripts/demo-output.mjs`) and `app --help` with `FORCE_COLOR=3`, `COLORTERM=truecolor` and a fixed `COLUMNS` (80, and 40 for the narrow shot), converts the ANSI output to HTML (foreground, bold, dim; Braille cells pinned to one column) on a terminal-dark background, and photographs it in headful Chromium.

```bash
npm -w tools/app run build
xvfb-run -a node scripts/ux-screens/cli.mjs                              # every shot
xvfb-run -a node scripts/ux-screens/cli.mjs cli-menu cli-menu-narrow     # only these names
```

Output: `cli-help.png`, `cli-menu.png`, `cli-output.png`, `cli-connection-box.png`, `cli-diagnostics-list.png`, `cli-diagnostics-export.png`, `cli-doctor-run.png`, `cli-doctor-status.png`, `cli-doctor-history.png`, `cli-menu-narrow.png` in `docs/ux/screenshots/`. The diagnostics, Ontology Doctor and connection box shots come from the demo's `--screen` modes (`diagnostics`, `doctor`, `prisma`), with made-up data. The connection box is shown as `app prisma migrate status` prints it.

### 13.4 Do / Don't

- Do re-run both scripts when you change a screen, then review the diff of the PNGs.
- Don't edit a screenshot by hand. Don't commit screenshots that show real data: the fixtures are made up.
- Don't launch the browser headless, even "just for CI".

---

## 14. Implementation plan for another repo

**What and why.** Ten stories, each small enough for one coding-agent run. Do them in order. After each: typecheck and the full test suite must pass. Copy the files named in §16 from the reference repo, or write them from the contracts in this document.

**Epic: Adopt the Knecta UX Design System (Petrol & Copper).**

**Assumptions:** React 18, MUI 5, react-router 6, Vitest + RTL. Keep the target repo's existing routes, API calls, permission names and test ids.

### Story 1: Theme and fonts

- **Scope:** §4 verbatim; §2 tokens; §3 typography.
- **Create / change:** `src/theme/brand.ts`, `src/theme/index.ts`, font imports at the top of `src/main.tsx`, `@fontsource/inter` and `@fontsource/space-grotesk` in `package.json`. Keep the existing exports (`lightTheme`, `darkTheme`, `ThemeMode`) so the theme context keeps working. Theme mode in `localStorage` key `theme_mode`.
- **Accept:**
  - [ ] App renders in both modes with Petrol & Copper.
  - [ ] `h1`–`h4` in Space Grotesk; body in Inter; fonts self-hosted.
  - [ ] No hex left in `theme/` outside `brand.ts` (and the two `#ffffff`).
  - [ ] Typecheck and tests green.
- **Prompt:**
> Apply Story 1 of `docs/UX-DESIGN-SYSTEM.md` (§2, §3, §4). Create `src/theme/brand.ts` and `src/theme/index.ts` exactly as in §4.2 and §4.3, add the four font imports from §4.1 at the top of `src/main.tsx` and install the two `@fontsource` packages. Keep the existing exported names. Do not change any component. Finish with typecheck and the full test suite green and report the exact result lines.

### Story 2: Brand mark and wordmark

- **Scope:** §5 (web).
- **Create:** `src/components/navigation/BrandLogo.tsx` with `BrandMark` and `BrandLogo`.
- **Accept:**
  - [ ] Mark uses the path, radii and colours of §5.1 and follows light/dark.
  - [ ] Lockup has `role="img" aria-label="Knecta"`; the mark is `aria-hidden`.
  - [ ] A test renders the logo and finds the accessible name.
- **Prompt:**
> Apply Story 2 of `docs/UX-DESIGN-SYSTEM.md` (§5). Create `BrandLogo.tsx` with the exact geometry in §5.1. Replace any existing logo in the app bar and sign-in page with it. Add a small test. Typecheck and tests green; report result lines.

### Story 3: Page kit

- **Scope:** §8.1–§8.10 and `AuthCard` (§8.11).
- **Create:** `src/ui/{PageContainer,PageHeader,ResponsiveList,StatusChip,EmptyState,ErrorBanner,Skeletons,ConfirmDialog,useBreakpoint,bottomBar}.ts(x)`, `src/ui/index.ts`, `src/components/auth/AuthCard.tsx`. Mount `ConfirmProvider` around the protected routes. Add `ConfirmProvider` and a viewport mock (`mockViewportWidth`) to the shared test utilities.
- **Accept:**
  - [ ] `PageHeader` collapses secondary actions into "More" at 390 px and shows a full-width primary for a long label.
  - [ ] `useConfirm` resolves `true` on confirm and `false` on Cancel and Escape; `requireText` gates the button.
  - [ ] `StatusChip` renders an unknown status as a plain chip with its raw text.
  - [ ] `ResponsiveList` renders cards below 900 px and a table from 900 px.
  - [ ] `ErrorBanner` renders nothing for `null`; Retry is called.
- **Prompt:**
> Apply Story 3 of `docs/UX-DESIGN-SYSTEM.md` (§8). Create `src/ui/` with the components, props and behaviour in §8.1–§8.10 and `AuthCard` per §8.11; export them from `src/ui/index.ts`. Mount `ConfirmProvider` around the protected routes and in the shared test render wrapper. Do not change any page yet. Add the unit tests listed in the story's acceptance criteria. Typecheck and tests green; report result lines.

### Story 4: App shell

- **Scope:** §6.
- **Create:** `src/components/shell/{navigation.ts,ShellLayout.tsx,ShellAppBar.tsx,ShellNavigationRail.tsx,ShellBottomNav.tsx,ShellUserMenu.tsx,mainVariant.ts,railPreference.ts,useVisibleDestinations.ts,index.ts}`. Replace the old layout, drawer and top bar. Fill `NAVIGATION` with the target repo's own destinations (the reference table in §6.3 is the template: one pinned `admin` "Administration" destination).
- **Note:** `navigation.ts` imports the settings registries (Story 5). If Story 5 is not done yet, leave `settingsSurfaces` and `console` unset; the bar and rail still work.
- **Accept:**
  - [ ] At 1440 px expanded rail, at 768 px collapsed rail, at 390 px bottom bar; never two surfaces.
  - [ ] Permission and admin gating in the rail, bar, sheet and user menu.
  - [ ] Active item correct on nested routes; the collapse choice persists in `knecta.railCollapsed`.
  - [ ] Phone bar has at most 4 items; More sheet lists the rest; pinned last.
  - [ ] No page scrolls by 1 px.
- **Prompt:**
> Apply Story 4 of `docs/UX-DESIGN-SYSTEM.md` (§6). Build the shell from the contracts in §6.1–§6.8 and move the app's routes under `<ShellLayout />`. Keep every route path unchanged. Declare destinations only in `NAVIGATION`. Keep the four coupled breakpoint gates of §6.2 together. Add tests for `resolveActiveDestination`, `orderForBottomBar` and the layout at 1440, 768 and 390 px. Typecheck and tests green; report result lines.

### Story 5: Settings hubs, admin console and routes

- **Scope:** §7 in full.
- **Create:** `components/settings/{registry.ts,useCanSeeCard.ts,SettingsHub.tsx,SettingsPage.tsx,RequireSettingsCard.tsx,useSaveFeedback.tsx}`, `config/{userSettingsSections.ts,adminSections.ts}`, `pages/settings/{UserSettingsHubPage,UserSettingsFrame,…}`, `pages/admin/{AdminSettingsHubPage,AdminSettingsPage,SystemSettingsFrame,…}`; split the old tabbed settings and admin pages into card pages; add the routes and redirects of §7.9; connect `NAVIGATION.settingsSurfaces` and `NAVIGATION.console`.
- **Accept:**
  - [ ] Hub shows groups, search, grid from 600 px, list below.
  - [ ] Hub and guard use the same permission check; a hidden card's URL redirects to the hub.
  - [ ] Console-mode rail at ≥ 1200 px under `/admin`; compact drill-down below 600 px with a back arrow that goes **up one level**.
  - [ ] Old addresses redirect (§7.9).
  - [ ] Read-only line and disabled controls without `system_settings:write`.
  - [ ] No tab-based settings page remains.
- **Prompt:**
> Apply Story 5 of `docs/UX-DESIGN-SYSTEM.md` (§7). Copy the registry types and helpers from §7.1, build `SettingsHub`, `SettingsPage` and `RequireSettingsCard` per §7.3, §7.4 and §7.6, declare the two registries from §7.2 (adapt cards to this repo's existing settings, keeping the permission each API enforces), turn each old tab into a card page using the frames of §7.4, and add the routes and redirects of §7.9. Settings feedback goes through `useSaveFeedback`. Do not change any API call. Add tests for the registry helpers, the hub (search, permissions, phone list), the guard and the redirects. Typecheck and tests green; report result lines.

### Story 6: Migrate list pages

- **Scope:** §9.1 for every list page.
- **Do:** each list page = `PageContainer wide` → `PageHeader` → filters → `ErrorBanner` → skeleton → `ResponsiveList` → `EmptyState`; statuses through `StatusChip`; deletes through `useConfirm`.
- **Accept:**
  - [ ] Skeleton on first load only; both empty states; deletes confirm.
  - [ ] Cards at 390 px; table at ≥ 900 px; low-value columns hidden below 1200 px.
  - [ ] No page-level `Container`, `py` or `window.confirm`.
- **Prompt:**
> Apply Story 6 of `docs/UX-DESIGN-SYSTEM.md` (§9.1, §8.3–§8.8, §10). Migrate every list page to the list pattern. Replace local status styling with `StatusChip` (add any missing status to its table) and every delete with `useConfirm`. Keep the data hooks and API calls. Update tests broken by intentional UI changes. Typecheck and tests green; report result lines.

### Story 7: Detail, wizard, full-bleed and auth pages

- **Scope:** §9.2, §9.3, §9.5, §9.6, §9.7, §6.8.
- **Do:** detail pages with `back`, status chip and confirmed Delete; wizards with stacked buttons on a phone; chat and canvas pages with `useShellMainVariant('full-bleed')` and the height formula; login, callback and activation on `AuthCard`; Home per §9.6.
- **Accept:**
  - [ ] Back links are real links; delete confirms and returns to the list.
  - [ ] At 390, 768 and 1440 px the window never scrolls on the chat page; only the thread scrolls; the composer stays visible.
  - [ ] `grep -rn "window.confirm" src` is empty; auth pages show the logo card.
- **Prompt:**
> Apply Story 7 of `docs/UX-DESIGN-SYSTEM.md` (§9.2, §9.3, §9.5–§9.7, §6.8). Migrate detail, wizard, chat/canvas, Home and auth pages. Use the height formula of §6.8 with constants from `ui/bottomBar.ts`. Keep behaviour and routes. Typecheck and tests green; report result lines.

### Story 8: CLI

- **Scope:** §12.
- **Create:** `tools/app/src/utils/{brand.ts,brand-mark.ts,output.ts}`, `tools/app/src/interactive/prompt-theme.ts`, `tools/app/scripts/{demo-output.mjs,render-brand-mark.mjs}`; update `src/index.ts` (colour decided once, `--no-color`, help banner) and every menu (`frameHeader` as the prompt message, `Back` last). Replace direct chalk colouring with `c.*` and the `output` helpers.
- **Accept:**
  - [ ] Banner at 80, 40 and 20 columns; frames bordered ≥ 56 columns.
  - [ ] No escape codes when piped, with `NO_COLOR=1`, `TERM=dumb` or `--no-color`; colour with `FORCE_COLOR=1`.
  - [ ] Menus use the themed prompt (`❯` pointer, key hints, no `?`).
  - [ ] Unit tests for `colorEnabled`, `brandBanner`, `frameLines`, `keyHints`.
- **Prompt:**
> Apply Story 8 of `docs/UX-DESIGN-SYSTEM.md` (§12). Create the brand, mark, output and prompt-theme modules with the exact tokens, thresholds and signatures in §12.1–§12.6, wire the colour rules of §12.8 in `src/index.ts`, move all existing menus onto the themed prompts and `frameHeader`, and add the demo script. Keep every command's behaviour and flags. Add tests for the pure functions. Typecheck and tests green; report result lines.

### Story 9: Sweep and screenshots

- **Scope:** §2.5, §15, §13.
- **Do:** grep for hard-coded colours (`#[0-9a-fA-F]{6}`, `rgb(`) outside `theme/`, the OAuth buttons and the code-block theme and replace them with theme tokens; check every page at 360/390/768/900/1024/1440 px in both modes; add `scripts/ux-screens/{web,cli}.mjs` with the target repo's fixtures and generate the screenshots.
- **Accept:** §15 checklist passes; the screenshot scripts run under `xvfb-run -a` with headful Chromium.
- **Prompt:**
> Apply Story 9 of `docs/UX-DESIGN-SYSTEM.md`. Remove every hard-coded colour outside the sanctioned exceptions, then walk the §15 checklist page by page and fix each failure. Add the two screenshot scripts per §13 (headful Chromium only) and regenerate the screenshots. Report any remaining deviation.

### Story 10: About page and commit line

- **Scope:** §6.8 (commit line), §7.2 (About row), §9.7d.
- **Do:** add `GET /api/admin/about` (`system_settings:read`) returning `api`, `database` and `repository` as in §9.7d; add `ARG GIT_SHA/GIT_REF/BUILD_TIME` to both Dockerfiles (API: `KNECTA_*` env; web: `VITE_*` env for the build; OCI labels on both), pass them from compose and CI; add `config/buildInfo.ts` and `buildDefines.ts` for the web bundle; add the About card to `ADMIN_SECTIONS` (Platform group, `/admin/settings/about`) with its page and route; add the commit line to the user menu.
- **Accept:** the card appears only with `system_settings:read`; the page shows the web and API commits, branch, build time, API start time, uptime, Node version, environment and database status; unknown values read "Not recorded"; different commits show the mismatch warning and equal commits show the "Web and API match" chip; the user menu shows the short commit (a link to About only for people who may see the card); the endpoint returns no secrets or connection strings; building without the args still works and shows "Not recorded"; API and web tests for the endpoint, the mismatch logic and the menu line pass; the page is checked at 360, 390, 768, 900, 1024 and 1440 px in both modes.
- **Prompt:**
> Apply Story 10 of `docs/UX-DESIGN-SYSTEM.md` (§9.7d, §6.8, §7.2). Add `GET /api/admin/about` with the exact response of §9.7d and permission `system_settings:read`, the three build args in both Dockerfiles, compose and CI, the web `buildInfo`, the About card and page (route `/admin/settings/about`) and the commit line in the user menu. Use the page kit and `StatusChip`; show "Not recorded" for unknown values; show the mismatch warning and the "Web and API match" chip exactly as described. Do not add a product version. Typecheck and tests green; report result lines.

### Reusable prompt template (per story)

> Apply Story N of `docs/UX-DESIGN-SYSTEM.md` to this repo. Follow the sections it references exactly; do not invent colours, spacing, props, routes or copy. Keep existing behaviour, routes, API calls, permission names and test ids. Update tests broken by intentional UI changes and add the tests in the story's acceptance criteria. If the document and this repo disagree, stop and report the difference instead of guessing. Finish with typecheck and the full test suite green, and report the exact result lines and the list of files changed.

---

## 15. Review checklist (Definition of Done)

For every UI change:

- [ ] No hex or `rgb()` in components; colours from the theme (or `alpha()` of a theme colour)
- [ ] Page = `PageContainer` → `PageHeader` → content; no own gutters, `Container` or `100vh`
- [ ] Lists use `ResponsiveList`; statuses use `StatusChip`
- [ ] First-load skeleton, empty state(s), `ErrorBanner` with Retry
- [ ] Every destructive action confirms via `useConfirm`
- [ ] Icon-only buttons have `aria-label`; one `<h1>` per page; card titles are `<h2>`
- [ ] Touch targets ≥ 44 px below 600 px
- [ ] Checked at 360 / 390 / 768 / 900 / 1024 / 1440 px, light and dark
- [ ] Text contrast ≥ 4.5:1 (token pairs of §2.3)
- [ ] No component styles its own scrollbar (§3.6)
- [ ] Copy follows §10.2
- [ ] New settings are cards in a registry, with the permission the API enforces (§7.5)
- [ ] New destinations are in `NAVIGATION` only
- [ ] Settings pages use `useSaveFeedback`; back goes up one level, never `navigate(-1)`
- [ ] CLI output goes through `c.*` and `output.*`; colour off in pipes and with `NO_COLOR`
- [ ] Screenshots regenerated if the look changed (§13)
- [ ] Typecheck and full test suite green

---

## 16. File map

Reference implementation paths (all verified to exist).

| Area | Files |
|---|---|
| Tokens, theme | `apps/web/src/theme/brand.ts`, `apps/web/src/theme/index.ts` |
| Fonts, theme mode | `apps/web/src/main.tsx`, `apps/web/package.json`, `apps/web/src/contexts/ThemeContext.tsx` |
| Brand | `apps/web/src/components/navigation/BrandLogo.tsx` |
| Shell | `apps/web/src/components/shell/{ShellLayout,ShellAppBar,ShellNavigationRail,ShellBottomNav,ShellUserMenu}.tsx`, `navigation.ts`, `mainVariant.ts`, `railPreference.ts`, `useVisibleDestinations.ts`, `index.ts` |
| Settings components | `apps/web/src/components/settings/{registry.ts,useCanSeeCard.ts,SettingsHub.tsx,SettingsPage.tsx,RequireSettingsCard.tsx,useSaveFeedback.tsx}`; form components `ThemeSettings.tsx`, `ProfileSettings.tsx`, `DefaultModelSettings.tsx`, `ImageUpload.tsx` |
| Settings registries | `apps/web/src/config/userSettingsSections.ts`, `apps/web/src/config/adminSections.ts` |
| Settings pages | `apps/web/src/pages/settings/{UserSettingsHubPage,UserSettingsFrame,ProfileSettingsPage,AppearanceSettingsPage,SignInSecurityPage,AccessTokensPage,AiModelSettingsPage,AiUsageSettingsPage,ConnectedAppsPage}.tsx` |
| Admin pages | `apps/web/src/pages/admin/{AdminSettingsHubPage,AdminSettingsPage,SystemSettingsFrame,UsersPage,AllowlistPage,LlmProvidersPage,AgentConfigPage,InterfaceSettingsPage,WebSearchSettingsPage,AiUsagePage,AiUsagePersonPage,TokenBudgetsPage,ChangeHistoryPage,AuthenticationPage,SemanticModelSettingsPage,OntologyDoctorSettingsPage,ValueIndexSettingsPage,DeepResearchSettingsPage,AiClientsPage,AnswersPage,AboutPage,BenchmarksPage,BenchmarkSuitePage,NewBenchmarkPage,BenchmarkDetailPage,BenchmarkTrialPage,BenchmarkComparePage}.tsx` |
| Routes and redirects | `apps/web/src/App.tsx` |
| Page kit | `apps/web/src/ui/{index.ts,PageContainer,PageHeader,ResponsiveList,StatusChip,EmptyState,ErrorBanner,Skeletons,ConfirmDialog,ConnectionNotice,JobStatusCompact,StepProgressCard}.tsx`, `useBreakpoint.ts`, `bottomBar.ts` |
| Sharing and access | `apps/web/src/components/access/`, `apps/web/src/services/{access,ownedItems}.ts` |
| The path from a connection to an answer | `apps/web/src/components/shell/{DataFlow.tsx,flowText.ts,flowPrefs.ts}`, `apps/web/src/components/ontologies/{OntologyDataFlow,DataSteps,OntologyCounts}.tsx`, `apps/web/src/components/semantic-models/{SemanticModelFlow,ConceptOriginNotice}.tsx` |
| Connecting data, file import and export | `apps/web/src/components/ontologies/{connect,package}/`, `apps/web/src/components/excel/`, `apps/web/src/components/semantic-models/interchange/`, `apps/web/src/pages/OntologyPackagePage.tsx` |
| Long-running work | `apps/web/src/hooks/usePolling.ts`, `apps/web/src/types/jobProgress.ts`, `apps/web/src/components/ontologies/ontologyJobStatus.ts` |
| Daily AI budget | `apps/web/src/hooks/useAiBudget.ts`, `apps/web/src/components/ai-usage/{AiBudgetNotice,BudgetRetryButton}.tsx`, `budgetText.ts` |
| Auth frame | `apps/web/src/components/auth/AuthCard.tsx` |
| Home | `apps/web/src/pages/HomePage.tsx`, `apps/web/src/components/home/`, `apps/web/src/hooks/useHomeSummary.ts` |
| Ask composer | `apps/web/src/components/ask/{AskComposer.tsx,AnswerOptions.tsx,models.ts}`, `apps/web/src/components/data-agent/ModelNoticeBanner.tsx` |
| Change history | `apps/web/src/components/history/`, `apps/web/src/pages/historyPages.tsx`, `apps/web/src/services/changeHistory.ts` |
| Chats and chat frame | `apps/web/src/pages/ChatsPage.tsx`, `apps/web/src/components/data-agent/{ChatHeader,ChatSidebar,ChatInput}.tsx`, `apps/web/src/utils/chatOutcome.ts` |
| Full-bleed examples | `apps/web/src/pages/DataAgentPage.tsx`, `apps/web/src/pages/OntologyDetailPage.tsx` |
| Web tests | `apps/web/src/__tests__/components/shell/*`, `apps/web/src/__tests__/components/settings/*`, `apps/web/src/__tests__/ui/*`, `apps/web/src/__tests__/utils/viewport.ts` (`mockViewportWidth`), `apps/web/src/__tests__/AppSettingsRoutes.test.tsx` |
| CLI brand and output | `tools/app/src/utils/brand.ts`, `tools/app/src/utils/brand-mark.ts` (generated), `tools/app/src/utils/output.ts` |
| CLI menus | `tools/app/src/interactive/prompt-theme.ts`, `main-menu.ts`, `dev-menu.ts`, `test-menu.ts`, `prisma-menu.ts`, `auth-menu.ts`, `api-menu.ts`, `storage-menu.ts`, `sync-menu.ts`, `settings-menu.ts` |
| CLI entry and scripts | `tools/app/src/index.ts`, `tools/app/scripts/demo-output.mjs`, `tools/app/scripts/render-brand-mark.mjs` |
| Screenshot tooling | `scripts/ux-screens/web.mjs`, `scripts/ux-screens/cli.mjs`, output in `docs/ux/screenshots/` |
| This document | `docs/UX-DESIGN-SYSTEM.md` |

---

## Appendix: what users notice compared with the old UI

| Area | Before | Now |
|---|---|---|
| Colours | MUI blue and default status colours | Petrol & Copper; explicit, accessible status colours; a real dark mode |
| Status | Mixed colours and wording per page | One `StatusChip`: colour, icon and word ("In progress", "Ready", "Failed") |
| Titles and logo | System fonts, text-only logo | Space Grotesk titles; the knowledge-graph "K" mark with `knecta` wordmark |
| Navigation | A drawer or sidebar on every width | A permanent rail on tablet and desktop (collapsible at ≥ 1200 px); a bottom bar on a phone |
| Phone navigation | Hamburger drawer | Four tabs: Home, Chats, Ontologies, More; More opens a sheet with the rest |
| Admin | Separate "Users" and "System Settings" items, tabbed pages | One **Administration** destination: a hub of cards; on desktop a console rail with "Back to Knecta" |
| Allowlist | A tab on `/admin/users` | A card at `/admin/settings/allowlist` |
| Settings | One tabbed page | A hub of cards (Profile, Appearance, AI model), each its own page, with search |
| Settings on a phone | Tabs | A list; the app bar shows the page title and a back arrow that goes up one level |
| Saving | Mixed alerts | A short snackbar ("Profile updated") or an error snackbar |
| System settings without write access | Editable-looking | Visible but read-only, with a note |
| Delete | Browser `confirm()` or custom dialogs | One confirm dialog ("Delete this connection?") with a verb button |
| Lists | Tables that overflowed on a phone | A table from 900 px, cards below; skeletons on first load; two kinds of empty state |
| Old links | `/admin`, `/admin/users`, `/settings#theme`, `/settings#profile` | Redirect to `/admin/settings`, `/admin/settings/users`, `/settings/appearance`, `/settings/profile` |
| CLI | Plain output | Banner, framed menus, tidy fields and tables, notices; colour off in pipes and with `NO_COLOR` |
