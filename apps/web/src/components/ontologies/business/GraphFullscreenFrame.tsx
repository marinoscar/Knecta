/**
 * The wrapper around the Graph tab that can cover the window (#467).
 *
 * Off, it is a plain box that fills its parent. On, it is fixed over the
 * window above the page, with the app shell hidden (`useShellImmersive`), a
 * band at the top where the floating toolbar is drawn and a corner at the
 * bottom right for the zoom group. The graph panel inside never remounts, so
 * the view, entry, concept, query and camera are kept both ways.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, useTheme } from '@mui/material';
import { useShellImmersive } from '../../shell/immersive';
import { useBreakpoint } from '../../../ui';
import { CONCEPT_DRAWER_WIDTH } from './ConceptDrawer';
import {
  GraphFullscreenContext,
  useFullscreenAutoHide,
  useGraphFullscreen,
  useHolds,
  useIdle,
} from './graphFullscreen';
import type { GraphFullscreenContextValue } from './graphFullscreen';

export interface GraphFullscreenFrameProps {
  ontologyName?: string;
  /** The concept drawer is open: the floating tools keep clear of it. */
  drawerOpen: boolean;
  /** Told when full screen starts or ends (the page hides its header and tabs). */
  onActiveChange?: (active: boolean) => void;
  children: ReactNode;
}

/** Space between the window's edge and the floating tools. */
const EDGE = 12;

export function GraphFullscreenFrame({ ontologyName, drawerOpen, onActiveChange, children }: GraphFullscreenFrameProps) {
  const theme = useTheme();
  const { isPhone } = useBreakpoint();
  const controls = useGraphFullscreen();
  const { active } = controls;
  const [autoHide, setAutoHide] = useFullscreenAutoHide();
  const [held, setHold] = useHolds();
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null);
  const [zoomSlot, setZoomSlot] = useState<HTMLElement | null>(null);
  const [folded, wake] = useIdle(root, active && autoHide && !held && !drawerOpen);

  useShellImmersive(active);
  const onActiveChangeRef = useRef(onActiveChange);
  onActiveChangeRef.current = onActiveChange;
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current === active) return;
    reported.current = active;
    onActiveChangeRef.current?.(active);
  }, [active]);

  // The drawer covers the right edge from `sm` up; on a phone it is a bottom sheet.
  const shift = active && drawerOpen && !isPhone ? CONCEPT_DRAWER_WIDTH : 0;

  const value = useMemo<GraphFullscreenContextValue>(
    () => ({ ...controls, ontologyName, autoHide, setAutoHide, drawerOpen, folded, wake, setHold, toolbarSlot, zoomSlot, rightInset: shift }),
    [controls, ontologyName, autoHide, setAutoHide, drawerOpen, folded, wake, setHold, toolbarSlot, zoomSlot, shift],
  );
  return (
    <GraphFullscreenContext.Provider value={value}>
      <Box
        ref={setRoot}
        data-testid="graph-fullscreen-frame"
        data-fullscreen={active ? 'true' : 'false'}
        sx={
          active
            ? {
                position: 'fixed',
                inset: 0,
                zIndex: theme.zIndex.appBar + 1,
                bgcolor: 'background.default',
                display: 'flex',
                flexDirection: 'column',
                pt: 'env(safe-area-inset-top)',
              }
            : { position: 'relative', width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }
        }
      >
        {active && (
          <Box sx={{ flex: 'none', position: 'relative', zIndex: 3, px: { xs: 1, sm: `${EDGE}px` }, pt: { xs: 1, sm: `${EDGE}px` }, pb: 1, mr: `${shift}px` }}>
            <Box ref={setToolbarSlot} />
          </Box>
        )}
        <Box sx={{ flex: '1 1 0', minHeight: 0, position: 'relative' }}>
          <Box sx={{ position: 'absolute', inset: 0 }}>{children}</Box>
        </Box>
        {active && (
          <Box
            ref={setZoomSlot}
            sx={{ position: 'absolute', right: shift + EDGE, bottom: `calc(${EDGE}px + env(safe-area-inset-bottom))`, zIndex: 3 }}
          />
        )}
      </Box>
    </GraphFullscreenContext.Provider>
  );
}

export default GraphFullscreenFrame;
