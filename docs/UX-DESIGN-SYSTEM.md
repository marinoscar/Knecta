# Knecta UX Design System

**Status:** adopted · **Palette:** Petrol & Copper · **Reference implementation:** `marinoscar/knecta`, branch `claude/admiring-hawking-l3uedi`, `apps/web/src/{theme,ui,components/shell}`

This document is the single specification for how Knecta looks and behaves. It is written so a team or coding agent can apply it to **another Knecta codebase** without access to this one: every token, rule and component contract is here. Where code is shown, it is copy-paste ready for React 18 + MUI 5.

---

## 1. How to use this document

| You are… | Read |
|---|---|
| Applying the design to another repo | §2, then §13 (implementation plan), then the sections each story points to |
| Building a new page | §9 (page kit), §10 (page patterns), §12 (wording) |
| Choosing a colour | §3. Never pick a hex in a component |
| Reviewing a PR | §14 (checklist) |

**Lineage.** The structure (theme base, app shell, page kit, responsive rules) is ported from the Hexactra Console, so both products behave the same. The colours are Knecta's own (Petrol & Copper), so the two products are not confused.

---

## 2. Principles

1. **One source of colour.** Every colour comes from the MUI theme, which comes from one `BRAND` constant. Components never hard-code a hex. Exceptions: third-party brand marks (Google/Microsoft sign-in buttons) and the code-block syntax theme.
2. **Colour is never the only signal.** Status chips always carry an icon and a word.
3. **One navigation surface at any width.** A rail from 600 px up, a bottom bar below. Never both, never neither.
4. **The shell owns the viewport.** Pages never set `100vh` themselves, except full-bleed pages through the documented formula (§8.6).
5. **Pages compose the kit.** A page is `PageContainer` → `PageHeader` → content. No page re-implements a header, empty state, error banner or confirmation.
6. **Every destructive action asks once**, through `useConfirm()`.
7. **Works on a phone.** Every page is checked at 360, 390, 768, 900, 1024 and 1440 px. Touch targets are at least 44 px below `sm`.
8. **WCAG AA.** Text contrast ≥ 4.5:1 in both modes. All pairs below are measured.

---

## 3. Colour: Petrol & Copper

### 3.1 Why these colours

- **Petrol blue (primary):** the trust colour of enterprise data platforms, deepened so it doesn't look generic. Used for the main action, the active navigation item, links and focus rings.
- **Copper (accent):** warm and physical, a nod to the assets, pipelines and operational data Knecta connects to. Used sparingly: the logo's hub, highlights, secondary emphasis.
- **Cool neutral ground:** a slightly blue grey, so cards (white / deep navy) lift off the page without heavy shadows.

### 3.2 Tokens

| Role | Token | Light | Dark | MUI palette key |
|---|---|---|---|---|
| Primary | `primary` | `#155e95` | `#6cb4e8` | `primary.main` |
| Primary, lighter | `primaryLight` | `#3d82b8` | `#9acff2` | `primary.light` |
| Primary, darker | `primaryDark` | `#0e4570` | `#3f93d0` | `primary.dark` |
| Text on primary | n/a | `#ffffff` | `#0b1220` | `primary.contrastText` |
| Accent | `accent` | `#c2410c` | `#fb923c` | `secondary.main` |
| Accent, darker | `accentDark` | `#9a3412` | `#ea7a1e` | `secondary.dark` |
| Text on accent | n/a | `#ffffff` | `#0b1220` | `secondary.contrastText` |
| Page background | `background` | `#f5f7fa` | `#0b1220` | `background.default` |
| Surface (cards, bars, rail) | `surface` | `#ffffff` | `#141d2e` | `background.paper` |
| Text | `text` | `#101828` | `#e8edf5` | `text.primary` |
| Secondary text | `muted` | `#556070` | `#a0aabb` | `text.secondary` |
| Hairlines, borders | `divider` | `#e0e5ec` | `#253047` | `divider` |
| Status: in progress | `info` | `#0369a1` | `#7dd3fc` | `info.main` |
| Status: done | `success` | `#1e7a3c` | `#4ade80` | `success.main` |
| Status: partial | `warning` | `#a15c07` | `#fbbf24` | `warning.main` |
| Status: failed | `error` | `#c62828` | `#f87171` | `error.main` |
| Text on any status | n/a | `#ffffff` | `#0b1220` | `*.contrastText` |

