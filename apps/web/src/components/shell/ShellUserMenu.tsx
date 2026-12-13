// The avatar button and the menu behind it: who is signed in, the destinations
// they may visit (home is dropped: the brand already goes there), Logout, and
// the commit this page was built from (linked to About for who may see it).
import { Logout as LogoutIcon } from '@mui/icons-material';
import { Avatar, Box, Divider, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Typography } from '@mui/material';
import { useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';

import { settingsCard } from '../settings/registry';
import { useCanSeeCard } from '../settings/useCanSeeCard';
import { ADMIN_SECTIONS } from '../../config/adminSections';
import { buildInfo } from '../../config/buildInfo';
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
  const canSeeCard = useCanSeeCard();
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
        {canSeeCard(ABOUT_CARD) ? (
          <MenuItem onClick={() => handleNavigate(ABOUT_PATH)} aria-label={commitLabel(buildInfo.commitShort)} sx={{ minHeight: 'auto', py: 0.5 }}>
            <CommitLine short={buildInfo.commitShort} />
          </MenuItem>
        ) : (
          <Box sx={{ px: 2, py: 0.5 }} data-testid="user-menu-commit">
            <CommitLine short={buildInfo.commitShort} />
          </Box>
        )}
      </Menu>
    </>
  );
}

/** The About card (config/adminSections.ts): its route, and its gate decides whether the commit links there. */
const ABOUT_PATH = '/admin/settings/about';
const ABOUT_CARD = settingsCard(ADMIN_SECTIONS, ABOUT_PATH);

function commitLabel(short: string | null): string {
  return short ? `Commit ${short}` : 'Commit not recorded';
}

/** "Commit abc1234": the web bundle's commit, small and secondary. */
function CommitLine({ short }: { short: string | null }) {
  return (
    <Typography variant="caption" color="text.secondary" data-testid="user-menu-commit-line">
      {short ? (
        <>
          Commit{' '}
          <Box component="span" sx={{ fontFamily: 'monospace' }}>
            {short}
          </Box>
        </>
      ) : (
        'Commit not recorded'
      )}
    </Typography>
  );
}
