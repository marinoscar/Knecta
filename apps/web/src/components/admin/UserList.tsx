// The Users page's list (mock 07, issue #391): who each person is, their role,
// how they sign in and their status (Active, New, Locked, Disabled, Invited),
// "Add user", and the row menu that helps someone who is locked out. The
// password actions appear only while password sign-in is on; destructive
// actions ask first. A table from `md`, cards below (ResponsiveList).
import AddIcon from '@mui/icons-material/Add';
import BlockIcon from '@mui/icons-material/Block';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import FiberNewOutlinedIcon from '@mui/icons-material/FiberNewOutlined';
import LockClockOutlinedIcon from '@mui/icons-material/LockClockOutlined';
import MailOutlineIcon from '@mui/icons-material/MailOutline';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import PeopleOutlineIcon from '@mui/icons-material/PeopleOutline';
import {
  Box,
  Button,
  Checkbox,
  Chip,
  Divider,
  IconButton,
  ListItemText,
  Menu,
  MenuItem,
  Paper,
  TablePagination,
  TextField,
  Typography,
} from '@mui/material';
import { useCallback, useEffect, useState, type ElementType } from 'react';
import { visuallyHidden } from '@mui/utils';
import { Link as RouterLink, useNavigate } from 'react-router-dom';

import { itemsText } from '../access/PrincipalParts';
import { methodLabel, ssoList } from '../account-security/signInLabels';
import { useSaveFeedback } from '../settings/useSaveFeedback';
import { formatTokensFull } from '../../utils/formatTokens';
import { useAuth } from '../../contexts/AuthContext';
import { usePermissions } from '../../hooks/usePermissions';
import { useSignInMethods } from '../../hooks/useSignInMethods';
import { useUsers } from '../../hooks/useUsers';
import { api, removeFromAllowlist } from '../../services/api';
import { requirePasswordChange, revokeUserSessions, unlockUser } from '../../services/adminAuth';
import type { SystemSettings, UserListItem } from '../../types';
import { PASSWORD_POLICY_DEFAULTS } from '../../types/account-security';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, useConfirm, type Column, RelativeTime } from '../../ui';
import { accessReviewLink } from './access-review/useAccessReviewAddress';
import { AddUserDialog } from './users/AddUserDialog';
import { DailyTokenCapDialog } from './users/DailyTokenCapDialog';
import { SetPasswordDialog, roleLabel, userName } from './users/SetPasswordDialog';

const AVAILABLE_ROLES = ['admin', 'contributor', 'viewer'];
const INVITE_PREFIX = 'invite:';

export type UserState = 'active' | 'new' | 'locked' | 'disabled' | 'invited';

const STATE: Record<UserState, { label: string; color: 'success' | 'info' | 'warning' | 'default'; Icon: ElementType }> = {
  active: { label: 'Active', color: 'success', Icon: CheckCircleOutlineIcon },
  new: { label: 'New', color: 'info', Icon: FiberNewOutlinedIcon },
  locked: { label: 'Locked', color: 'warning', Icon: LockClockOutlinedIcon },
  disabled: { label: 'Disabled', color: 'default', Icon: BlockIcon },
  invited: { label: 'Invited', color: 'info', Icon: MailOutlineIcon },
};

export function isInvitation(user: UserListItem): boolean {
  return user.status === 'invited' || user.id.startsWith(INVITE_PREFIX);
}

/** One word for where the account stands: invited, disabled, locked, new (must change) or active. */
export function userState(user: UserListItem): UserState {
  if (isInvitation(user)) return 'invited';
  if (user.status === 'disabled' || !user.isActive) return 'disabled';
  if (user.passwordStatus === 'locked') return 'locked';
  if (user.passwordStatus === 'must_change') return 'new';
  return 'active';
}

function minutesUntil(iso: string): number {
  return Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / 60_000));
}

