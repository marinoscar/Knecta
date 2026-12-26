// "Rebuild usage" on Answers → Settings (QU.8, #1059; docs/specs/QUESTION-USAGE.md,
// "Settings"): choose an ontology, start the rebuild and follow it. The ontology
// is kept in the address, so a reload finds a running rebuild again.
import { Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';

import { getOntologies } from '../../services/api';
import type { Ontology } from '../../types';
import { ConnectionNotice, ErrorBanner, StepProgressCard, useConfirm, useDisplayTimeZone } from '../../ui';
import { Elapsed } from '../ontologies/build/OntologyBuildCard';
import { Count } from './QuestionGroups';
import { REBUILD_TEXT, rebuildCardText, rebuildCounts } from './rebuildText';
import { useAnswersAddress } from './useAnswersAddress';
import { useUsageRebuild, type UsageRebuilds } from './useUsageRebuild';

function RebuildCard({ rebuild }: { rebuild: UsageRebuilds }) {
  // The status names a time as text: render again when the zone changes.
  useDisplayTimeZone();
  const confirm = useConfirm();
  const { job, live, busy, failing, lastSuccessAt, cancel } = rebuild;
  if (!job) return null;
  const { progress } = job;
  const text = rebuildCardText(job);
  const askCancel = async () => {
    const agreed = await confirm({
      title: 'Cancel the rebuild?',
      body: 'The records it has written so far stay. Rebuild again later to add the others.',
      confirmLabel: 'Cancel the rebuild',
      cancelLabel: 'Keep going',
      destructive: true,
    });
    if (agreed) await cancel();
  };
  return (
    <Box sx={{ mt: 2, '& > section': { mb: 0 } }}>
      <StepProgressCard
        label="Usage rebuild"
        notice={failing ? <ConnectionNotice>{REBUILD_TEXT.connectionLost}</ConnectionNotice> : undefined}
        lastUpdateAt={lastSuccessAt}
        title={text.title}
        status={text.status}
        statusExtra={live ? <Elapsed since={progress.startedAt} /> : null}
        tone={text.tone}
        percent={live ? progress.percent : undefined}
        percentLabel="Progress of the rebuild"
        // One step only: the title names it, and its counts are below.
        steps={[]}
        stepsLabel="Steps of the rebuild"
        footer={[(live || progress.counts.skipped > 0) && REBUILD_TEXT.skipped, live && REBUILD_TEXT.leave].filter(Boolean).join(' ') || null}
        actions={
          live ? (
            <Button variant="outlined" color="inherit" disabled={busy || !progress.canCancel} onClick={() => void askCancel()} sx={{ width: { xs: '100%', sm: 'auto' } }}>
              {progress.canCancel ? 'Cancel' : 'Cancelling…'}
            </Button>
          ) : undefined
        }
      >
        <Typography variant="body2" color="text.secondary" component="div" sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, mt: 2 }}>
          {rebuildCounts(job).map(([figure, words]) => (
            <Count key={words} value={figure}>
              {words}
            </Count>
          ))}
        </Typography>
      </StepProgressCard>
    </Box>
  );
}

/** `off`: why it cannot be used, or null. Its routes answer 404 then. */
export function RebuildUsage({ off }: { off: string | null }) {
  const { ontologyId: asked, setValues } = useAnswersAddress();
  const [ontologies, setOntologies] = useState<Ontology[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setListError(null);
    getOntologies({ pageSize: 100, sortBy: 'name', sortOrder: 'asc' })
      .then((res) => {
        if (!cancelled) setOntologies(res.items.filter((o) => o.status !== 'deleting'));
      })
      .catch((err) => {
        if (!cancelled) setListError(err instanceof Error && err.message ? err.message : 'Failed to load the ontologies');
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  // The one the address names, else the only one there is.
  const chosen = ontologies?.find((o) => o.id === asked) ?? (ontologies?.length === 1 ? ontologies[0] : undefined);
  const rebuild = useUsageRebuild(!off && chosen ? chosen.id : null);

  return (
    <>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: '72ch' }}>
        {REBUILD_TEXT.body}
      </Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1.5, mt: 2, alignItems: { sm: 'flex-start' } }}>
        <TextField
          select
          size="small"
          label="Ontology"
          value={chosen?.id ?? ''}
          onChange={(e) => setValues({ ontology: e.target.value })}
          disabled={!ontologies || off !== null}
          helperText={ontologies?.length === 0 ? 'No ontology yet' : undefined}
          sx={{ width: { sm: 260 }, '& .MuiInputBase-root': { minHeight: 44 } }}
        >
          {(ontologies ?? []).map((o) => (
            <MenuItem key={o.id} value={o.id} sx={{ minHeight: 44 }}>
              {o.name}
            </MenuItem>
          ))}
        </TextField>
        <Button
          variant="outlined"
          onClick={() => void rebuild.start()}
          disabled={off !== null || !chosen || rebuild.loading || rebuild.busy || rebuild.live}
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
        >
          Rebuild usage
        </Button>
      </Stack>
      {off && (
        <Typography variant="body2" sx={{ mt: 1.5 }}>
          {off}
        </Typography>
      )}
      {(listError || rebuild.error) && (
        <Box sx={{ mt: 2 }}>
          {/* After a failed start or cancel the button is the way to try again; a failed read has none. */}
          <ErrorBanner error={listError ?? rebuild.error} onRetry={listError ? () => setAttempt((n) => n + 1) : rebuild.job ? undefined : rebuild.reload} />
        </Box>
      )}
      <RebuildCard rebuild={rebuild} />
    </>
  );
}
