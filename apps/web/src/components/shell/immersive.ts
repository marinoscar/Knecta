// =============================================================================
// Immersive mode: the shell's chrome hidden
// =============================================================================
//
// A full-screen view (the ontology graph, #467) asks the shell to hide its top
// bar, navigation rail and bottom bar while it is on. The chrome is hidden, not
// unmounted, so the rail and the user menu keep their state, and coming back
// is instant. Outside a `ShellLayout` (tests, a standalone screen) the hook
// does nothing.
// =============================================================================
import { createContext, useContext, useEffect } from 'react';

export type ShellImmersiveSetter = (immersive: boolean) => void;

export const ShellImmersiveContext = createContext<ShellImmersiveSetter | null>(null);

/** Hides the shell's chrome while `immersive` is true and the caller is mounted. */
export function useShellImmersive(immersive: boolean): void {
  const setImmersive = useContext(ShellImmersiveContext);
  useEffect(() => {
    if (setImmersive === null || !immersive) return undefined;
    setImmersive(true);
    return () => setImmersive(false);
  }, [setImmersive, immersive]);
}
