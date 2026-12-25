// The top bar. Two treatments, chosen by window class AND route (ported from
// the Hexactra Console's platform shell):
//
//   below `sm` on a settings route -> a back arrow to the parent page and the
//                                     resolved page title (the DRILL-DOWN)
//   everywhere else                -> the brand (home), the theme toggle and
//                                     the user menu
//
// Both show "N running" before the user menu while the person's work runs.
//
// No hamburger: navigation lives in the rail or the bottom bar.
//
// BREAKPOINT GATE: `isCompactWindow` is `down('sm')`, the exact complement of
// the shell's rail gate and identical to `SettingsHub`'s: the hub is the page
// body directly under this header. If the two disagreed the user would get a
// back-arrow header above a card grid, or a brand toolbar above a drill-down
// list with no way back up. Do not change this gate alone.
import { ArrowBack as ArrowBackIcon, Brightness4 as DarkModeIcon, Brightness7 as LightModeIcon } from '@mui/icons-material';
import { AppBar as MuiAppBar, Box, ButtonBase, IconButton, Toolbar, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useLocation, useNavigate } from 'react-router-dom';

import { useThemeContext } from '../../contexts/ThemeContext';
import { BrandLogo } from '../navigation/BrandLogo';
import { NAVIGATION, resolveDrillDown, type ShellNavigation } from './navigation';
import { ShellUserMenu } from './ShellUserMenu';
import { ShellWorkInProgress } from './ShellWorkInProgress';

export interface ShellAppBarProps {
  navigation?: ShellNavigation;
}

/** The top bar, sticky above the rail and `<main>`. */
export function ShellAppBar({ navigation = NAVIGATION }: ShellAppBarProps) {
  const theme = useTheme();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { isDarkMode, toggleMode } = useThemeContext();
  const isCompactWindow = useMediaQuery(theme.breakpoints.down('sm'));
  const drillDown = isCompactWindow ? resolveDrillDown(navigation.settingsSurfaces ?? [], pathname, navigation.homePath) : null;

  return (
    <MuiAppBar position="sticky" color="default" elevation={0} sx={{ backgroundColor: theme.palette.background.paper }}>
      <Toolbar>
        {drillDown ? (
          <>
            <IconButton onClick={() => navigate(drillDown.upPath)} color="inherit" edge="start" aria-label="Back" sx={{ mr: 1, flexShrink: 0 }}>
              <ArrowBackIcon />
            </IconButton>
            <Typography variant="h6" component="div" noWrap sx={{ fontWeight: 600, minWidth: 0 }}>
              {drillDown.title}
            </Typography>
          </>
        ) : (
          <ButtonBase
            onClick={() => navigate(navigation.homePath)}
            aria-label="Knecta home"
            sx={{
              flexShrink: 0,
              borderRadius: 1,
              px: 0.5,
              ml: -0.5,
              '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 },
            }}
          >
            <BrandLogo />
          </ButtonBase>
        )}
        <Box aria-hidden sx={{ flexGrow: 1, minWidth: 0 }} />
        {!drillDown && (
          <IconButton onClick={toggleMode} color="inherit" aria-label="toggle theme" sx={{ mr: 1, flexShrink: 0 }}>
            {isDarkMode ? <LightModeIcon /> : <DarkModeIcon />}
          </IconButton>
        )}
        <ShellWorkInProgress />
        <Box sx={{ flexShrink: 0 }}>
          <ShellUserMenu navigation={navigation} />
        </Box>
      </Toolbar>
    </MuiAppBar>
  );
}
