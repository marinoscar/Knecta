/**
 * The Data gaps tab of an ontology (#1235): what the business model describes
 * and no data is mapped to, most asked for first, for everyone who may view
 * the ontology. Every number comes from `GET /ontologies/:id/data-gaps`; only
 * the length of a bar is worked out here. Counts only: never a question or a
 * person.
 */
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import BusinessIcon from '@mui/icons-material/BusinessCenterOutlined';
import DoneAllIcon from '@mui/icons-material/DoneAll';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import FilterAltOffIcon from '@mui/icons-material/FilterAltOffOutlined';
import { Alert, Box, Button, CardActionArea, Link, Menu, MenuItem, Paper, TextField, Typography } from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { usePermissions } from '../../../hooks/usePermissions';
import { downloadDataGaps, getDataGaps } from '../../../services/dataGaps';
import type { DataGapRow, DataGapsExportFormat, DataGapsPage, DataGapSort } from '../../../types/dataGaps';
import { EmptyState, ErrorBanner, ListSkeleton, RelativeTime, ResponsiveList, type Column } from '../../../ui';
import { saveBlob } from '../../../utils/saveBlob';
import { Pager } from '../../answers/Pager';
import { rebuildUsagePath } from '../../answers/paths';
import { Tile } from '../../answers/Tile';
import { useSaveFeedback } from '../../settings/useSaveFeedback';
import { KIND_LABELS, PERIODS, useDataGapsAddress } from './useDataGapsAddress';

const NOT_ASKED = 'Not asked yet';
const NONE = '–';
const TOUCH = { minHeight: { xs: 44, md: 40 } } as const;
const SORT_LABELS: Record<DataGapSort, string> = { questions: 'Most questions', people: 'Most people', lastAsked: 'Last asked', name: 'Name' };
const NOT_RECORDED = {
  usage_off: 'Recording of question usage is switched off, so this list cannot say how often an item was asked for. An administrator can switch it on in Administration, under Answers.',
  nothing_recorded: 'No question has been recorded for this ontology yet. The counts appear after the first one.',
} as const;

const number = (n: number) => n.toLocaleString();
const people = (n: number) => `${number(n)} ${n === 1 ? 'person' : 'people'}`;

function Select({ label, value, options, onChange }: { label: string; value: string; options: ReadonlyArray<readonly [string, string]>; onChange: (value: string) => void }) {
  return (
    <TextField
      select
      fullWidth
      size="small"
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      SelectProps={{ displayEmpty: true }}
      InputLabelProps={{ shrink: true }}
      sx={{ '& .MuiInputBase-root': TOUCH }}
    >
      {options.map(([v, text]) => (
        <MenuItem key={v} value={v} sx={{ minHeight: 44 }}>
          {text}
        </MenuItem>
      ))}
    </TextField>
  );
}

/** A bar as long as its share of the largest number listed, and the number. */
function Questions({ questions, most }: { questions: number | null; most: number }) {
  if (questions === null) return <>{NONE}</>;
  if (questions === 0) {
    return (
      <Typography variant="body2" component="span" color="text.secondary">
        {NOT_ASKED}
      </Typography>
    );
  }
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
      <Box aria-hidden sx={{ flex: '1 1 auto', minWidth: 60, height: 8, borderRadius: 1, bgcolor: 'action.selected', overflow: 'hidden' }}>
        <Box sx={{ height: '100%', width: `${Math.max(4, (questions / most) * 100)}%`, borderRadius: 1, bgcolor: 'secondary.main' }} />
      </Box>
      <Typography variant="body2" component="span" sx={{ minWidth: 28, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
        {number(questions)}
      </Typography>
    </Box>
  );
}

function GapCard({ gap, most, counts, onOpen }: { gap: DataGapRow; most: number; counts: boolean; onOpen: () => void }) {
  const about = [KIND_LABELS[gap.kind], gap.domain].filter(Boolean).join(' · ');
  return (
    <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
      <CardActionArea onClick={onOpen} sx={{ p: 1.5, minHeight: 44 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 1.5 }}>
          <Typography component="span" sx={{ fontWeight: 500, minWidth: 0, overflowWrap: 'anywhere' }}>
            {gap.displayName}
          </Typography>
          {!!gap.people && (
            <Typography variant="body2" component="span" color="text.secondary" sx={{ flex: 'none' }}>
              {people(gap.people)}
            </Typography>
          )}
        </Box>
        <Typography variant="body2" component="span" color="text.secondary" sx={{ display: 'block' }}>
          {about}
          {gap.lastAskedAt && (
            <>
              {' · '}
              <RelativeTime value={gap.lastAskedAt} prefix="last asked" interactive={false} />
            </>
          )}
        </Typography>
        {counts && (
          <Box sx={{ mt: 0.75 }}>
            <Questions questions={gap.questions} most={most} />
          </Box>
        )}
      </CardActionArea>
    </Paper>
  );
}

/** Under the totals. The rebuild is the administrator's, and finds only the concepts of answers that still exist. */
function OlderAnswers({ ontologyId }: { ontologyId: string }) {
  const { hasPermission } = usePermissions();
  return (
    <Box sx={{ mt: 1.5, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
      <Typography variant="body2" color="text.secondary">
        Answers from before data gaps were recorded are not counted.
      </Typography>
      {hasPermission('data_agent:diagnostics') && (
        <Link component={RouterLink} to={rebuildUsagePath(ontologyId)} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, md: 24 } }}>
          Rebuild usage to add the concepts they needed
        </Link>
      )}
    </Box>
  );
}