### 3.3 Measured contrast (WCAG 2.x)

| Pair | Light | Dark |
|---|---|---|
| Text on background | 16.5:1 | 15.9:1 |
| Secondary text on surface | 6.4:1 | 7.2:1 |
| Primary on surface (links, outlined buttons) | 6.9:1 | 7.5:1 |
| Text on primary button | 6.9:1 | 8.3:1 |
| Text on accent button | 5.2:1 | 8.3:1 |
| Text on info / success / warning / error chip | 5.9 / 5.4 / 5.2 / 5.6 :1 | 11.2 / 10.7 / 11.2 / 6.8 :1 |

> MUI's default `info` (#0288d1) and `warning` (#ed6c02) fail AA with white text. That is why the status colours are set explicitly. Don't remove them.

### 3.4 Usage rules

- **Primary** = the one main action per page (contained button), the active rail and bottom-bar item, links, focus outlines, selected states.
- **Accent (copper)** = brand moments only: the logo hub, an occasional highlight, a secondary emphasis chip. **Copper never means "warning" or "error"**: those have their own colours. Never use copper for a primary action.
- **Status colours** only through `StatusChip` or `Alert`, never as decoration.
- **Tints** (selected rows, soft chips, hover): derive with MUI `alpha(theme.palette.primary.main, 0.08–0.18)`. Never introduce a new hex.
- **Dark mode** is a first-class mode, not an inversion: every token has a dark value chosen for contrast. Test both.

---

## 4. Typography

| Use | Face | Weight | Notes |
|---|---|---|---|
| Body, UI, tables | **Inter** | 400 / 500 / 600 | MUI default `fontFamily` |
| `h1`–`h4` (page titles, hero numbers) | **Space Grotesk** | 700 | letter-spacing `-0.01em` |
| `h5`, `h6` (card and section titles) | Inter | 600 | |
| Wordmark "knecta" | Space Grotesk | 700 | lowercase, `-0.02em`, 1.3rem |
| Code, YAML, SQL | system monospace | 400 | |

- Fonts are **self-hosted** (`@fontsource/inter`, `@fontsource/space-grotesk`), no Google Fonts call at runtime, so a strict CSP (`font-src 'self'`) works.
- Page title: `h4` rendered as `<h1>`, `1.625rem` on phone, `2.125rem` from `sm`. Card titles: `h6` rendered as `<h2>` (the document outline stays correct).
- Buttons: sentence case, no uppercase, weight 500.

---

## 5. Shape, spacing, elevation

| Property | Value |
|---|---|
| Base radius | 8 px (`shape.borderRadius`) |
| Chips | MUI default (pill) |
| Bottom sheet | 16 px top corners |
| Spacing unit | 8 px (MUI). Page sections: `spacing={{ xs: 2, sm: 3 }}` |
| Cards | `variant="outlined"` by default; theme shadow `0 2px 8px rgba(0,0,0,.1)` light / `.3` dark |
| App bar | flat, `elevation 0`, 1 px bottom border in `divider` |
| Phone bottom bar | `Paper elevation={3}` |

No gradients or left-border "accent" cards. The one sanctioned wash is the Home hero: a faint diagonal `alpha(primary, ~0.08)` → `alpha(secondary, ~0.06)` on an outlined card.

---

## 6. Theme implementation (copy-paste)

### 6.1 Dependencies

```bash
npm install -w apps/web @fontsource/inter@^5 @fontsource/space-grotesk@^5
```

