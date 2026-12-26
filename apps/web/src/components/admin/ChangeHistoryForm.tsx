// Change history (mock 08 of docs/ux/mocks/change-history, #1172): the
// `changeHistory` group of the system settings, what is always kept, what is
// stored, and who can do what.
import CheckIcon from '@mui/icons-material/Check';
import { Alert, Box, Button, Paper, Skeleton, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { parseWholeNumber } from '../../config/aiUsageLimits';
import {
  CHANGE_HISTORY_DEFAULTS,
  FULL_COPY_RANGE,
  HISTORY_RETENTION_RANGE,
  fullCopyError,
  historyRetentionError,
} from '../../config/changeHistoryLimits';
import { getChangeHistoryStats, type ChangeHistoryStats } from '../../services/changeHistoryStats';
import type { ChangeHistorySystemSettings } from '../../types';
import { useConfirm } from '../../ui';
import { formatBytes } from '../../utils/formatBytes';
import { StatTile } from '../ai-usage/StatTile';
import { shortensHistory } from './retentionDays';
import { WholeNumberField } from './WholeNumberField';

export interface ChangeHistoryFormProps {
  settings: Partial<ChangeHistorySystemSettings> | undefined;
  onSave: (value: ChangeHistorySystemSettings) => Promise<void>;
  disabled?: boolean;
}

const ALWAYS_KEPT = [
  'The current version',
  'A version someone pinned or named',
  'The version each ontology build was made from',
  'The version just before an import or a restore',
];

const TEXT_WIDTH = '72ch';

function Card({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Paper component="section" variant="outlined" aria-labelledby={id} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography id={id} variant="h6" component="h2" gutterBottom>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

function RetentionCard({ settings, onSave, disabled }: ChangeHistoryFormProps) {
  const confirm = useConfirm();
  const current: ChangeHistorySystemSettings = { ...CHANGE_HISTORY_DEFAULTS, ...settings };
  const [days, setDays] = useState(String(current.retentionDays));
  const [copyEvery, setCopyEvery] = useState(String(current.fullCopyEvery));
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setDays(String(current.retentionDays));
    setCopyEvery(String(current.fullCopyEvery));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const daysError = historyRetentionError(days);
  const copyError = fullCopyError(copyEvery);
  const next: ChangeHistorySystemSettings = {
    retentionDays: parseWholeNumber(days) ?? current.retentionDays,
    fullCopyEvery: parseWholeNumber(copyEvery) ?? current.fullCopyEvery,
  };
  const hasChanges = next.retentionDays !== current.retentionDays || next.fullCopyEvery !== current.fullCopyEvery;
  const { min, max } = HISTORY_RETENTION_RANGE;

  const handleSave = async () => {
    if (shortensHistory(current.retentionDays, next.retentionDays)) {
      const kept = `${next.retentionDays.toLocaleString()} days`;
      const agreed = await confirm({
        title: `Keep history for ${kept} only?`,
        body: `Versions older than ${kept} are deleted at the next daily run. This cannot be undone. The versions listed under “Always kept” stay, and no semantic model or ontology changes.`,
        confirmLabel: 'Shorten the history',
        destructive: true,
      });
      if (!agreed) return;
    }
    setIsSaving(true);
    try {
      await onSave(next);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card title="Retention">
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3, maxWidth: TEXT_WIDTH }}>
        Every change to a semantic model or a business ontology is recorded as a version. Once a day, versions older than the limit
        below are deleted for good.
      </Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, gap: 2 }}>
        <WholeNumberField
          label="Keep history for (days)"
          value={days}
          onChange={setDays}
          disabled={disabled}
          error={daysError !== null}
          helperText={
            daysError ??
            (next.retentionDays === 0
              ? 'Everything is kept: no version is deleted because of its age.'
              : `0 keeps everything. Between ${min} and ${max.toLocaleString()} otherwise.`)
          }
          fullWidth
        />
        <WholeNumberField
          label="Full copy every (versions)"
          value={copyEvery}
          onChange={setCopyEvery}
          disabled={disabled}
          error={copyError !== null}
          helperText={copyError ?? `From ${FULL_COPY_RANGE.min} to ${FULL_COPY_RANGE.max}. In between, only the changed elements are stored.`}
          fullWidth
        />
      </Box>
      <Button
        variant="contained"
        onClick={() => void handleSave()}
        disabled={disabled || !hasChanges || daysError !== null || copyError !== null || isSaving}
        sx={{ mt: 3, minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
      >
        {isSaving ? 'Saving...' : 'Save Changes'}
      </Button>
    </Card>
  );
}

/** Reads its own numbers: when they cannot be read, the settings above still work. */
function StoredTodayCard() {
  const [stats, setStats] = useState<ChangeHistoryStats | null>(null);
  const [failed, setFailed] = useState(false);
  const turn = useRef(0);

  const load = useCallback(() => {
    const mine = ++turn.current;
    setFailed(false);
    getChangeHistoryStats().then(
      (value) => mine === turn.current && setStats(value),
      () => mine === turn.current && setFailed(true),
    );
  }, []);
  useEffect(() => {
    load();
    return () => {
      turn.current += 1;
    };
  }, [load]);

  const tiles: [string, (s: ChangeHistoryStats) => string][] = [
    ['Versions', (s) => s.versions.toLocaleString()],
    ['Semantic models', (s) => s.semanticModels.toLocaleString()],
    ['Business ontologies', (s) => s.ontologies.toLocaleString()],
    ['In the database', (s) => formatBytes(s.bytes)],
    ['Pinned versions', (s) => s.pinnedVersions.toLocaleString()],
  ];
  return (
    <Card title="Stored today">
      {failed ? (
        <Alert
          severity="warning"
          action={
            <Button color="inherit" onClick={load} sx={{ minHeight: 44 }}>
              Try again
            </Button>
          }
        >
          The numbers could not be read. The settings on this page still work.
        </Alert>
      ) : (
        <Box
          aria-busy={stats === null}
          sx={{ mt: 1, display: 'grid', gap: 2, gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(5, minmax(0, 1fr))' } }}
        >
          {tiles.map(([label, value]) => (
            <StatTile key={label} label={label} value={stats ? value(stats) : <Skeleton width={56} />} />
          ))}
        </Box>
      )}
    </Card>
  );
}

/** Says nothing of where a person's time zone comes from: epic #1145 adds a setting for it. */
function DatesAndTimesCard() {
  return (
    <Card title="Dates and times">
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: TEXT_WIDTH }}>
        Every time is stored in UTC. Each person sees it in their own time zone, and exports and the API always give UTC. The retention above
        counts whole UTC days.
      </Typography>
    </Card>
  );
}

export function ChangeHistoryForm(props: ChangeHistoryFormProps) {
  return (
    <Stack spacing={2}>
      <RetentionCard {...props} />
      <Card title="Always kept, whatever the age">
        <Box component="ul" sx={{ m: 0, mt: 1, p: 0, listStyle: 'none', display: 'grid', gap: 1.5 }}>
          {ALWAYS_KEPT.map((text) => (
            <Box component="li" key={text} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
              <CheckIcon fontSize="small" color="success" aria-hidden />
              <Typography variant="body2">{text}</Typography>
            </Box>
          ))}
        </Box>
      </Card>
      <StoredTodayCard />
      <DatesAndTimesCard />
      <Card title="Who can do what">
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: TEXT_WIDTH }}>
          Anyone who can read a model or an ontology can read its history. Restoring and pinning need the write permission. No AI tool or
          connected app can restore a version.
        </Typography>
      </Card>
    </Stack>
  );
}
