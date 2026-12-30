// Administration → Access review (mocks access-control/12, 13 and 15, #1384):
// every item that can be shared, its owner and who can reach it. What differs
// between the kinds of items is in `KINDS`; nothing here names a kind.
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import PolicyOutlinedIcon from '@mui/icons-material/PolicyOutlined';
import { Box, Button, Menu, MenuItem, Paper, TablePagination, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { getAccessReview, type AccessReviewPage, type AccessReviewRow } from '../../../services/accessReview';
import type { GrantLevel } from '../../../types';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, type Column } from '../../../ui';
import { AccessChip, LEVEL_LABEL } from '../../access/AccessChip';
import { ChangeOwnerDialog } from '../../access/ChangeOwnerDialog';
import { peopleText } from '../../access/PrincipalParts';
import { KINDS, ShareDialog, kindLabel } from '../../access/ShareDialog';
import { useSaveFeedback } from '../../settings/useSaveFeedback';
import { AccessReviewFilterBar, useNamedSubject } from './AccessReviewFilterBar';
import { PAGE_SIZES, type AccessReviewAddress } from './useAccessReviewAddress';

const ownerText = ({ type, owner }: AccessReviewRow) => (!KINDS[type].owned ? null : owner ? (owner.displayName ?? 'Name not known') : 'No owner');

const GrantLine = ({ name, level }: { name: string; level: GrantLevel }) => (
  <>
    {name}{' '}
    <Box component="span" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>
      · {LEVEL_LABEL[level]}
    </Box>
  </>
);

function WhoHasAccess({ row }: { row: AccessReviewRow }) {
  const { everyone, grants, grantCount } = row;
  if (!everyone && grantCount === 0) return <AccessChip access={{ level: 'owner', owner: null, shared: 'private' }} />;
  const more = grantCount - grants.length;
  return (
    <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0, minWidth: { md: 208 }, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
      {everyone && (
        <Typography component="li" variant="body2">
          <GrantLine name="Everyone" level={everyone} />
        </Typography>
      )}
      {grants.map(({ id, subject, level }) => (
        <Typography key={id} component="li" variant="body2">
          <GrantLine name={subject.name} level={level} />
        </Typography>
      ))}
      {more > 0 && (
        <Typography component="li" variant="body2" color="text.secondary">
          and {more.toLocaleString('en-US')} more
        </Typography>
      )}
    </Box>
  );
}

type Task = 'share' | 'owner';