`src/main.tsx`, at the top:

```ts
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/space-grotesk/700.css';
```

### 6.2 `src/theme/brand.ts`

```ts
export const BRAND = {
  light: {
    primary: '#155e95', primaryLight: '#3d82b8', primaryDark: '#0e4570',
    accent: '#c2410c', accentDark: '#9a3412',
    background: '#f5f7fa', surface: '#ffffff',
    text: '#101828', muted: '#556070', divider: '#e0e5ec',
    info: '#0369a1', success: '#1e7a3c', warning: '#a15c07', error: '#c62828',
  },
  dark: {
    primary: '#6cb4e8', primaryLight: '#9acff2', primaryDark: '#3f93d0',
    accent: '#fb923c', accentDark: '#ea7a1e',
    background: '#0b1220', surface: '#141d2e',
    text: '#e8edf5', muted: '#a0aabb', divider: '#253047',
    info: '#7dd3fc', success: '#4ade80', warning: '#fbbf24', error: '#f87171',
  },
} as const;

/** Wordmark and heading face; body text stays Inter. */
export const DISPLAY_FONT = '"Space Grotesk", "Inter", "Helvetica Neue", Arial, sans-serif';
```

### 6.3 `src/theme/index.ts`

```ts
import { createTheme } from '@mui/material/styles';
import type { Components, Theme, ThemeOptions } from '@mui/material/styles';
import { BRAND, DISPLAY_FONT } from './brand';

export { BRAND, DISPLAY_FONT } from './brand';
type Mode = 'light' | 'dark';

const BASE_THEME: ThemeOptions = {
  typography: {
    fontFamily: '"Inter", "Roboto", "Helvetica", "Arial", sans-serif',
    h1: { fontWeight: 600 }, h2: { fontWeight: 600 }, h3: { fontWeight: 600 },
    h4: { fontWeight: 600 }, h5: { fontWeight: 600 }, h6: { fontWeight: 600 },
  },
  shape: { borderRadius: 8 },
};

function componentOverrides(mode: Mode): Components<Theme> {
  return {
    MuiButton: { styleOverrides: { root: { textTransform: 'none', fontWeight: 500 } } },
    MuiCard: { styleOverrides: { root: { boxShadow: mode === 'light' ? '0 2px 8px rgba(0,0,0,0.1)' : '0 2px 8px rgba(0,0,0,0.3)' } } },
    MuiAppBar: { styleOverrides: { root: { boxShadow: 'none', borderBottom: '1px solid' } } },
  };
}

function brandLayer(theme: Theme): Theme {
  const heading = { fontFamily: DISPLAY_FONT, fontWeight: 700, letterSpacing: '-0.01em' };
  return createTheme(theme, {
    typography: { h1: heading, h2: heading, h3: heading, h4: heading },
    components: {
      MuiAppBar: {
        styleOverrides: {
          root: {
            borderBottomColor: theme.palette.divider,
            // The bar is a 64 px toolbar plus a 1 px border; give the pixel back so the
            // rail (sticky at 64 px, `100dvh - 64px` tall) never makes the page scroll by 1 px.
            [theme.breakpoints.up('sm')]: { '& > .MuiToolbar-root': { minHeight: 63 } },
          },
        },
      },
    },
  });
}

function knectaTheme(mode: Mode): Theme {
  const t = BRAND[mode];
  const onColour = mode === 'light' ? '#ffffff' : t.background;
  return brandLayer(createTheme({
    ...BASE_THEME,
    palette: {
      mode,
      primary: { main: t.primary, light: t.primaryLight, dark: t.primaryDark, contrastText: onColour },
      secondary: { main: t.accent, dark: t.accentDark, contrastText: onColour },
      background: { default: t.background, paper: t.surface },
      text: { primary: t.text, secondary: t.muted },
      divider: t.divider,
      info: { main: t.info, contrastText: onColour },
      success: { main: t.success, contrastText: onColour },
      warning: { main: t.warning, contrastText: onColour },
      error: { main: t.error, contrastText: onColour },
    },
    components: componentOverrides(mode),
  }));
}

export const lightTheme = knectaTheme('light');
export const darkTheme = knectaTheme('dark');
export type ThemeMode = 'light' | 'dark' | 'system';
```

