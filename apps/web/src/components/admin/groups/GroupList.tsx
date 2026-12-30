// Administration → Groups (mocks access-control/01 and 02, #1384): the groups
// that connections, semantic models, ontologies and AI models are shared with.
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import { Box, Button, IconButton, Paper, TablePagination, TextField, Tooltip, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { usePermissions } from '../../../hooks/usePermissions';
import { deleteGroup, getGroups, type GroupRow, type GroupsPage } from '../../../services/groups';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, useConfirm, type Column } from '../../../ui';
import { peopleText, itemsText } from '../../access/PrincipalParts';
import { useDebounced } from '../../semantic-models/tables/TableSearchField';
import { useSaveFeedback } from '../../settings/useSaveFeedback';
import { accessReviewLink } from '../access-review/useAccessReviewAddress';
import { GroupDialog } from './GroupDialog';

const membersText = ({ members, memberCount }: GroupRow) =>
  [...members.map((m) => m.displayName ?? 'Name not known'), ...(memberCount > members.length ? [`${(memberCount - members.length).toLocaleString('en-US')} more`] : [])].join(', ');

export function GroupList() {
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('users:write');
  const canReview = hasPermission('rbac:manage');
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { succeed, fail, feedback } = useSaveFeedback();

  const [text, setText] = useState('');
  const q = useDebounced(text.trim());
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [groups, setGroups] = useState<GroupsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ group?: GroupRow } | null>(null);

  const asked = useRef<AbortController>();
  const load = useCallback(async () => {
    asked.current?.abort();
    const stop = new AbortController();
    asked.current = stop;
    setError(null);
    try {
      const next = await getGroups({ q, page, pageSize }, stop.signal);
      if (stop.signal.aborted) return;
      setGroups(next);
      // The last group of the last page is gone
      if (next.items.length === 0 && page > 1) setPage(Math.max(1, next.totalPages));
    } catch (err) {
      if (!stop.signal.aborted) setError(err instanceof Error ? err.message : 'The groups could not be loaded.');
    }
  }, [q, page, pageSize]);

  useEffect(() => {
    void load();
    return () => asked.current?.abort();
  }, [load]);

  const remove = async (group: GroupRow) => {
    const { grantCount } = group;
    const ok = await confirm({
      title: `Delete group “${group.name}”?`,
      body:
        grantCount === 0
          ? 'Nothing is shared with this group. The people in it stay.'
          : `${itemsText(grantCount)} ${grantCount === 1 ? 'is' : 'are'} shared with this group. ${grantCount === 1 ? 'It loses' : 'They lose'} this group, so its members keep only the access they have in another way. The people and the items stay.`,
      confirmLabel: 'Delete group',
      destructive: true,
      alternative:
        grantCount > 0 && canReview
          ? { text: 'See first what is shared with it.', label: 'Open the access review', onSelect: () => navigate(accessReviewLink({ subject: { kind: 'group', id: group.id } })) }
          : undefined,
    });
    if (!ok) return;
    try {
      await deleteGroup(group.id);
      succeed(`Group “${group.name}” deleted`);
    } catch (err) {
      fail(err, 'The group was not deleted. Try again.');
    }
    await load();
  };

  const nameCell = (group: GroupRow) => (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
        {group.name}
      </Typography>
      {group.description && (
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere', whiteSpace: 'normal' }}>
          {group.description}
        </Typography>
      )}
    </Box>
  );
  const membersCell = (group: GroupRow) => (
    <Box sx={{ minWidth: 0, whiteSpace: 'normal' }}>
      <Typography variant="body2">{peopleText(group.memberCount)}</Typography>
      {group.memberCount > 0 && (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'anywhere' }}>
          {membersText(group)}
        </Typography>
      )}
    </Box>
  );
  const buttons = (group: GroupRow) =>
    canWrite && (
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', flexShrink: 0 }}>
        <Tooltip title="Edit">
          <IconButton aria-label={`Edit ${group.name}`} onClick={() => setOpen({ group })} sx={{ width: 44, height: 44 }}>
            <EditIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Tooltip title="Delete">
          <IconButton aria-label={`Delete ${group.name}`} color="error" onClick={() => void remove(group)} sx={{ width: 44, height: 44 }}>
            <DeleteIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
    );

  const columns: Column<GroupRow>[] = [
    { key: 'name', header: 'Name', width: '40%', render: nameCell },
    { key: 'members', header: 'Members', width: '60%', render: membersCell },
    ...(canWrite ? [{ key: 'actions', header: <Box component="span" sx={visuallyHidden}>Actions</Box>, align: 'right' as const, render: buttons }] : []),
  ];



  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, mb: 2, flexDirection: { xs: 'column', sm: 'row' } }}>
        <TextField
          label="Search by name"
          size="small"
          type="search"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setPage(1);
          }}
          inputProps={{ maxLength: 200 }}
          fullWidth
          sx={{ '& .MuiInputBase-root': { minHeight: 44 } }}
        />
        {canWrite && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setOpen({})} sx={{ minHeight: 44, flexShrink: 0, width: { xs: '100%', sm: 'auto' } }}>
            New group
          </Button>
        )}
      </Box>

      <ErrorBanner error={error} onRetry={() => void load()} />

      {!groups ? (
        !error && <ListSkeleton rows={3} />
      ) : groups.total === 0 ? (
        <EmptyState
          Icon={GroupsOutlinedIcon}
          title={q ? 'No groups match your search' : 'No groups yet'}
          body={q ? 'Try another name.' : 'Put people who work together in a group, then share with all of them at once.'}
        />
      ) : (
        <ResponsiveList
          aria-label="Groups"
          items={groups.items}
          columns={columns}
          getKey={(g) => g.id}
          renderCard={(group) => (
            <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
              <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, mb: 1 }}>
                <Box sx={{ flexGrow: 1, minWidth: 0 }}>{nameCell(group)}</Box>
                {buttons(group)}
              </Box>
              {membersCell(group)}
            </Paper>
          )}
          footer={
            <TablePagination
              component="div"
              count={groups.total}
              page={Math.min(groups.page, Math.max(1, groups.totalPages)) - 1}
              onPageChange={(_, next) => setPage(next + 1)}
              rowsPerPage={pageSize}
              onRowsPerPageChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              rowsPerPageOptions={[10, 20, 50, 100]}
            />
          }
        />
      )}

      {open && (
        <GroupDialog
          group={open.group}
          onClose={() => setOpen(null)}
          onSaved={(message) => {
            setOpen(null);
            succeed(message);
            void load();
          }}
        />
      )}
      {feedback}
    </Box>
  );
}
