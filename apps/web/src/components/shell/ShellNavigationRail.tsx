// =============================================================================
// The navigation rail (ported from the Hexactra Console's platform shell)
// =============================================================================
//
// Tablet and desktop chrome for the app's destinations, always visible, so
// navigating costs zero taps.
//
//   medium   (sm-lg) ->  collapsed, 56px, icon over a short caption
//   expanded (>= lg) ->  220px, labelled rows + a collapse toggle
//
// Pinned destinations (the admin pages) sit at the foot, below a divider. A
// desktop user may collapse the rail (kept in localStorage); the medium tier is
// ALWAYS collapsed, or a stale preference would spend a third of a 600px screen
// on chrome.
// =============================================================================
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import {
  Box,
  Divider,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { Link as RouterLink, useLocation } from 'react-router-dom';

import { NAVIGATION, resolveActiveDestination, type ShellDestination, type ShellNavigation } from './navigation';
import { useRailPreference } from './railPreference';
import { useVisibleDestinations } from './useVisibleDestinations';

/** The collapsed rail's width in px (the medium tier, and a collapsed desktop rail). */
export const RAIL_WIDTH_COLLAPSED = 56;
/** The expanded rail's width in px (desktop, at `lg` and up). */
export const RAIL_WIDTH_EXPANDED = 220;
/** The sticky AppBar's height: the rail sticks below it and fills the rest of the viewport. */
const APPBAR_HEIGHT = 64;

interface RailRowProps {
  destination: ShellDestination;
  active: boolean;
  expanded: boolean;
}

function RailRow({ destination, active, expanded }: RailRowProps) {
  const theme = useTheme();
  const { Icon, label, compactLabel, path } = destination;
  const button = (
    <ListItemButton
      component={RouterLink}
      to={path}
      selected={active}
      aria-current={active ? 'page' : undefined}
      aria-label={label}
      sx={{
        borderRadius: 1,
        mx: 0.5,
        minWidth: 0,
        // Collapsed: icon over caption, centred, with the side padding cut so
        // the 56px rail leaves a 48px target.
        ...(expanded ? { py: 0.75 } : { flexDirection: 'column', alignItems: 'center', gap: 0.25, mx: 0.25, px: 0.25, py: 0.75 }),
        '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
      }}
    >
      <ListItemIcon
        sx={{
          color: active ? theme.palette.primary.main : theme.palette.text.secondary,
          minWidth: expanded ? 40 : 'auto',
          justifyContent: 'center',
        }}
      >
        <Icon fontSize={expanded ? 'medium' : 'small'} />
      </ListItemIcon>
      {expanded ? (
        <ListItemText primary={label} primaryTypographyProps={{ variant: 'body2', noWrap: true }} sx={{ minWidth: 0, my: 0 }} />
      ) : (
        <Typography
          aria-hidden
          variant="caption"
          noWrap
          sx={{
            fontSize: '0.625rem',
            lineHeight: 1.2,
            maxWidth: '100%',
            color: active ? theme.palette.primary.main : theme.palette.text.secondary,
          }}
        >
          {compactLabel}
        </Typography>
      )}
    </ListItemButton>
  );
  return (
    <ListItem disablePadding sx={{ minWidth: 0 }}>
      {expanded ? (
        button
      ) : (
        <Tooltip title={label} placement="right">
          {button}
        </Tooltip>
      )}
    </ListItem>
  );
}

export interface ShellNavigationRailProps {
  navigation?: ShellNavigation;
}

/** The navigation rail. `ShellLayout` mounts it at `sm` and up only. */
export function ShellNavigationRail({ navigation = NAVIGATION }: ShellNavigationRailProps) {
  const theme = useTheme();
  const { pathname } = useLocation();
  const { railCollapsed, toggleRailCollapsed } = useRailPreference();
  // `lg`: the rail's own medium/expanded split, not a shell gate.
  const isDesktop = useMediaQuery(theme.breakpoints.up('lg'));
  // The medium tier ignores the preference entirely (see the file header).
  const expanded = isDesktop && !railCollapsed;
  const active = resolveActiveDestination(pathname, navigation);
  const visible = useVisibleDestinations(navigation);
  // Pinned destinations leave the list for the foot; the rest keep order.
  const listDestinations = visible.filter((d) => !d.pinned);
  const pinnedDestinations = visible.filter((d) => d.pinned);
  const focusRing = { '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } };

  return (
    <Box
      component="nav"
      aria-label="Main navigation"
      sx={{
        width: expanded ? RAIL_WIDTH_EXPANDED : RAIL_WIDTH_COLLAPSED,
        flexShrink: 0,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: theme.palette.background.paper,
        borderRight: `1px solid ${theme.palette.divider}`,
        position: 'sticky',
        top: APPBAR_HEIGHT,
        alignSelf: 'flex-start',
        height: `calc(100vh - ${APPBAR_HEIGHT}px)`,
        '@supports (height: 100dvh)': { height: `calc(100dvh - ${APPBAR_HEIGHT}px)` },
        overflowY: 'auto',
        overflowX: 'hidden',
        transition: theme.transitions.create('width', { duration: theme.transitions.duration.shorter }),
        '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
      }}
    >
      <Box sx={{ flexGrow: 1, py: 1, minWidth: 0 }}>
        <List dense disablePadding>
          {listDestinations.map((destination) => (
            <RailRow key={destination.key} destination={destination} active={active === destination.key} expanded={expanded} />
          ))}
        </List>
      </Box>
      {pinnedDestinations.length > 0 && (
        <>
          <Divider />
          <List dense disablePadding sx={{ py: 0.5 }} aria-label="Administration">
            {pinnedDestinations.map((destination) => (
              <RailRow key={destination.key} destination={destination} active={active === destination.key} expanded={expanded} />
            ))}
          </List>
        </>
      )}
      {isDesktop && (
        <>
          <Divider />
          <Box sx={{ display: 'flex', justifyContent: expanded ? 'flex-end' : 'center', px: 0.5, py: 0.5 }}>
            <IconButton
              size="small"
              onClick={toggleRailCollapsed}
              aria-expanded={expanded}
              aria-label={expanded ? 'Collapse navigation' : 'Expand navigation'}
              sx={focusRing}
            >
              {expanded ? <ChevronLeftIcon fontSize="small" /> : <ChevronRightIcon fontSize="small" />}
            </IconButton>
          </Box>
        </>
      )}
    </Box>
  );
}