function columnsOf(most: number, counts: boolean): Column<DataGapRow>[] {
  return [
    { key: 'item', header: 'Business item', render: (g) => <Box sx={{ fontWeight: 500, py: 0.75 }}>{g.displayName}</Box> },
    { key: 'kind', header: 'Kind', render: (g) => KIND_LABELS[g.kind] },
    { key: 'domain', header: 'Domain', render: (g) => g.domain ?? NONE },
    ...(counts
      ? ([
          { key: 'questions', header: 'Questions that needed it', width: 300, render: (g) => <Box sx={{ minWidth: 200 }}><Questions questions={g.questions} most={most} /></Box> },
          { key: 'people', header: 'People', align: 'right', render: (g) => (g.people ? number(g.people) : NONE) },
          { key: 'last', header: 'Last asked', render: (g) => (g.lastAskedAt ? <RelativeTime value={g.lastAskedAt} /> : NONE) },
        ] as Column<DataGapRow>[])
      : []),
  ];
}

export interface DataGapsPanelProps {
  ontologyId: string;
  /** Opens an item in the concept drawer. */
  onOpen: (gap: DataGapRow) => void;
  /** Bumped when the business layer changed: the list is read again. */
  reloadKey?: number;
  /**
   * Slot for "Connect data" (BF.10, #1237), before the period: the page gives
   * the button only to a person who may connect a semantic model. Nothing is
   * shown without it.
   */
  connectData?: ReactNode;
}