Theme mode: `light | dark | system`, stored in `localStorage` (`theme_mode`), `system` follows `prefers-color-scheme`. The app bar has a toggle; the Settings page has the three-way choice.

---

## 7. Brand mark

- **Mark:** a "K" drawn as a small knowledge graph. A vertical spine and two branches (`M34 24V96 M34 60L86 28 M34 60L86 92` on a 120-unit grid, stroke 10, round caps), four leaf nodes (r 11) in **primary**, and the hub at (34, 60), r 14, in **copper**.
- **Wordmark:** lowercase `knecta`, Space Grotesk 700, `text.primary`.
- **Lockup:** mark 28 px + 8 px gap + wordmark. The lockup is `role="img" aria-label="Knecta"`; inside the app bar it sits in a button named "Knecta home".
- The mark reads its colours from the theme, so it follows light/dark automatically.

---

## 8. App shell

### 8.1 Anatomy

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

### 8.2 Breakpoints: the coupled gates

| Width | Navigation | Rail |
|---|---|---|
| < 600 px (`xs`) | Bottom bar | none |
| 600–1199 px (`sm`, `md`) | Rail | collapsed, 56 px, icon over 0.625 rem caption, tooltip |
| ≥ 1200 px (`lg`) | Rail | expanded, 220 px, labelled rows, collapse toggle (saved in `localStorage` `knecta.railCollapsed`) |

These gates move **together**: the rail mounts at `up('sm')`, the bottom bar at `down('sm')` (the exact complement), and `<main>`'s bottom padding clears the bar only `down('sm')`. Change one and you must change all three. The navigation surface is chosen by **mounting**, not by CSS hiding.

### 8.3 Navigation table

All surfaces (rail, bottom bar, More sheet, user menu) draw from one declarative table; active state comes from `resolveActiveDestination(pathname)` (longest matching route prefix; `/` matches only itself).

| Key | Label | Compact | Icon (MUI) | Path | Visible when |
|---|---|---|---|---|---|
| home | Home | Home | `DashboardOutlined` | `/` | always |
| agent | Data Agent | Agent | `ChatBubbleOutline` | `/agent` | `data_agent:read` |
| connections | Connections | Connections | `StorageOutlined` | `/connections` | always |
| semantic-models | Semantic Models | Models | `AccountTreeOutlined` | `/semantic-models` | `semantic_models:read` |
| ontologies | Ontologies | Ontologies | `HubOutlined` | `/ontologies` | `ontologies:read` |
| data-imports | Data Import | Import | `FileUploadOutlined` | `/data-imports` | `data_imports:read` |
| settings | Settings | Settings | `SettingsOutlined` | `/settings` | always |
| users *(pinned)* | Users | Users | `PeopleOutline` | `/admin/users` | admin |
| system *(pinned)* | System Settings | System | `AdminPanelSettingsOutlined` | `/admin/settings` | admin |

- **Pinned** items sit at the foot of the rail under a divider and come last on the phone.
- **Phone bar:** at most 4 tabs: Home, Agent, Models, **More**. More opens a bottom sheet (rounded 16 px, max 70 vh) with the rest, in table order. With 4 or fewer visible destinations there is no More tab.
- **User menu** (avatar, 32 px): name and email header, every visible destination except Home, divider, Logout.

### 8.4 Rail details

- Surface background, 1 px right border in `divider`, sticky at `top: 64`, height `calc(100dvh - 64px)`, scrolls internally.
- Row: `borderRadius: 1`, selected row = MUI `selected` + primary-coloured icon and caption; others `text.secondary`.
- Focus-visible: 2 px primary outline, offset −2.
- Width transition `shorter`, disabled under `prefers-reduced-motion`.