function stateNote(user: UserListItem, state: UserState): string | null {
  if (state === 'invited') return 'Has not signed in yet';
  if (state === 'new') return 'Must change password at next sign-in';
  if (state === 'locked') return user.lockedUntil ? `Too many failed attempts · unlocks in ${minutesUntil(user.lockedUntil)} min` : 'Too many failed attempts';
  return null;
}

function StateChip({ user }: { user: UserListItem }) {
  const state = userState(user);
  const { label, color, Icon } = STATE[state];
  const note = stateNote(user, state);
  return (
    // In the table the note wraps, so that every column and the row menu fit from `md`.
    <Box sx={{ minWidth: 0, whiteSpace: 'normal', width: { md: 130, lg: 170 } }}>
      <Chip size="small" variant="outlined" color={color} label={label} icon={<Icon aria-hidden />} data-state={state} />
      {note && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
          {note}
        </Typography>
      )}
    </Box>
  );
}

export function UserList() {
  const { users, total, isLoading, error, fetchUsers, updateUser, updateUserRoles } = useUsers();
  const { methods } = useSignInMethods();
  const { hasPermission } = usePermissions();
  const { user: me } = useAuth();
  const confirm = useConfirm();
  const { succeed, fail, feedback } = useSaveFeedback();
  const canWrite = hasPermission('users:write');
  const canReview = hasPermission('rbac:manage');
  const navigate = useNavigate();

  const [search, setSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const [selectedUser, setSelectedUser] = useState<UserListItem | null>(null);
  const [rolesMenuOpen, setRolesMenuOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [passwordFor, setPasswordFor] = useState<UserListItem | null>(null);
  const [capFor, setCapFor] = useState<UserListItem | null>(null);
  const [minLength, setMinLength] = useState(PASSWORD_POLICY_DEFAULTS.minLength);
  const [defaultCap, setDefaultCap] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(
    () => fetchUsers({ page: currentPage + 1, pageSize: rowsPerPage, search: search || undefined }),
    [fetchUsers, currentPage, rowsPerPage, search],
  );

  useEffect(() => {
    void reload().then(() => setLoaded(true));
  }, [reload]);

  // The policy's minimum length, for the live checklist, and the default daily cap, when the viewer may read system settings.
  const canReadSettings = hasPermission('system_settings:read');
  useEffect(() => {
    if (!canReadSettings) return;
    let live = true;
    api
      .get<SystemSettings>('/system-settings')
      .then((s) => {
        if (!live) return;
        if (s?.auth?.password?.minLength) setMinLength(s.auth.password.minLength);
        setDefaultCap(s?.aiUsage?.defaultDailyTokenCap ?? null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canReadSettings]);

  const closeMenu = () => {
    setAnchorEl(null);
    setRolesMenuOpen(false);
  };

  const openMenu = (event: React.MouseEvent<HTMLElement>, user: UserListItem) => {
    setAnchorEl(event.currentTarget);
    setSelectedUser(user);
  };

  /** Run a row action: close the menu, call the API, report, and reload the list. */
  const act = async (work: () => Promise<void>, success: string, failure: string) => {
    closeMenu();
    try {
      await work();
      succeed(success);
      await reload();
    } catch (err) {
      fail(err, failure);
    }
  };

  const toggleActive = async (user: UserListItem) => {
    if (user.isActive) {
      const owned = user.ownedItemCount ?? 0;
      const ownsText =
        owned === 0 ? '' : ` They own ${itemsText(owned)}, which ${owned === 1 ? 'keeps' : 'keep'} working for the people ${owned === 1 ? 'it is' : 'they are'} shared with.`;
      const ok = await confirm({
        title: `Disable ${userName(user)}?`,
        body: `They can no longer sign in, with any method, until an administrator enables them again.${ownsText}`,
        alternative:
          owned > 0 && canReview
            ? { text: 'Give them to another owner first.', label: `Show the ${itemsText(owned)}`, onSelect: () => navigate(accessReviewLink({ ownerId: user.id })) }
            : undefined,
        confirmLabel: 'Disable user',
        destructive: true,
      });
      if (!ok) return closeMenu();
    }
    await act(() => updateUser(user.id, { isActive: !user.isActive }), user.isActive ? 'User disabled' : 'User enabled', "Couldn't update the user");
  };

  const signOutEverywhere = async (user: UserListItem) => {
    const ok = await confirm({
      title: `Sign ${userName(user)} out of all devices?`,
      body: 'Every session of this user ends at once. They can sign in again.',
      confirmLabel: 'Sign out of all devices',
      destructive: true,
    });
    if (!ok) return closeMenu();
    await act(() => revokeUserSessions(user.id), 'Signed out of all devices', "Couldn't sign the user out");
  };

  const requireNewPassword = async (user: UserListItem) => {
    const ok = await confirm({
      title: `Require a new password from ${userName(user)}?`,
      body: 'They are signed out of every device and must choose a new password the next time they sign in.',
      confirmLabel: 'Require a new password',
      destructive: true,
    });
    if (!ok) return closeMenu();
    await act(() => requirePasswordChange(user.id), 'A new password is required at next sign-in', "Couldn't require a new password");
  };

  const removeInvitation = async (user: UserListItem) => {
    const ok = await confirm({
      title: `Remove the invitation of ${user.email}?`,
      body: 'The email is removed from the allowlist, so it can no longer be used to sign in.',
      confirmLabel: 'Remove invitation',
      destructive: true,
    });
    if (!ok) return closeMenu();
    await act(() => removeFromAllowlist(user.id.slice(INVITE_PREFIX.length)), 'Invitation removed', "Couldn't remove the invitation");
  };

  const toggleRole = async (role: string) => {
    if (!selectedUser) return;
    const current = selectedUser.roles;
    const next = current.includes(role) ? current.filter((r) => r !== role) : [...current, role];
    if (next.length === 0) {
      fail(new Error('A user must have at least one role.'), 'A user must have at least one role.');
      return;
    }
    try {
      await updateUserRoles(selectedUser.id, next);
      setSelectedUser({ ...selectedUser, roles: next });
    } catch (err) {
      fail(err, "Couldn't change the roles");
    }
  };

  const methodsCell = (user: UserListItem) => {
    if (isInvitation(user)) {
      return (
        <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'normal' }}>
          {methods.sso.length > 0 ? `${ssoList(methods.sso)}, at first sign-in` : 'At first sign-in'}
        </Typography>
      );
    }
    const list = user.signInMethods ?? [];
    if (list.length === 0) {
      return (
        <Typography variant="body2" color="text.secondary">
          —
        </Typography>
      );
    }
    return (
      <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
        {list.map((m) => (
          <Chip key={m} size="small" variant="outlined" label={methodLabel(m)} />
        ))}
      </Box>
    );
  };

  /** An invitation is not a person yet, so it has no cap to show. */
  const capText = (user: UserListItem) => {
    if (isInvitation(user)) return '—';
    if (user.dailyTokenCap != null) return formatTokensFull(user.dailyTokenCap);
    return defaultCap === null ? 'No limit' : `${formatTokensFull(defaultCap)} (default)`;
  };

  const nameCell = (user: UserListItem) => (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
        {isInvitation(user) ? user.email : user.displayName || user.providerDisplayName || 'No name'}
      </Typography>
      {!isInvitation(user) && (
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {user.email}
        </Typography>
      )}
    </Box>
  );

  const menuButton = (user: UserListItem) =>
    canWrite ? (
      <IconButton aria-label={`Actions for ${user.email}`} onClick={(e) => openMenu(e, user)} sx={{ width: 44, height: 44 }}>
        <MoreVertIcon />
      </IconButton>
    ) : null;

  const columns: Column<UserListItem>[] = [
    { key: 'user', header: 'User', render: nameCell },
    { key: 'role', header: 'Role', render: (u) => u.roles.map((r) => roleLabel([r])).join(', ') },
    { key: 'methods', header: 'Sign-in methods', render: methodsCell },
    { key: 'status', header: 'Status', render: (u) => <StateChip user={u} /> },
    {
      key: 'cap',
      header: (
        <Box component="span" sx={{ display: 'inline-block', whiteSpace: { md: 'normal', lg: 'nowrap' }, width: { md: 84, lg: 'auto' } }}>
          Daily token cap
        </Box>
      ),
      align: 'right',
      render: (u) => (
        <Typography variant="body2" component="span" color={u.dailyTokenCap == null ? 'text.secondary' : undefined}>
          {capText(u)}
        </Typography>
      ),
    },
    { key: 'added', header: 'Added', hideBelow: 'lg', render: (u) => <RelativeTime value={u.createdAt} /> },
    { key: 'actions', header: <Box component="span" sx={visuallyHidden}>Actions</Box>, align: 'right', render: menuButton },
  ];

  const renderCard = (user: UserListItem) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>{nameCell(user)}</Box>
        {menuButton(user)}
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        {user.roles.map((r) => roleLabel([r])).join(', ')}
      </Typography>
      <Box sx={{ mt: 1 }}>{methodsCell(user)}</Box>
      <Box sx={{ mt: 1.5 }}>
        <StateChip user={user} />
      </Box>
      {!isInvitation(user) && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
          Daily token cap: {capText(user)}
        </Typography>
      )}
    </Paper>
  );

  const selected = selectedUser;
  const selectedIsInvite = selected ? isInvitation(selected) : false;
  const selectedIsMe = selected !== null && me?.id === selected.id;
  const hasPassword = selected ? (selected.signInMethods ?? []).includes('local') || (selected.passwordStatus !== undefined && selected.passwordStatus !== 'none') : false;
  const passwordItems = methods.password && selected && !selectedIsInvite;

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2, flexDirection: { xs: 'column', sm: 'row' } }}>
        <TextField
          label="Search by email or name"
          size="small"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setCurrentPage(0);
          }}
          fullWidth
        />
        {canWrite && (methods.password || methods.sso.length > 0) && (
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={() => setAddOpen(true)}
            sx={{ minHeight: 44, flexShrink: 0, width: { xs: '100%', sm: 'auto' } }}
          >
            Add user
          </Button>
        )}
      </Box>

      <ErrorBanner error={error} onRetry={reload} />

      {isLoading && !loaded ? (
        <ListSkeleton rows={4} />
      ) : users.length === 0 ? (
        <EmptyState
          Icon={PeopleOutlineIcon}
          title={search ? 'No users match your search' : 'No users found'}
          body={search ? 'Try another email or name.' : 'People appear here once they are added or sign in.'}
        />
      ) : (
        <ResponsiveList
          aria-label="Users"
          items={users}
          columns={columns}
          renderCard={renderCard}
          getKey={(u) => u.id}
          footer={
            <TablePagination
              component="div"
              count={total}
              page={currentPage}
              onPageChange={(_, page) => setCurrentPage(page)}
              rowsPerPage={rowsPerPage}
              onRowsPerPageChange={(e) => {
                setRowsPerPage(parseInt(e.target.value, 10));
                setCurrentPage(0);
              }}
              rowsPerPageOptions={[5, 10, 25, 50]}
              // On a phone the toolbar wraps instead of scrolling sideways.
              sx={{
                '& .MuiTablePagination-toolbar': { flexWrap: 'wrap', justifyContent: 'flex-end', px: { xs: 0, sm: 2 } },
                '& .MuiTablePagination-spacer': { display: { xs: 'none', sm: 'block' } },
              }}
            />
          }
        />
      )}

      <Menu anchorEl={anchorEl} open={Boolean(anchorEl) && !rolesMenuOpen} onClose={closeMenu}>
        {selected && selectedIsInvite && (
          <MenuItem onClick={() => void removeInvitation(selected)} sx={{ color: 'error.main', minHeight: 44 }}>
            Remove invitation
          </MenuItem>
        )}
        {selected && !selectedIsInvite && [
          <MenuItem key="roles" onClick={() => setRolesMenuOpen(true)} sx={{ minHeight: 44 }}>
            Edit roles
          </MenuItem>,
          <MenuItem
            key="cap"
            onClick={() => {
              setCapFor(selected);
              closeMenu();
            }}
            sx={{ minHeight: 44 }}
          >
            Set daily token cap
          </MenuItem>,
          canReview && (
            <MenuItem key="access" component={RouterLink} to={accessReviewLink({ subject: { kind: 'user', id: selected.id } })} onClick={closeMenu} sx={{ minHeight: 44 }}>
              What this person can access
            </MenuItem>
          ),
          passwordItems && <Divider key="d1" />,
          passwordItems && !selectedIsMe && (
            <MenuItem
              key="set"
              onClick={() => {
                setPasswordFor(selected);
                closeMenu();
              }}
              sx={{ minHeight: 44 }}
            >
              Set a new password
            </MenuItem>
          ),
          passwordItems && selected.passwordStatus === 'locked' && (
            <MenuItem key="unlock" onClick={() => void act(() => unlockUser(selected.id), 'Account unlocked', "Couldn't unlock the account")} sx={{ minHeight: 44 }}>
              Unlock account
            </MenuItem>
          ),
          passwordItems && hasPassword && selected.passwordStatus !== 'must_change' && !selectedIsMe && (
            <MenuItem key="require" onClick={() => void requireNewPassword(selected)} sx={{ minHeight: 44, whiteSpace: 'normal', maxWidth: 320 }}>
              Require a new password at next sign-in
            </MenuItem>
          ),
          <Divider key="d2" />,
          <MenuItem key="signout" onClick={() => void signOutEverywhere(selected)} sx={{ minHeight: 44 }}>
            Sign out of all devices
          </MenuItem>,
          !selectedIsMe && (
            <MenuItem key="active" onClick={() => void toggleActive(selected)} sx={{ minHeight: 44, color: selected.isActive ? 'error.main' : undefined }}>
              {selected.isActive ? 'Disable user' : 'Enable user'}
            </MenuItem>
          ),
        ]}
      </Menu>

      <Menu
        anchorEl={anchorEl}
        open={rolesMenuOpen}
        onClose={closeMenu}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      >
        {AVAILABLE_ROLES.map((role) => (
          <MenuItem key={role} onClick={() => void toggleRole(role)} sx={{ minHeight: 44 }}>
            <Checkbox checked={selectedUser?.roles.includes(role) || false} />
            <ListItemText primary={roleLabel([role])} />
          </MenuItem>
        ))}
      </Menu>

      <AddUserDialog
        open={addOpen}
        methods={methods}
        minLength={minLength}
        onClose={() => setAddOpen(false)}
        onAdded={(message) => {
          setAddOpen(false);
          succeed(message);
          void reload();
        }}
      />
      <SetPasswordDialog
        user={passwordFor}
        minLength={minLength}
        onClose={() => setPasswordFor(null)}
        onDone={(message) => {
          setPasswordFor(null);
          succeed(message);
          void reload();
        }}
      />
      {capFor && (
        <DailyTokenCapDialog
          open
          user={{ id: capFor.id, email: capFor.email, displayName: capFor.displayName || capFor.providerDisplayName, dailyTokenCap: capFor.dailyTokenCap ?? null }}
          onClose={() => setCapFor(null)}
          onSaved={() => void act(async () => setCapFor(null), 'Daily token cap saved', "Couldn't save the daily token cap")}
        />
      )}
      {feedback}
    </Box>
  );
}