export default function DataGapsPanel({ ontologyId, onOpen, reloadKey = 0, connectData }: DataGapsPanelProps) {
  const { period, domain, kind, sort, page, filters, setFilters, setPage } = useDataGapsAddress();
  const [list, setList] = useState<DataGapsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [downloading, setDownloading] = useState(false);
  const { succeed, fail, feedback } = useSaveFeedback();

  // Another page or filter keeps the list on screen until its answer comes.
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(null);
    getDataGaps(ontologyId, { ...filters, page })
      .then((next) => current && setList(next))
      .catch((err) => {
        if (!current) return;
        setList(null);
        setError(err instanceof Error && err.message ? err.message : 'Failed to load the data gaps');
      })
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [ontologyId, filters, page, reloadKey, attempt]);

  // Items got data while a later page was open: the last page there is.
  const beyond = list !== null && !loading && list.items.length === 0 && list.total > 0 && page > list.totalPages;
  useEffect(() => {
    if (beyond && list) setPage(list.totalPages);
  }, [beyond, list, setPage]);

  const download = async (format: DataGapsExportFormat) => {
    setMenu(null);
    setDownloading(true);
    try {
      const file = await downloadDataGaps(ontologyId, filters, format);
      saveBlob(file.blob, file.filename);
      succeed('Data gaps downloaded');
    } catch (err) {
      fail(err, 'Failed to download the data gaps');
    } finally {
      setDownloading(false);
    }
  };

  const summary = list?.summary;
  const noItems = summary?.allItems === 0;
  const noGaps = !noItems && summary?.withoutData === 0;
  const hasGaps = summary !== undefined && !noItems && !noGaps;
  const counts = list?.countsRecorded ?? false;
  // While recording is off there are no counts to add to, and no rebuild.
  const older = (summary?.olderAnswersNotCounted ?? false) && list?.countsReason !== 'usage_off';
  const inPeriod = `in the last ${period} days`;
  const domains = list ? (domain && !list.domains.includes(domain) ? [...list.domains, domain] : list.domains) : [];
  const most = Math.max(1, ...(list?.items ?? []).map((g) => g.questions ?? 0));

  return (
    <Box component="section" aria-labelledby="data-gaps-title" sx={{ pt: 1, minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, justifyContent: 'space-between', alignItems: { md: 'flex-start' }, gap: 2 }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography id="data-gaps-title" variant="h6" component="h2">
            What your business needs and the data does not have
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {counts && sort === 'questions' ? 'Most asked for first. ' : ''}Use it to decide which data to bring in next.
          </Typography>
        </Box>
        {hasGaps && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, flex: 'none' }}>
            {connectData}
            <Box sx={{ width: { xs: 'auto', md: 180 }, flex: { xs: '1 1 140px', md: 'none' } }}>
              <Select label="Period" value={period} options={PERIODS.map((p) => [p, `Last ${p} days`] as const)} onChange={(v) => setFilters({ period: v })} />
            </Box>
            <Button
              variant="outlined"
              startIcon={<FileDownloadOutlinedIcon />}
              endIcon={<ArrowDropDownIcon />}
              aria-haspopup="menu"
              aria-expanded={menu ? 'true' : undefined}
              disabled={downloading || list?.total === 0}
              onClick={(e) => setMenu(e.currentTarget)}
              sx={{ ...TOUCH, flex: { xs: '1 1 140px', md: 'none' }, whiteSpace: 'nowrap' }}
            >
              Download list
            </Button>
            <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
              <MenuItem onClick={() => void download('xlsx')} sx={{ minHeight: 44 }}>
                Excel (.xlsx)
              </MenuItem>
              <MenuItem onClick={() => void download('csv')} sx={{ minHeight: 44 }}>
                CSV
              </MenuItem>
            </Menu>
          </Box>
        )}
      </Box>

      <Box sx={{ mt: 2 }} aria-busy={loading}>
        <ErrorBanner error={error} onRetry={() => setAttempt((n) => n + 1)} />
        {!list && loading && <ListSkeleton rows={6} />}
        {noItems && <EmptyState Icon={BusinessIcon} title="No concepts yet" body="Describe the business first. Each concept, attribute and relationship is listed here until data is mapped to it." />}
        {noGaps && <EmptyState Icon={DoneAllIcon} title="Every item has data" body="Data is mapped to every concept, attribute and relationship of the business model." />}

        {list && hasGaps && (
          <>
            <Box component="section" aria-label="Totals" sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(3, minmax(0, 1fr))' }, gap: { xs: 1.5, sm: 2 }, '& > :first-of-type': { gridColumn: { xs: '1 / -1', md: 'auto' } } }}>
              <Tile label="Items with no data" value={`${number(list.summary.withoutData)} of ${number(list.summary.allItems)}`} caption="concepts, attributes and relationships" />
              <Tile label="Questions with no full answer" value={list.summary.questions === null ? NONE : number(list.summary.questions)} caption={list.summary.questions === null ? 'not recorded' : inPeriod} />
              <Tile label="People who asked" value={list.summary.people === null ? NONE : number(list.summary.people)} caption={list.summary.people === null ? 'not recorded' : inPeriod} />
            </Box>

            {older && <OlderAnswers ontologyId={ontologyId} />}
            {!counts && !older && (
              <Alert severity="info" sx={{ mt: 2 }}>
                {NOT_RECORDED[list.countsReason ?? 'nothing_recorded']}
              </Alert>
            )}

            <Box component="section" aria-label="Filters" sx={{ mt: 2.5, mb: 2, display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(3, minmax(0, 220px))' }, gap: 1.5 }}>
              <Select label="Domain" value={domain} options={[['', 'All domains'], ...domains.map((d) => [d, d] as const)]} onChange={(v) => setFilters({ domain: v })} />
              <Select label="Kind" value={kind} options={[['', 'All kinds'], ...Object.entries(KIND_LABELS)]} onChange={(v) => setFilters({ kind: v })} />
              {counts && (
                <Box sx={{ gridColumn: { xs: '1 / -1', md: 'auto' } }}>
                  <Select label="Order" value={sort} options={Object.entries(SORT_LABELS)} onChange={(v) => setFilters({ sort: v })} />
                </Box>
              )}
            </Box>

            {list.items.length === 0 ? (
              !beyond && <EmptyState Icon={FilterAltOffIcon} title="No item matches these filters" action={{ key: 'clear', label: 'Clear filters', onClick: () => setFilters({ domain: '', kind: '' }) }} />
            ) : (
              <ResponsiveList
                items={list.items}
                columns={columnsOf(most, counts)}
                getKey={(g) => `${g.kind}:${g.name}`}
                aria-label="Data gaps"
                onRowClick={onOpen}
                renderCard={(g) => <GapCard gap={g} most={most} counts={counts} onOpen={() => onOpen(g)} />}
                footer={<Pager noun="data gaps" list={list} disabled={loading} onPage={setPage} />}
              />
            )}
          </>
        )}

        {list && !noItems && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5, overflowWrap: 'anywhere' }}>
            {hasGaps && counts && 'One question can need several items, so the counts can add up to more than the total. '}
            This page shows counts only, never who asked or the text of a question.
          </Typography>
        )}
      </Box>
      {feedback}
    </Box>
  );
}