### 8.5 App bar details

Sticky, `color="default"`, surface background, no shadow, divider hairline. Left: logo button. Right: theme toggle (`Brightness4` / `Brightness7`, `aria-label="toggle theme"`), user menu. No hamburger: the rail is always there from `sm` up.

### 8.6 Main variants

| Variant | When | Behaviour |
|---|---|---|
| `padded` (default) | every ordinary page | `<main>` pads 24 px |
| `full-bleed` | chat (Data Agent), canvases | page calls `useShellMainVariant('full-bleed')`; `<main>` drops side/top padding and becomes a flex column |

A full-bleed page fills the window exactly and only its inner region scrolls:

```ts
height: {
  xs: `calc(100dvh - ${PHONE_APP_BAR}px - ${BOTTOM_BAR_HEIGHT}px - ${SAFE_AREA_BOTTOM})`, // PHONE_APP_BAR = toolbar 56 + 1 px border
  sm: `calc(100dvh - ${APP_BAR_HEIGHT}px)`,                                               // 64
},
minHeight: 0, overflow: 'hidden', mb: -3, // take back <main>'s bottom padding
```

Take every offset from `ui/bottomBar.ts` (`APP_BAR_HEIGHT = 64`, `BOTTOM_BAR_HEIGHT = 56`, `SAFE_AREA_BOTTOM = env(safe-area-inset-bottom, 0px)`, `aboveBottomBar(gap)`); no magic numbers in pages.

---

## 9. Page kit (`src/ui`)

Import everything from `src/ui/index.ts`. Each component below lists its contract and rules.

### 9.1 `PageContainer`

`{ width?: 'narrow' | 'default' | 'wide'; children }` maps to MUI Container `sm | md | lg`, `disableGutters`, vertical padding `{ xs: 2, sm: 3, md: 4 }`.

- `narrow`: forms, settings. `default`: wizards, detail pages with text. `wide`: lists, dashboards, admin tables.
- Never add side gutters: the shell already pads 24 px.

### 9.2 `PageHeader` and `PageAction`

```ts
interface PageAction { key: string; label: string; Icon?: ElementType; onClick?: () => void; to?: string;
  color?: 'primary'|'secondary'|'inherit'|'error'|'warning'|'success'|'info'; disabled?: boolean; hidden?: boolean }
interface PageHeaderProps { title: ReactNode; subtitle?: ReactNode; back?: { to: string; label: string };
  actions?: PageAction[]; primary?: PageAction; variant?: 'h4'|'h5'|'h6'; children?: ReactNode }
```

- The page's `<h1>`. The title wraps, never truncates.
- `back`: a "← Label" link above the title to the parent page (a real link, not `navigate(-1)`).
- `primary`: one contained button. On a phone: an icon button beside the title if the label is ≤ 12 characters and has an icon, otherwise a full-width button under the header (44 px).
- `actions`: outlined buttons from `sm` up; on a phone they collapse into one "More" (⋮) menu. Destructive actions use `color: 'error'`.
- `hidden: true` for an action the viewer has no permission for. Don't render a disabled button that can never be enabled.
- `children`: status chips or meta line under the title.

### 9.3 `ResponsiveList`

```ts
interface Column<T> { key: string; header: ReactNode; render: (item: T) => ReactNode;
  hideBelow?: 'lg'|'xl'; align?: 'left'|'right'|'center'; width?: number|string; grow?: boolean }
interface ResponsiveListProps<T> { items: readonly T[]; columns: Column<T>[]; renderCard: (item: T) => ReactNode;
  getKey: (item: T) => string; onRowClick?: (item: T) => void; selection?: ListSelection; footer?: ReactNode;
  'aria-label'?: string; getLabel?: (item: T) => string; windowAfter?: number }
```

