/**
 * The change history of a semantic model or of a business layer (#1173, epic
 * #1146; docs/specs/CHANGE-HISTORY.md, "The screens"): every recorded version,
 * newest first, with its filters in the address. It only reads. Opening,
 * comparing and restoring a version come in through `renderAction` and `tools`
 * (`RestorableHistory` gives them).
 */
import { History as HistoryIcon } from '@mui/icons-material';
import { Box, Card, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useEffect, type ReactNode } from 'react';

import type { HistoryPage, HistorySubject, HistoryVersion } from '../../services/changeHistory';
import { DateTime, EmptyState, ErrorBanner, ListSkeleton, RelativeTime, ResponsiveList, TimeZoneNote, type Column } from '../../ui';
import { Pager } from '../answers/Pager';
import { HistoryFilters } from './HistoryFilters';
import { PERIOD_LABELS, useHistoryAddress } from './useHistoryAddress';
import { useHistoryAuthors, useHistoryPage } from './useHistoryPage';
import { VersionActor, WhatChanged } from './VersionParts';
import { VersionChips } from './VersionChips';
import { SUBJECT_NOUN, elementsText } from './versionSentence';

export interface HistoryListProps {
  subject: HistorySubject;
  /** The version now: when it changes, the list is read again. */
  currentVersion?: number;
  /** The same, for a page that does not know the version. */
  reloadKey?: number;
  /** Beside the introduction, such as "Compare two versions". */
  tools?: ReactNode;
  /** The last cell of a row and the foot of a card, such as "View" or "Restore". */
  renderAction?: (version: HistoryVersion) => ReactNode;
  /** The version whose panel is open. */
  selected?: number | null;
}

function VersionCard({ version, subject, action, highlighted }: { version: HistoryVersion; subject: HistorySubject; action: ReactNode; highlighted: boolean }) {
  return (
    <Card variant="outlined" sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1, ...(highlighted ? { borderColor: 'primary.main' } : {}) }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <Typography component="span" sx={{ fontWeight: 700 }}>
          v{version.version}
        </Typography>
        <VersionChips version={version} />
      </Box>
      <WhatChanged version={version} layer={subject.layer} />
      <Box sx={{ typography: 'body2' }}>
        <VersionActor version={version} />
      </Box>
      <Typography variant="body2" color="text.secondary" component="div">
        <RelativeTime value={version.createdAt} /> · {elementsText(version)}
      </Typography>
      {action}
    </Card>
  );
}

/** When history starts, and what is kept. */
function Kept({ page, layer }: { page: HistoryPage; layer: HistorySubject['layer'] }) {
  return (
    <Typography variant="body2" color="text.secondary" component="div" sx={{ mt: 1 }}>
      {page.historyStartsAt && (
        <>
          History starts <DateTime value={page.historyStartsAt} format="date" />.{' '}
        </>
      )}
      {page.retentionDays > 0
        ? `History is kept for ${page.retentionDays.toLocaleString('en-US')} ${page.retentionDays === 1 ? 'day' : 'days'}. ${
            layer === 'model' ? 'Pinned versions and the versions an ontology was built from are kept for good.' : 'Pinned versions are kept for good.'
          }`
        : 'Every version is kept for good.'}
    </Typography>
  );
}

export function HistoryList({ subject, currentVersion, reloadKey, tools, renderAction, selected = null }: HistoryListProps) {
  const { layer } = subject;
  const noun = SUBJECT_NOUN[layer];
  const { filters, page, query, setFilters, clearFilters, setPage } = useHistoryAddress();
  const readKey = `${currentVersion} ${reloadKey}`;
  const { data, loading, error, reload } = useHistoryPage(subject, query, readKey);
  const authors = useHistoryAuthors(subject, readKey);

  // A page past the end, from an old link or after versions were removed.
  const lastPage = data && !loading && data.items.length === 0 && data.total > 0 ? data.totalPages : null;
  useEffect(() => {
    if (lastPage !== null && page > lastPage) setPage(lastPage);
  }, [lastPage, page, setPage]);

  const isHighlighted = (v: HistoryVersion) => (selected === null ? v.current : v.version === selected);
  const columns: Column<HistoryVersion>[] = [
    {
      key: 'version',
      header: 'Version',
      width: 170,
      render: (v) => (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, whiteSpace: 'normal', width: 170 }}>
          <Box component="span" sx={{ fontWeight: 700 }}>
            v{v.version}
          </Box>
          <VersionChips version={v} />
        </Box>
      ),
    },
    { key: 'what', header: 'What changed', grow: true, render: (v) => <WhatChanged version={v} layer={layer} /> },
    { key: 'who', header: 'Who', render: (v) => <VersionActor version={v} /> },
    { key: 'when', header: 'When', render: (v) => <RelativeTime value={v.createdAt} /> },
    { key: 'elements', header: 'Elements', hideBelow: 'lg', render: elementsText },
    ...(renderAction ? [{ key: 'action', header: <Box component="span" sx={visuallyHidden}>Actions</Box>, render: renderAction }] : []),
  ];

  const filtered = filters.person !== '' || filters.type !== '' || filters.element !== '';
  const empty = () => {
    if (!data?.historyStartsAt || (!filtered && filters.period === 'all')) {
      return <EmptyState Icon={HistoryIcon} title="No history yet" body={`The first change to this ${noun} starts its history.`} />;
    }
    const showAll = { key: 'all', label: 'Show all time', onClick: () => setFilters({ period: 'all' }) };
    if (!filtered) return <EmptyState Icon={HistoryIcon} title={`No changes in the ${PERIOD_LABELS[filters.period].toLowerCase()}`} body="Older versions can still be there." action={showAll} />;
    return (
      <EmptyState
        Icon={HistoryIcon}
        title="No versions match"
        body="No recorded version matches these filters."
        action={{ key: 'clear', label: 'Clear filters', onClick: clearFilters }}
        secondary={filters.period === 'all' ? undefined : showAll}
      />
    );
  };

  return (
    <Box component="section" aria-label="History" sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
        <Typography color="text.secondary">
          Every change to this {noun}, who made it and what it changed.
        </Typography>
        {tools}
      </Box>
      <HistoryFilters layer={layer} filters={filters} authors={authors} onChange={setFilters} onClear={clearFilters} />
      <TimeZoneNote />
      <ErrorBanner error={error} onRetry={reload} />
      {!data && loading && <ListSkeleton rows={6} />}
      {data && (
        <Box aria-busy={loading} sx={{ opacity: loading ? 0.6 : 1 }}>
          {data.items.length > 0 && (
            <ResponsiveList
              aria-label="Versions"
              items={data.items}
              columns={columns}
              getKey={(v) => String(v.version)}
              isHighlighted={isHighlighted}
              renderCard={(v) => <VersionCard version={v} subject={subject} action={renderAction?.(v)} highlighted={isHighlighted(v)} />}
              footer={<Pager noun="versions" list={data} disabled={loading} onPage={setPage} />}
            />
          )}
          {data.items.length === 0 && data.total === 0 && !loading && !error && empty()}
          <Kept page={data} layer={layer} />
        </Box>
      )}
    </Box>
  );
}
