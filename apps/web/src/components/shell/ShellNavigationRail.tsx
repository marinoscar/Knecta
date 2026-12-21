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
// Grouped destinations (Build) follow the ungrouped ones under a small group
// label when expanded, and below a divider when collapsed (56px cannot hold a
// label). Pinned destinations (Settings, Administration) sit at the foot, below
// a divider. A
// desktop user may collapse the rail (kept in localStorage); the medium tier is
// ALWAYS collapsed, or a stale preference would spend a third of a 600px screen
// on chrome.
//
// CONSOLE MODE: on a route under `navigation.console.prefix` (the admin pages),
// the EXPANDED rail swaps its contents for a permanent "back" row and the
// visible cards of the console's registry, grouped under their section labels.
// Collapsed, it stays the normal rail: 56px cannot hold a dozen card titles.
// =============================================================================
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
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
  ListSubheader,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import type { ElementType } from 'react';
import { useId, useMemo } from 'react';
import { Link as RouterLink, useLocation } from 'react-router-dom';

import { visibleSettingsSections } from '../settings/registry';
import { useCanSeeCard } from '../settings/useCanSeeCard';

import {
  DESTINATION_GROUP_LABELS,
  NAVIGATION,
  groupDestinations,
  owns,
  resolveActiveDestination,
  type DestinationSection,
  type ShellNavigation,
} from './navigation';
import { useRailPreference } from './railPreference';
import { useVisibleDestinations } from './useVisibleDestinations';

/** The collapsed rail's width in px (the medium tier, and a collapsed desktop rail). */
export const RAIL_WIDTH_COLLAPSED = 56;
/** The expanded rail's width in px (desktop, at `lg` and up). */
export const RAIL_WIDTH_EXPANDED = 220;
/** The sticky AppBar's height: the rail sticks below it and fills the rest of the viewport. */
const APPBAR_HEIGHT = 64;

interface RailRowProps {
  to: string;
  Icon: ElementType;
  label: string;
  /** The collapsed rail's caption; the label when omitted. */
  compactLabel?: string;
  active: boolean;
  expanded: boolean;
}

function RailRow({ to, Icon, label, compactLabel, active, expanded }: RailRowProps) {
  const theme = useTheme();
  const button = (
    <ListItemButton
      component={RouterLink}
      to={to}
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
          {compactLabel ?? label}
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
  const consoleConfig = navigation.console;
  // Console mode needs the expanded rail; collapsed, the normal rail shows.
  const consoleMode = consoleConfig !== undefined && owns(consoleConfig.prefix, pathname) && expanded;
  const can = useCanSeeCard();
  // The same filter the hub applies, so the rail never lists a card the hub would hide.
  const consoleSections = useMemo(
    () => (consoleMode && consoleConfig ? visibleSettingsSections(consoleConfig.sections, can) : []),
    [consoleMode, consoleConfig, can],
  );
  // The longest card path owning the pathname is the active row, so a nested card beats its parent.
  const consoleActivePath = useMemo(
    () =>
      consoleSections
        .flatMap((section) => section.cards)
        .reduce<string | null>((best, card) => {
          if (!card.path || card.disabled || !owns(card.path, pathname)) return best;
          return best === null || card.path.length > best.length ? card.path : best;
        }, null),
    [consoleSections, pathname],
  );
  const active = resolveActiveDestination(pathname, navigation);
  const visible = useVisibleDestinations(navigation);
  // Pinned destinations leave the list for the foot; the rest keep order.
  const listSections = groupDestinations(visible.filter((d) => !d.pinned));
  const pinnedDestinations = visible.filter((d) => d.pinned);
  const subheaderSx = {
    fontSize: '0.65rem',
    fontWeight: 700,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: theme.palette.text.disabled,
    lineHeight: '2rem',
    backgroundColor: 'transparent',
  } as const;
  const destinationRow = (destination: (typeof visible)[number]) => (
    <RailRow
      key={destination.key}
      to={destination.path}
      Icon={destination.Icon}
      label={destination.label}
      compactLabel={destination.compactLabel}
      active={active === destination.key}
      expanded={expanded}
    />
  );
  const groupIdPrefix = useId();
  const destinationSection = (section: DestinationSection, index: number) => {
    if (!section.group) {
      return (
        <List key={`section-${index}`} dense disablePadding>
          {section.destinations.map(destinationRow)}
        </List>
      );
    }
    const label = DESTINATION_GROUP_LABELS[section.group];
    if (!expanded) {
      // Collapsed: a divider in place of the label; the list keeps its name for assistive tech.
      return (
        <Box key={`section-${index}`}>
          <Divider sx={{ my: 1, mx: 1 }} data-testid={`rail-group-divider-${section.group}`} />
          <List dense disablePadding aria-label={label}>
            {section.destinations.map(destinationRow)}
          </List>
        </Box>
      );
    }
    const labelId = `${groupIdPrefix}-group-${section.group}`;
    return (
      <List
        key={`section-${index}`}
        dense
        disablePadding
        aria-labelledby={labelId}
        sx={{ mt: 1 }}
        subheader={
          <ListSubheader id={labelId} disableSticky sx={subheaderSx}>
            {label}
          </ListSubheader>
        }
      >
        {section.destinations.map(destinationRow)}
      </List>
    );
  };
  const focusRing = { '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } };

  return (
    <Box
      component="nav"
      aria-label={consoleMode ? 'Console navigation' : 'Main navigation'}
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
      {consoleMode && consoleConfig ? (
        <Box sx={{ flexGrow: 1, py: 1, minWidth: 0 }}>
          <List dense disablePadding>
            <RailRow to={consoleConfig.back.path} Icon={ArrowBackIcon} label={consoleConfig.back.label} active={false} expanded />
          </List>
          <Divider sx={{ my: 1 }} />
          {consoleSections.map((section) => (
            <List
              key={section.label}
              dense
              disablePadding
              aria-label={section.label}
              subheader={
                <ListSubheader disableSticky sx={subheaderSx}>
                  {section.label}
                </ListSubheader>
              }
            >
              {section.cards.map((card) =>
                !card.path || card.disabled ? null : (
                  <RailRow key={card.path} to={card.path} Icon={card.Icon} label={card.title} active={card.path === consoleActivePath} expanded />
                ),
              )}
            </List>
          ))}
        </Box>
      ) : (
        <>
          <Box sx={{ flexGrow: 1, py: 1, minWidth: 0 }}>
            {listSections.map(destinationSection)}
          </Box>
          {pinnedDestinations.length > 0 && (
            <>
              <Divider />
              <List dense disablePadding sx={{ py: 0.5 }} aria-label="Settings and administration">
                {pinnedDestinations.map(destinationRow)}
              </List>
            </>
          )}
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