- A table from `md` (900 px) up; a stack of cards below. **Every list page uses it.**
- Low-value columns (Last tested, Updated, Created) get `hideBelow: 'lg'`; their values still appear on the card.
- Rows are keyboard-openable (Enter) when `onRowClick` is set.
- Pagination (`TablePagination`) goes in `footer`.

### 9.4 `StatusChip`

`{ status: string; size?: 'small' | 'medium' }`. One table maps every backend status to a tone, a colour and an icon; the label is the humanised status ("in_progress" → "In progress").

| Tone | Statuses | Colour | Icon |
|---|---|---|---|
| Draft | draft | default | `EditNote` |
| Waiting | pending, queued | default | `HourglassEmpty` |
| Live | planning, running, in_progress, generating, executing, creating, importing, parsing, converting, uploading, connecting | **info** | `Autorenew` |
| Done | completed, complete, succeeded, ready | success | `CheckCircleOutlined` |
| Partial | partial | warning | `WarningAmber` |
| Failed | failed, error | error | `ErrorOutlined` |
| Stopped | cancelled | default | `Block` |
| Unknown | anything else | default, raw text | none |

Never colour a status any other way. A new backend status is added to this table, not styled locally.

### 9.5 `EmptyState`

`{ Icon?; title: string; body?: ReactNode; action?: PageAction }`, centred, `role="status"`, 48 px icon at 70% opacity.

- Two kinds per list: **nothing yet** (with the create action) and **no matches** (with "Clear filters").
- Show it only after the first load finishes, so an empty list never flashes.

### 9.6 `ErrorBanner`

`{ error: string | null; onRetry?; onClose? }`: an error `Alert` with `role="alert"` and an optional Retry. Renders nothing for `null`. Every failed load or mutation uses it; no raw `Alert`s in pages.

### 9.7 `ListSkeleton` / `CardSkeleton`

`{ rows?: number }` (default 3). `role="status" aria-label="Loading" aria-busy="true"`.

- **First load only.** Later refetches keep the content visible and dim it (`opacity: 0.6`) or show a thin `LinearProgress`. Never blank a loaded list.
- Spinners are only for full-screen auth transitions (login callback).

### 9.8 `useConfirm` / `ConfirmProvider`

```ts
const confirm = useConfirm();
if (await confirm({ title: 'Delete this connection?', body: 'Models built on it stop syncing.',
                    confirmLabel: 'Delete', destructive: true })) await remove(id);
```

- `ConfirmProvider` is mounted once around the authenticated routes. Tests wrap renders in it.
- `destructive`: error-coloured confirm button and initial focus on Cancel. `requireText`: the user must type a word ("delete") first. Use it for irreversible bulk actions.
- On a phone, buttons stack full width; the dialog goes full-screen only if its body doesn't fit.
- Never use `window.confirm` or a hand-built delete dialog.

### 9.9 `useBreakpoint`

`{ isPhone (< 600), isTablet (600–899), isDesktop (≥ 900) }`, from theme breakpoints, never the user agent.

### 9.10 `AuthCard` (`components/auth`)

`{ title?; subtitle?; maxWidth? = 420; children }`: centred card on `background.default` with the logo on top and an `h4` title. Used by Login, Auth callback and Device activation. Provider sign-in buttons keep their own brand colours.

---

## 10. Page patterns

### 10.1 List page (Connections, Semantic models, Ontologies, Data imports)

```
PageContainer wide
  PageHeader  title · one-line subtitle · primary "New <thing>" (hidden without write permission)
  Filter row  search + selects; stacks on phone
  ErrorBanner (Retry)
  ListSkeleton  first load
  ResponsiveList  StatusChip column · row click opens detail · pagination in footer
  EmptyState  "nothing yet" (create action) | "no matches" (Clear filters)
```

Row actions (test, edit, delete) are icon buttons with `aria-label="Delete connection {name}"` and a tooltip; delete goes through `useConfirm`.

### 10.2 Detail page (Semantic model, Ontology, Data import)

