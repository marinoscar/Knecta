# knecta brand

The mark, the wordmark and the color theme used by every knecta surface: the web app and the CLI. The full design system, including the UI kit and accessibility rules, is [docs/UX-DESIGN-SYSTEM.md](../UX-DESIGN-SYSTEM.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="knecta-banner-dark.png">
  <img src="knecta-banner.png" alt="knecta" width="100%">
</picture>

## The idea

knecta connects your databases and turns them into a graph you can ask. The **Graph K** mark draws that: the letter K built as a knowledge graph. Four petrol nodes sit on two edges that meet at a copper hub. Petrol is the structure. Copper marks the point where things connect.

Geometry, on a 120-unit grid: the edges are the path `M34 24V96M34 60L86 28M34 60L86 92` (stroke 10, round caps). The four nodes (r 11) are at (34,24), (34,96), (86,28) and (86,92). The copper hub (r 14) is at (34,60), the junction.

## Files

### Masters (SVG, edit these)

| File | Use |
|---|---|
| `knecta-mark.svg` | Mark on light backgrounds |
| `knecta-mark-dark.svg` | Mark on dark backgrounds |
| `knecta-mark-mono.svg` | One color (`currentColor`): themed icons, print |
| `knecta-app-icon.svg` | App icon: the white mark, copper hub, on a rounded petrol plate (rx 28): the 192 and 512 px app icons |
| `knecta-app-icon-small.svg` | Heavier strokes for 16 and 32 px. It is also the web favicon (`apps/web/public/favicon.svg`) |
| `knecta-icon-maskable.svg` | Full-bleed, mark inside the safe zone: icons that Android and Chrome crop (ready for a web app manifest; Knecta has none yet) |
| `knecta-icon-square.svg` | Full-bleed square: the iOS home-screen icon (iOS rounds it) |
| `knecta-lockup.svg`, `knecta-lockup-dark.svg` | Mark and wordmark side by side (wordmark as live text) |

### Exports (PNG, generated, use these anywhere)

| File | Size | Use |
|---|---|---|
| `knecta-banner.png`, `knecta-banner-dark.png` | 1600×440 | README header (light and dark) |
| `knecta-app-icon-512.png` | 512 | Quick preview |
| `png/knecta-app-icon-1024.png` | 1024 | Store listings, slides |
| `png/knecta-icon-maskable-1024.png` | 1024 | Platforms that mask the icon |
| `png/knecta-mark-512.png`, `png/knecta-mark-1024.png` | 512, 1024 | Mark on transparent, light backgrounds |
| `png/knecta-mark-dark-1024.png` | 1024 | Mark on transparent, dark backgrounds |
| `png/knecta-mark-black-1024.png`, `png/knecta-mark-white-1024.png` | 1024 | One-color mark |
| `png/knecta-lockup.png`, `png/knecta-lockup-dark.png` | 820×240 | Lockup on transparent, light and dark |
| `png/knecta-social-preview.png`, `png/knecta-social-preview-dark.png` | 1280×640 | GitHub social preview (Settings → General → Social preview) and link cards |

The web app's own icons are written to `apps/web/public/` (`favicon.svg`) and `apps/web/public/icons/` (`icon-192.png` 192, `icon-512.png` 512, `icon-maskable-512.png` 512, `apple-touch-icon.png` 180, `favicon-32.png` 32, and `maskable.svg`).

The SVG lockups set the wordmark as live text in Space Grotesk, which only renders where that font is installed. Use the PNG lockups elsewhere, or convert the text to outlines in a design tool.

## Regenerating icons

Every raster icon comes from these SVGs. After changing one, run:

```bash
xvfb-run -a node scripts/brand/render-icons.mjs   # needs Playwright with Chromium
```

It needs Playwright with Chromium and the web app's installed fonts (`npm ci` at the repo root). It writes the web app icons (`apps/web/public/icons/`), copies `favicon.svg` to `apps/web/public/`, and writes the PNG exports, the banners and the social previews above. Commit what it writes. Run it headful, never headless: on a machine without a desktop, use `xvfb-run -a`.

The CLI's Braille mark is generated separately:

```bash
node tools/app/scripts/render-brand-mark.mjs   # writes tools/app/src/utils/brand-mark.ts
```

If the mark's geometry changes, update both scripts (and the SVG masters).

The web app wires the icons in two places:

- `apps/web/src/components/navigation/BrandLogo.tsx` draws the logo in React, with its colors from the theme.
- `apps/web/index.html` links `favicon.svg`, `favicon-32.png` and `apple-touch-icon.png`, and sets `theme-color` to `#155e95` (light) and `#0b1220` (dark).

## Wordmark

- Always lowercase: **knecta**. Never "Knecta" or "KNECTA" in the logo.
- Space Grotesk Bold, tracking -0.02em.
- Prose may still capitalize the name at the start of a sentence, and screen readers get "Knecta" as the logo's accessible name.

## Color tokens

Petrol & Copper. Values are exact, from `apps/web/src/theme/brand.ts`.

| Token | Light | Dark | Use |
|---|---|---|---|
| Primary (petrol) | `#155e95` | `#6cb4e8` | Mark nodes and edges, primary buttons, links, selection |
| Primary, lighter | `#3d82b8` | `#9acff2` | Hover and tints |
| Primary, darker | `#0e4570` | `#3f93d0` | Pressed states |
| Accent (copper) | `#c2410c` | `#fb923c` | The hub, small highlights. Never a primary action |
| Accent, darker | `#9a3412` | `#ea7a1e` | Accent hover |
| Background | `#f5f7fa` | `#0b1220` | Page |
| Surface | `#ffffff` | `#141d2e` | Cards, panels |
| Text | `#101828` | `#e8edf5` | Body |
| Muted | `#556070` | `#a0aabb` | Secondary text, labels |
| Divider | `#e0e5ec` | `#253047` | Borders |
| Info | `#0369a1` | `#7dd3fc` | Status: in progress |
| Success | `#1e7a3c` | `#4ade80` | Status: done |
| Warning | `#a15c07` | `#fbbf24` | Status: partial |
| Error | `#c62828` | `#f87171` | Status: failed |

Contrast (measured, [UX-DESIGN-SYSTEM.md §2.3](../UX-DESIGN-SYSTEM.md#23-measured-contrast-wcag-2x)), light / dark:

| Pair | Light | Dark |
|---|---|---|
| Text on background | 16.5:1 | 15.9:1 |
| Muted text on surface | 6.4:1 | 7.2:1 |
| Muted text on background | 5.9:1 | 8.0:1 |
| Primary on surface (links) | 6.8:1 | 7.5:1 |
| Text on primary button | 6.8:1 | 8.3:1 |
| Text on accent button | 5.2:1 | 8.3:1 |

White on the light accent `#c2410c` measures 5.2:1, which passes AA (4.5:1) for text on an accent button. The design system does not give copper a text role, though: copper is for marks and dots (the hub, an occasional highlight), not for body text or primary actions. Every status color takes its contrast text at 5:1 or better in both modes.

Where the tokens live:

- Web app: `apps/web/src/theme/brand.ts` (`BRAND`), consumed by `apps/web/src/theme/index.ts`. Components never hard-code a color.
- CLI: `tools/app/src/utils/brand.ts`.
- Brand rendering: `SCHEMES` in `scripts/brand/render-icons.mjs` (banners, lockups and social previews).
- The SVG masters in this folder.

The full system (typography, shape, spacing, the page kit) is [docs/UX-DESIGN-SYSTEM.md](../UX-DESIGN-SYSTEM.md).

## Terminal (CLI)

The Knecta CLI (`app`) uses the dark-scheme tokens, which read well on the dark backgrounds most terminals have:
- primary `#6cb4e8` for headings and the banner, lighter `#9acff2` for info;
- accent `#fb923c`;
- the terminal's own green, yellow and red for status.

Color is truecolor (24-bit) where `COLORTERM` is `truecolor` or `24bit`, and the nearest of the 256 colors otherwise. It is off under `NO_COLOR` (non-empty), `--no-color`, `TERM=dumb` and non-TTY output. `FORCE_COLOR` (other than `0` or `false`) turns it on for a pipe, so screenshots and recordings can keep color.

- The tokens and the banner live in `tools/app/src/utils/brand.ts`. The Braille mark is `tools/app/src/utils/brand-mark.ts` (generated, see above).
- The banner is the Graph K in Unicode Braille beside the wordmark and the tagline. It is the full banner at 60 columns or more, the small mark beside the wordmark from 26 columns, and `◉ knecta` below that. `app --help` prints it too, as plain text when piped.
- Screenshot: [docs/ux/screenshots/cli-help.png](../ux/screenshots/cli-help.png). More are in [docs/ux/screenshots/](../ux/screenshots/).

## Typography

- **Space Grotesk** (700): the wordmark and page titles.
- **Inter** (400, 500, 600): everything else.

See [UX-DESIGN-SYSTEM.md §3](../UX-DESIGN-SYSTEM.md#3-typography-shape-spacing-elevation-motion).

## Usage rules

- Keep clear space around the mark of at least the hub's diameter.
- Do not rotate the mark, move the hub off the junction, color the hub the same as the lines in full color, or put the mark on a busy photo.
- Below 24 px, use the small app icon or the mono mark.
