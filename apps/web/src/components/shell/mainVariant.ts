// =============================================================================
// The shell's `<main>` variant
// =============================================================================
//
// `ShellLayout` pads `<main>`. A chat, a graph canvas or a full-screen viewer
// wants none: it renders edge to edge. Such a page asks for it with
// `useShellMainVariant('full-bleed')`, so the layout stays mounted (rail and
// AppBar keep their state) and only `<main>`'s treatment changes while the page
// is mounted.
//
// NOT A BREAKPOINT GATE: the bottom padding that clears the phone bar applies
// in both variants, so a full-bleed page on a phone still clears the bar.
// =============================================================================
import { createContext, useContext, useEffect } from 'react';

export type ShellMainVariant = 'padded' | 'full-bleed';

/** Sets the variant; `null` returns to the layout's default. */
export type ShellMainVariantSetter = (variant: ShellMainVariant | null) => void;

/** Carries the setter from `ShellLayout` to the page. Absent (outside the shell, a test) means the hook is a no-op. */
export const ShellMainVariantContext = createContext<ShellMainVariantSetter | null>(null);

/**
 * Asks the enclosing `ShellLayout` to draw `<main>` as `variant` while the
 * calling component is mounted, and resets it on unmount. Outside a
 * `ShellLayout` it does nothing. One caller at a time; the last mounted wins.
 */
export function useShellMainVariant(variant: ShellMainVariant): void {
  const setVariant = useContext(ShellMainVariantContext);
  useEffect(() => {
    if (setVariant === null) return undefined;
    setVariant(variant);
    return () => setVariant(null);
  }, [setVariant, variant]);
}