`PageContainer wide` (or none for a canvas such as the ontology graph) → `PageHeader` with `back`, title, description as subtitle, `StatusChip` (+ meta chips) as children, `primary` = the main verb (e.g. "Run import"), `actions` = Export, **Delete** (`color: 'error'`, permission-gated, confirmed, then navigate to the list). Loading: `CardSkeleton`. Not found: `ErrorBanner` with Retry. Tabs: `variant="scrollable" allowScrollButtonsMobile`.

### 10.3 Wizard (New semantic model, New data import)

`PageContainer default`, `PageHeader` with `back`. Stepper horizontal from `sm`, vertical or `alternativeLabel` on phone. Step buttons: Back (text) + Next (contained); on phone stacked full width, 44 px, main action on top.

### 10.4 Settings and admin

User settings: `PageContainer narrow`, outlined section cards with `h6`-as-`h2` titles. System settings, user management: `PageContainer wide`, scrollable tabs, outlined `Paper`. Destructive admin actions (remove allowlist email, delete LLM provider) confirm.

### 10.5 Chat (Data Agent): full-bleed

`useShellMainVariant('full-bleed')`, window-filling height (§8.6). Left: conversation list styled as a rail panel (surface, right divider, own scroll, `<nav aria-label="Conversations">`). Right: thread scrolls; composer pinned below it (`flex: none`, never absolutely positioned over the thread). Errors in a collapsing `ErrorBanner` strip.

### 10.6 Home

`PageContainer wide`; `PageHeader` title = greeting by time of day + first name; sections in a `Stack spacing={{ xs: 2, sm: 3 }}`; all cards outlined with `h6`-as-`h2` titles; pipeline strip of four steps (Connect → Model → Ontology → Ask), 2 columns below `md`, 4 from `md`.

---

## 11. Motion and states

- Transitions: MUI defaults; none longer than `shorter` for layout. Respect `prefers-reduced-motion`.
- Hover: MUI defaults; no lift or scale on cards. A clickable card may tint its border to primary on hover.
- Focus: always visible (MUI focus ring or 2 px primary outline).
- Disabled: MUI defaults; prefer hiding over disabling when the user can never enable it.

---

## 12. Wording

| Rule | Example |
|---|---|
| Sentence case everywhere | "New semantic model", not "New Semantic Model" |
| Create buttons: "New &lt;thing&gt;" | "New connection", "New ontology" |
| Confirm titles are questions | "Delete this connection?" |
| Confirm button repeats the verb | "Delete", "Remove", not "OK" |
| Status labels: humanised, capitalised | "In progress", "Ready", "Failed" |
| Empty states say what to do | "No connections yet. Add one to start modelling." |
| Errors say what failed, then offer Retry | "Couldn't load connections." [Retry] |

---

## 13. Implementation plan for another Knecta repo

**Epic: Adopt the Knecta UX Design System (Petrol & Copper).** Each story fits one agent run. Do them in order; after each, typecheck and the full test suite must pass.

**Assumptions:** React 18, MUI 5, react-router 6, Vitest + RTL (the same stack as this repo). On MUI 6+, swap `PaperProps` and `primaryTypographyProps` for `slotProps` equivalents.

### Story 1: Theme and fonts
- **Do:** §6 verbatim (`brand.ts`, `theme/index.ts`, font imports). Keep existing exports (`lightTheme`, `darkTheme`, `ThemeMode`) so the theme context keeps working.
- **Accept:** app renders in both modes with Petrol & Copper; headings in Space Grotesk; no hex left in `theme/` outside `brand.ts`; tests green.

### Story 2: Page kit
- **Do:** create `src/ui/` with §9.1–9.9 and an `index.ts` barrel. Mount `ConfirmProvider` around authenticated routes; add it to the shared test render wrapper.
- **Accept:** unit tests: PageHeader collapses secondary actions into "More" at 390 px; `useConfirm` resolves `true` on confirm and `false` on Cancel/Escape; StatusChip renders an unknown status as a plain chip; ResponsiveList renders cards below 900 px.

