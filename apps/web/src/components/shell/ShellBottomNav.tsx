// =============================================================================
// The phone bottom bar (ported from the Hexactra Console's platform shell)
// =============================================================================
//
// The ONLY navigation chrome below `sm`: no drawer, no hamburger. FOUR ACTIONS
// IS THE CEILING: five labelled tabs do not fit at 360px. With more visible
// destinations than that, the bar draws the first three (in the navigation's
// `bottomBarOrder`) and a "More" action that opens a bottom sheet listing the
// rest. Pinned destinations go last, so with an overflow they land in the sheet.
// The sheet draws grouped destinations under the same group label as the rail.
// Active state comes from the destination model, never a path comparison.
// =============================================================================
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import {
  BottomNavigation,
  BottomNavigationAction,
  Box,
  Divider,
  Drawer,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Paper,
  Typography,
  useTheme,
} from '@mui/material';
import { useId, useState } from 'react';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom';

import {
  DESTINATION_GROUP_LABELS,
  NAVIGATION,
  groupDestinations,
  resolveActiveDestination,
  type ShellDestination,
  type ShellNavigation,
} from './navigation';
import { useVisibleDestinations } from './useVisibleDestinations';

/** The value of the "More" action. Not a destination key (a key cannot contain a space). */
const MORE_VALUE = 'more destinations';
/** How many actions the bar draws by default, the "More" action included. */
const DEFAULT_MAX_ITEMS = 4;

/** The visible destinations in bar order: the priority keys, then the rest in table order, pinned last. */
export function orderForBottomBar(visible: ShellDestination[], priority: string[]): ShellDestination[] {
  const rank = (d: ShellDestination) => {
    const index = priority.indexOf(d.key);
    return index === -1 ? priority.length : index;
  };
  const everyday = visible.filter((d) => !d.pinned);
  const sorted = everyday
    .map((d, index) => ({ d, index }))
    .sort((a, b) => rank(a.d) - rank(b.d) || a.index - b.index)
    .map(({ d }) => d);
  return [...sorted, ...visible.filter((d) => d.pinned)];
}

export interface ShellBottomNavProps {
  navigation?: ShellNavigation;
  maxItems?: number;
}

/** The bottom bar. `ShellLayout` mounts it below `sm` only. */
export function ShellBottomNav({ navigation = NAVIGATION, maxItems = DEFAULT_MAX_ITEMS }: ShellBottomNavProps) {
  const theme = useTheme();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [sheetOpen, setSheetOpen] = useState(false);
  const groupIdPrefix = useId();
  const ordered = orderForBottomBar(useVisibleDestinations(navigation), navigation.bottomBarOrder);

  const limit = Number.isFinite(maxItems) ? Math.max(2, Math.floor(maxItems)) : DEFAULT_MAX_ITEMS;
  const overflows = ordered.length > limit;
  const barDestinations = overflows ? ordered.slice(0, limit - 1) : ordered;
  const sheetDestinations = overflows ? ordered.slice(limit - 1) : [];

  const resolved = resolveActiveDestination(pathname, navigation);
  const activeInBar = resolved !== null && barDestinations.some((d) => d.key === resolved);
  const activeInSheet = resolved !== null && sheetDestinations.some((d) => d.key === resolved);
  // `false`, NOT `null`, is MUI's "nothing selected": right on routes no destination owns.
  const active = activeInBar ? resolved : activeInSheet ? MORE_VALUE : false;

  return (
    <Paper elevation={3} sx={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: theme.zIndex.appBar }}>
      <BottomNavigation component="nav" aria-label="Main navigation" value={active} showLabels>
        {barDestinations.map((destination) => {
          const { Icon } = destination;
          return (
            <BottomNavigationAction
              key={destination.key}
              value={destination.key}
              // The COMPACT label (a 4-up bar gives each tab ~90px); the full label is the accessible name.
              label={destination.compactLabel}
              aria-label={destination.label}
              icon={<Icon />}
              onClick={() => navigate(destination.path)}
            />
          );
        })}
        {overflows && (
          <BottomNavigationAction
            value={MORE_VALUE}
            label="More"
            aria-label="More destinations"
            aria-haspopup="dialog"
            aria-expanded={sheetOpen}
            icon={<MoreHorizIcon />}
            onClick={() => setSheetOpen(true)}
          />
        )}
      </BottomNavigation>
      {overflows && (
        <Drawer
          anchor="bottom"
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          PaperProps={{
            'aria-label': 'More destinations',
            sx: { borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '70vh', pb: 'env(safe-area-inset-bottom)' },
          }}
        >
          <Box component="nav" aria-label="More destinations" sx={{ py: 1 }}>
            <Typography variant="subtitle2" component="h2" sx={{ px: 2, py: 1, color: 'text.secondary' }}>
              More
            </Typography>
            {groupDestinations(sheetDestinations).map((section, index) => {
              const labelId = section.group ? `${groupIdPrefix}-group-${section.group}` : undefined;
              return (
                <Box key={`section-${index}`}>
                  {/* An ungrouped run after a group (Settings, Administration) is set apart by a divider. */}
                  {index > 0 && !section.group && <Divider sx={{ my: 1 }} />}
                  <List
                    disablePadding
                    aria-labelledby={labelId}
                    subheader={
                      section.group ? (
                        <ListSubheader
                          id={labelId}
                          disableSticky
                          sx={{
                            fontSize: '0.65rem',
                            fontWeight: 700,
                            letterSpacing: '0.08em',
                            textTransform: 'uppercase',
                            color: 'text.disabled',
                            lineHeight: '2rem',
                            backgroundColor: 'transparent',
                          }}
                        >
                          {DESTINATION_GROUP_LABELS[section.group]}
                        </ListSubheader>
                      ) : undefined
                    }
                  >
                    {section.destinations.map((destination) => {
                      const { Icon } = destination;
                      const selected = resolved === destination.key;
                      return (
                        <ListItem key={destination.key} disablePadding>
                          <ListItemButton
                            component={RouterLink}
                            to={destination.path}
                            selected={selected}
                            aria-current={selected ? 'page' : undefined}
                            onClick={() => setSheetOpen(false)}
                          >
                            <ListItemIcon sx={{ minWidth: 40 }}>
                              <Icon />
                            </ListItemIcon>
                            <ListItemText primary={destination.label} />
                          </ListItemButton>
                        </ListItem>
                      );
                    })}
                  </List>
                </Box>
              );
            })}
          </Box>
        </Drawer>
      )}
    </Paper>
  );
}
