// The avatar button and the menu behind it: who is signed in, the destinations
// they may visit (home is dropped: the brand already goes there), and Logout.
import { Logout as LogoutIcon } from '@mui/icons-material';
import { Avatar, Box, Divider, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Typography } from '@mui/material';
import { useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';

import { useAuth } from '../../contexts/AuthContext';
import { NAVIGATION, type ShellNavigation } from './navigation';
import { useVisibleDestinations } from './useVisibleDestinations';

export interface ShellUserMenuProps {
  navigation?: ShellNavigation;
}

/** The avatar button and the user menu. Renders nothing without a signed-in user. */
export function ShellUserMenu({ navigation = NAVIGATION }: ShellUserMenuProps) {
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const visible = useVisibleDestinations(navigation);
  const open = Boolean(anchorEl);

  const handleClose = () => setAnchorEl(null);
  const handleNavigate = (path: string) => {
    navigate(path);
    handleClose();
  };
  const handleLogout = async () => {
    handleClose();
    await logout();
  };

  if (!user) return null;

  const menuDestinations = visible.filter((d) => d.path !== navigation.homePath);
  const initials =
    user.displayName
      ?.split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2) || (user.email[0]?.toUpperCase() ?? '?');

  return (
    <>
      <IconButton
        onClick={(event: MouseEvent<HTMLElement>) => setAnchorEl(event.currentTarget)}
        size="small"
        aria-label="Account menu"
        aria-controls={open ? 'user-menu' : undefined}
        aria-haspopup="true"
        aria-expanded={open ? 'true' : undefined}
      >
        <Avatar src={user.profileImageUrl || undefined} alt={user.displayName || user.email} sx={{ width: 32, height: 32, fontSize: '0.875rem' }}>
          {initials}
        </Avatar>
      </IconButton>
      <Menu
        id="user-menu"
        anchorEl={anchorEl}
        open={open}
        onClose={handleClose}
        onClick={handleClose}
        transformOrigin={{ horizontal: 'right', vertical: 'top' }}
        anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
        PaperProps={{ sx: { minWidth: 200, mt: 1 } }}
      >
        <Box sx={{ px: 2, py: 1.5 }}>
          <Typography variant="subtitle2" noWrap>
            {user.displayName || 'No name set'}
          </Typography>
          {user.email !== '' && (
            <Typography variant="body2" color="text.secondary" noWrap>
              {user.email}
            </Typography>
          )}
        </Box>
        <Divider />
        {menuDestinations.map(({ key, label, path, Icon }) => (
          <MenuItem key={key} onClick={() => handleNavigate(path)}>
            <ListItemIcon>
              <Icon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{label}</ListItemText>
          </MenuItem>
        ))}
        <Divider />
        <MenuItem onClick={handleLogout}>
          <ListItemIcon>
            <LogoutIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Logout</ListItemText>
        </MenuItem>
      </Menu>
    </>
  );
}