### Story 3: App shell
- **Do:** §8: navigation table, `ShellLayout`, `ShellAppBar`, `ShellNavigationRail`, `ShellBottomNav` (+ More sheet), `ShellUserMenu`, `useShellMainVariant`, `resolveActiveDestination`. Replace the old layout and drawer; routes unchanged. Brand mark per §7.
- **Accept:** at 1440 px expanded rail, at 768 px collapsed rail, at 390 px bottom bar (never two surfaces); permission and admin gating; active item correct on nested routes; collapse persists; no page scrolls by 1 px.

### Story 4: List pages
- **Do:** §10.1 for every list page.
- **Accept:** skeleton on first load only; both empty states; deletes confirm; cards at 390 px; no page-level `Container`/`py`.

### Story 5: Detail pages and wizards
- **Do:** §10.2 and §10.3.
- **Accept:** back links are real links; delete confirms and returns to the list; wizard buttons stack at 390 px.

### Story 6: Full-bleed chat and canvas
- **Do:** §10.5 and the ontology graph canvas.
- **Accept:** at 390, 768 and 1440 px the window never scrolls on the chat page; only the thread scrolls; the composer stays visible.

### Story 7: Settings, admin, auth, Home
- **Do:** §10.4, §9.10, §10.6. Replace every `window.confirm` and ad-hoc dialog.
- **Accept:** `grep -rn "window.confirm" src` is empty; auth pages show the logo card.

### Story 8: Sweep
- **Do:** grep for hard-coded colours (`#[0-9a-f]{6}`, `rgb(`) outside `theme/`, OAuth buttons and the code-block theme; replace with theme tokens. Check every page at 360/390/768/900/1024/1440 px in both modes.
- **Accept:** §14 checklist passes.

**Agent prompt template (per story):**
> Apply Story N of `docs/UX-DESIGN-SYSTEM.md` to this repo. Follow the referenced sections exactly; do not invent colours, spacing or components. Keep existing behaviour, routes, API calls and test ids. Update tests broken by intentional UI changes and add the tests in the story's acceptance criteria. Finish with typecheck and the full test suite green, and report the exact result lines.

---

## 14. Review checklist (Definition of Done for UI work)

- [ ] No hex or `rgb()` in components; colours from the theme (or `alpha()` of a theme colour)
- [ ] Page = `PageContainer` → `PageHeader` → content; no own gutters or `100vh`
- [ ] Lists use `ResponsiveList`; statuses use `StatusChip`
- [ ] First-load skeleton, empty state(s), `ErrorBanner` with Retry
- [ ] Every destructive action confirms via `useConfirm`
- [ ] Icon-only buttons have `aria-label`; one `<h1>` per page; card titles are `<h2>`
- [ ] Touch targets ≥ 44 px below 600 px
- [ ] Checked at 360 / 390 / 768 / 900 / 1024 / 1440 px, light and dark
- [ ] Text contrast ≥ 4.5:1 (use the token pairs in §3.3)
- [ ] Copy follows §12
- [ ] Typecheck and full test suite green

---

## 15. File map (reference implementation)

| Area | Files |
|---|---|
| Tokens, theme | `apps/web/src/theme/brand.ts`, `apps/web/src/theme/index.ts` |
| Fonts | `apps/web/src/main.tsx`, `apps/web/package.json` |
| Brand | `apps/web/src/components/navigation/BrandLogo.tsx` |
| Shell | `apps/web/src/components/shell/*` |
| Page kit | `apps/web/src/ui/*` |
| Auth frame | `apps/web/src/components/auth/AuthCard.tsx` |
| Tests | `apps/web/src/__tests__/components/shell/*`, `apps/web/src/__tests__/ui/*`, `apps/web/src/__tests__/utils/viewport.ts` (`mockViewportWidth`) |
