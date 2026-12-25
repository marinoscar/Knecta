/**
 * The banner of the Datasets tab about synonyms: a job that runs or waits for
 * review (#827), else the fields that have none (SMS.4).
 */
import type { ReactNode } from 'react';
import { Box, Button, IconButton, Paper, Typography } from '@mui/material';
import { AutoAwesome as SuggestIcon, Close as CloseIcon } from '@mui/icons-material';
import { CATCHES_UP, ConnectionNotice, JobStatusCompact } from '../../../ui';
import { currentStep, failedWithNothing, failureText, plural, stepOf, waitingFields } from './synonymJob';
import type { SynonymCoverage } from './synonymCoverage';
import type { SynonymJobs } from './useSynonymJob';

export interface SynonymBannerProps {
  coverage: SynonymCoverage;
  document: Record<string, unknown> | null;
  jobs: SynonymJobs;
  onOpen: () => void;
  /** Not offered while a job runs. */
  onHide: () => void;
}

const PAPER = {
  mb: 2,
  p: 2,
  display: 'flex',
  flexDirection: { xs: 'column', sm: 'row' },
  alignItems: { xs: 'stretch', sm: 'center' },
  gap: 2,
  position: 'relative',
} as const;

export function SynonymBanner({ coverage, document, jobs, onOpen, onHide }: SynonymBannerProps) {
  const { job, live, failing, note } = jobs;

  if (job && live) {
    return (
      <>
        {failing && <ConnectionNotice>This does not stop the suggestions. {CATCHES_UP}</ConnectionNotice>}
        <Paper variant="outlined" component="section" aria-label="Synonym suggestions in progress" sx={PAPER}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <JobStatusCompact
              status="running"
              line={['Suggesting synonyms', stepOf(job.progress), currentStep(job.progress)].filter(Boolean).join(' · ')}
              percent={job.progress.percent}
              percentLabel="Progress of the synonym suggestions"
              fullWidth
            />
          </Box>
          <Button onClick={onOpen} sx={{ minHeight: 44, flexShrink: 0 }}>
            See progress
          </Button>
        </Paper>
      </>
    );
  }

  if (coverage.fields === 0) return null;

  // `note`: saved from, or hidden, in this browser
  const waiting = note ? 0 : waitingFields(job, document);
  let text: { label: string; title: string; body: ReactNode; action: string };
  if (job && waiting > 0) {
    text = {
      label: 'Synonym suggestions waiting',
      title: `Synonyms for ${plural(waiting, 'field', 'fields')} are waiting for your review`,
      body:
        job.progress.status === 'completed'
          ? 'Nothing is saved to the model until you save the ones you want. They wait for 24 hours.'
          : 'The request ended early, and these were made before that. Nothing is saved to the model until you save the ones you want. They wait for 24 hours.',
      action: 'Review suggestions',
    };
  } else if (job && !note && failedWithNothing(job)) {
    text = { label: 'Synonym suggestions failed', title: 'Your synonyms could not be suggested', body: failureText(job.progress.errorCode), action: 'Open' };
  } else {
    text = {
      label: 'Fields without synonyms',
      title: `${plural(coverage.fields, 'field', 'fields')} in ${plural(coverage.datasets, 'dataset', 'datasets')} ${coverage.fields === 1 ? 'has' : 'have'} no synonyms`,
      body: 'The Data Agent finds a field by its name, description and synonyms. Get suggestions for all of them, then keep the ones you want.',
      action: 'Suggest synonyms',
    };
  }

  return (
    <Paper variant="outlined" component="section" aria-label={text.label} sx={{ ...PAPER, borderColor: 'primary.main', bgcolor: 'action.hover' }}>
      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'flex-start', flex: 1, minWidth: 0, pr: { xs: 5, sm: 0 } }}>
        <SuggestIcon color="secondary" aria-hidden sx={{ mt: 0.25 }} />
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
            {text.title}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {text.body}
          </Typography>
        </Box>
      </Box>
      <Button variant="contained" startIcon={<SuggestIcon aria-hidden />} onClick={onOpen} sx={{ minHeight: 44, flexShrink: 0 }}>
        {text.action}
      </Button>
      <IconButton aria-label="Hide for now" onClick={onHide} sx={{ width: 44, height: 44, flexShrink: 0, position: { xs: 'absolute', sm: 'static' }, top: 8, right: 8 }}>
        <CloseIcon />
      </IconButton>
    </Paper>
  );
}
