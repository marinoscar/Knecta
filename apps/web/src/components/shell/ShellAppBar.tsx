// The top bar: the brand (home), the theme toggle and the user menu. No
// hamburger: navigation lives in the rail or the bottom bar.
import { Brightness4 as DarkModeIcon, Brightness7 as LightModeIcon } from '@mui/icons-material';
import { AppBar as MuiAppBar, Box, ButtonBase, IconButton, Toolbar, useTheme } from '@mui/material';
import { useNavigate } from 'react-router-dom';

import { useThemeContext } from '../../contexts/ThemeContext';
import { BrandLogo } from '../navigation/BrandLogo';
import { NAVIGATION, type ShellNavigation } from './navigation';
import { ShellUserMenu } from './ShellUserMenu';

export interface ShellAppBarProps {
  navigation?: ShellNavigation;
}

/** The top bar, sticky above the rail and `<main>`. */
export function ShellAppBar({ navigation = NAVIGATION }: ShellAppBarProps) {
  const theme = useTheme();
  const navigate = useNavigate();
  const { isDarkMode, toggleMode } = useThemeContext();

  return (
    <MuiAppBar position="sticky" color="default" elevation={0} sx={{ backgroundColor: theme.palette.background.paper }}>
      <Toolbar>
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
        <Box aria-hidden sx={{ flexGrow: 1, minWidth: 0 }} />
        <IconButton onClick={toggleMode} color="inherit" aria-label="toggle theme" sx={{ mr: 1, flexShrink: 0 }}>
          {isDarkMode ? <LightModeIcon /> : <DarkModeIcon />}
        </IconButton>
        <Box sx={{ flexShrink: 0 }}>
          <ShellUserMenu navigation={navigation} />
        </Box>
      </Toolbar>
    </MuiAppBar>
  );
}