function ManageMenu({ row, onChoose }: { row: AccessReviewRow; onChoose: (task: Task) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const id = useId();
  const choose = (task: Task) => {
    setAnchor(null);
    onChoose(task);
  };
  return (
    <>
      <Button
        size="small"
        endIcon={<ArrowDropDownIcon />}
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-label={`Manage ${row.name}`}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-controls={anchor ? id : undefined}
        sx={{ minHeight: 44, flexShrink: 0 }}
      >
        Manage
      </Button>
      <Menu id={id} anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        <MenuItem onClick={() => choose('share')} sx={{ minHeight: 44 }}>
          Share
        </MenuItem>
        {KINDS[row.type].owned && (
          <MenuItem onClick={() => choose('owner')} sx={{ minHeight: 44 }}>
            Change owner
          </MenuItem>
        )}
      </Menu>
    </>
  );
}

const anyFilter = (filters: AccessReviewAddress['filters']) => Object.values(filters).some((value) => value !== undefined);

export function AccessReviewList({ address }: { address: AccessReviewAddress }) {
  const { filters, page, pageSize, setFilters, setPage, clear } = address;
  const { succeed, feedback } = useSaveFeedback();
  const [review, setReview] = useState<AccessReviewPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ row: AccessReviewRow; task: Task } | null>(null);
  const subject = useNamedSubject(filters.subjectKind && filters.subjectId ? { kind: filters.subjectKind, id: filters.subjectId } : null);

  const asked = useRef<AbortController>();
  const load = useCallback(async () => {
    asked.current?.abort();
    const stop = new AbortController();
    asked.current = stop;
    setError(null);
    try {
      const next = await getAccessReview({ ...filters, page, pageSize }, stop.signal);
      if (stop.signal.aborted) return;
      setReview(next);
      // Fewer pages than when the address was made
      if (next.items.length === 0 && page > 1) setPage(Math.max(1, next.totalPages));
    } catch (err) {
      if (stop.signal.aborted) return;
      // A list of other filters must not stand under these
      setReview(null);
      setError(err instanceof Error ? err.message : 'The access review could not be loaded.');
    }
  }, [filters, page, pageSize, setPage]);

  useEffect(() => {
    void load();
    return () => asked.current?.abort();
  }, [load]);

  const manage = (row: AccessReviewRow) => <ManageMenu row={row} onChoose={(task) => setOpen({ row, task })} />;

  const columns: Column<AccessReviewRow>[] = [
    {
      key: 'item',
      header: 'Item',
      render: (row) => (
        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
          {row.name}
        </Typography>
      ),
    },
    { key: 'type', header: 'Type', render: (row) => kindLabel(row.type) },
    { key: 'owner', header: 'Owner', render: (row) => ownerText(row) ?? '-' },
    { key: 'access', header: 'Who has access', render: (row) => <WhoHasAccess row={row} /> },
    { key: 'people', header: 'People', align: 'right', render: (row) => row.peopleCount.toLocaleString('en-US') },
    { key: 'manage', header: <Box component="span" sx={visuallyHidden}>Actions</Box>, align: 'right', render: manage },
  ];

  const filtered = anyFilter(filters);
  const clearAction = { key: 'clear', label: 'Clear filters', onClick: clear };

  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <AccessReviewFilterBar address={address} subject={subject} />
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Administrators reach everything, so they are not counted here.
      </Typography>

      <ErrorBanner error={error} onRetry={() => void load()} />

      {!review ? (
        !error && <ListSkeleton rows={4} />
      ) : review.total === 0 ? (
        !subject.active ? (
          <EmptyState Icon={PolicyOutlinedIcon} title={`${subject.value?.name} is disabled`} body="A disabled person cannot sign in and reaches nothing." action={clearAction} />
        ) : (
          <EmptyState
            Icon={PolicyOutlinedIcon}
            title={filtered ? 'Nothing matches these filters' : 'Nothing to share yet'}
            body={filtered ? undefined : 'Connections, semantic models, ontologies and AI models appear here once they are made.'}
            action={filtered ? clearAction : undefined}
          />
        )
      ) : (
        <ResponsiveList
          aria-label="Access review"
          items={review.items}
          columns={columns}
          getKey={(row) => `${row.type}:${row.id}`}
          renderCard={(row) => (
            <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
              <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{row.name}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5, overflowWrap: 'anywhere' }}>
                {[kindLabel(row.type), ownerText(row)].filter(Boolean).join(' · ')}
              </Typography>
              <WhoHasAccess row={row} />
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 0.5, mb: -1, mr: -0.5 }}>
                <Typography variant="body2" color="text.secondary">
                  {peopleText(row.peopleCount)}
                </Typography>
                {manage(row)}
              </Box>
            </Paper>
          )}
          footer={
            <TablePagination
              component="div"
              count={review.total}
              page={Math.min(review.page, Math.max(1, review.totalPages)) - 1}
              onPageChange={(_, next) => setPage(next + 1)}
              rowsPerPage={pageSize}
              onRowsPerPageChange={(e) => setFilters({ pageSize: e.target.value })}
              rowsPerPageOptions={PAGE_SIZES}
            />
          }
        />
      )}

      {open?.task === 'share' && <ShareDialog type={open.row.type} id={open.row.id} name={open.row.name} onClose={() => setOpen(null)} onChanged={() => void load()} />}
      {open?.task === 'owner' && (
        <ChangeOwnerDialog
          type={open.row.type}
          id={open.row.id}
          name={open.row.name}
          owner={open.row.owner}
          onClose={() => setOpen(null)}
          onChanged={(person) => {
            setOpen(null);
            succeed(`${person.name} now owns “${open.row.name}”`);
            void load();
          }}
        />
      )}
      {feedback}
    </Paper>
  );
}
