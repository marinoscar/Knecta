// =============================================================================
// The app shell (ported from the Hexactra Console's platform shell)
// =============================================================================
//
// Two navigation treatments, one per size class:
//
//   compact  (< sm)  ->  the bottom bar only. No drawer, no hamburger.
//   medium   (sm-lg) ->  a permanent collapsed rail (56px).
//   expanded (>= lg) ->  the same rail, expanded to 220px.
//
// The chrome is chosen by MOUNTING, not by rendering-then-hiding: exactly one
// navigation surface exists in the tree at any width, so a resize across `sm`
// swaps it rather than briefly showing two.
//
// THREE GATES ARE COUPLED AND MUST MOVE TOGETHER: `showRail` here, the bottom
// bar's mount below (its exact complement), and `<main>`'s `pb`, which clears
// the fixed bottom bar and so is only needed where it exists. Moving one alone
// renders two navigation surfaces, or none, in the gap.
// =============================================================================
import { Box, useMediaQuery, useTheme } from '@mui/material';
import { useState, type ReactNode } from 'react';
import { Outlet } from 'react-router-dom';

import { ShellImmersiveContext } from './immersive';
import { ShellMainVariantContext, type ShellMainVariant } from './mainVariant';
import { NAVIGATION, type ShellNavigation } from './navigation';
import { ShellAppBar } from './ShellAppBar';
import { ShellBottomNav } from './ShellBottomNav';
import { ShellNavigationRail } from './ShellNavigationRail';

export interface ShellLayoutProps {
  navigation?: ShellNavigation;
  /** The default treatment of `<main>`; a page's `useShellMainVariant` wins over it. */
  mainVariant?: ShellMainVariant;
  /** Rendered instead of the route's `<Outlet />` (tests, a standalone screen). */
  children?: ReactNode;
}

/** The app shell: the AppBar, the rail OR the bottom bar, and `<main>`. */
export function ShellLayout({ navigation = NAVIGATION, mainVariant: defaultVariant = 'padded', children }: ShellLayoutProps) {
  const theme = useTheme();
  // 600px, not 900px: Material 3's compact/medium boundary. A rail is the right
  // chrome from medium up, so tablets in portrait and phones in landscape get it.
  const showRail = useMediaQuery(theme.breakpoints.up('sm'));
  // `setState` is stable, so the context value never changes and never re-renders a page.
  const [requestedVariant, setRequestedVariant] = useState<ShellMainVariant | null>(null);
  const mainVariant = requestedVariant ?? defaultVariant;
  const fullBleed = mainVariant === 'full-bleed';
  // A full-screen view (the ontology graph) hides the chrome without unmounting it.
  const [immersive, setImmersive] = useState(false);
  const chrome = { display: immersive ? 'none' : 'contents' } as const;

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        // The shell is the ONLY owner of viewport height: pages must not nest
        // their own 100vh inside it. `100dvh` tracks mobile browser chrome.
        minHeight: '100vh',
        '@supports (min-height: 100dvh)': { minHeight: '100dvh' },
        backgroundColor: theme.palette.background.default,
      }}
    >
      <Box sx={chrome} data-testid="shell-chrome-top">
        <ShellAppBar navigation={navigation} />
      </Box>
      <Box sx={{ display: 'flex', flexGrow: 1, minWidth: 0 }}>
        {showRail && (
          <Box sx={chrome}>
            <ShellNavigationRail navigation={navigation} />
          </Box>
        )}
        <Box
          component="main"
          data-main-variant={mainVariant}
          sx={{
            flexGrow: 1,
            // Load-bearing: a flex item's `min-width` defaults to its min-content
            // width, so without this a wide table widens the whole shell.
            minWidth: 0,
            p: fullBleed ? 0 : 3,
            // Clears the fixed bottom bar, which only exists below `sm` (coupled gate).
            pb: { xs: 10, sm: 3 },
            ...(fullBleed ? { display: 'flex', flexDirection: 'column' } : {}),
          }}
        >
          <ShellMainVariantContext.Provider value={setRequestedVariant}>
            <ShellImmersiveContext.Provider value={setImmersive}>{children ?? <Outlet />}</ShellImmersiveContext.Provider>
          </ShellMainVariantContext.Provider>
        </Box>
      </Box>
      {!showRail && (
        <Box sx={chrome}>
          <ShellBottomNav navigation={navigation} />
        </Box>
      )}
    </Box>
  );
}
