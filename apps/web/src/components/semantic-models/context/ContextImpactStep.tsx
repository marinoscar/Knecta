/**
 * What a change of the generation context affects, and what to do about it
 * (#1341, mock 10): the step between the editor and the save. The API works out
 * the datasets and metrics; nothing is written before the person confirms.
 */
import { useState } from 'react';
import { Alert, Box, Button, Card, FormControlLabel, Radio, RadioGroup, Typography } from '@mui/material';
import type { ContextChange, ContextChangeKind, ContextImpact } from '../../../services/semanticModelSuggestions';
import type { RegenerationRequest } from '../../../services/semanticModelRegeneration';

export type ContextSaveChoice = 'affected' | 'save' | 'rebuild';

const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** "3 datasets and 4 metrics"; empty when there is none of either. */
const sizeWords = ({ datasets, metrics }: Pick<ContextImpact, 'datasets' | 'metrics'>) =>
  [datasets.length > 0 && count(datasets.length, 'dataset', 'datasets'), metrics.length > 0 && count(metrics.length, 'metric', 'metrics')].filter(Boolean).join(' and ');

const CHANGE_WORDS: Record<ContextChangeKind, string> = {
  note_added: 'New note',
  note_changed: 'Changed note',
  note_removed: 'Removed note',
  file_added: 'New file',
  file_removed: 'Removed file',
  file_replaced: 'Replaced file',
};

/** Changes, and names of one change, shown before "Show all". */
const FIRST_CHANGES = 5;
const FIRST_NAMES = 12;

/** The run of a choice, or null when nothing is to be updated. */
export function updateRequest(choice: ContextSaveChoice, impact: ContextImpact, allDatasets: string[]): RegenerationRequest | null {
  if (choice === 'affected') return { scope: 'context_change', datasets: impact.datasets, includeMetrics: impact.metrics.length > 0 };
  if (choice === 'rebuild') return { scope: 'datasets', datasets: allDatasets, includeMetrics: true };
  return null;
}

/** The title of the run in its view. */
export const updateTitle = ({ scope }: Pick<RegenerationRequest, 'scope'>) => (scope === 'context_change' ? 'Update what the context affects' : 'Rebuild the whole model');

function affects(impact: ContextImpact): string {
  const size = sizeWords(impact);
  if (impact.everything) return 'Your change affects the whole model';
  return size ? `Your change affects ${size}` : 'Your change affects no dataset or metric of this model';
}

function Change({ change }: { change: ContextChange }) {
  const names = [...change.datasets, ...change.metrics];
  const more = names.length - FIRST_NAMES;
  return (
    <Box component="li">
      <Typography variant="body1" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
        {CHANGE_WORDS[change.kind] ?? 'Change'}
        {change.title ? `: ${change.title}` : ''}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
        {change.everything
          ? 'Every step reads it, so it is about the whole model.'
          : names.length === 0
            ? 'It is about no table of this model.'
            : `${names.slice(0, FIRST_NAMES).join(' · ')}${more > 0 ? ` and ${more.toLocaleString('en-US')} more` : ''}`}
      </Typography>
    </Box>
  );
}

export interface ContextImpactStepProps {
  impact: ContextImpact;
  choice: ContextSaveChoice;
  onChoice: (choice: ContextSaveChoice) => void;
  canGenerate: boolean;
  /** Why the model cannot be updated although the person may (no access to a connection); null when it can. */
  blocked?: string | null;
  /** The model has datasets that can be generated again. */
  hasModel: boolean;
  disabled?: boolean;
}

export function ContextImpactStep({ impact, choice, onChoice, canGenerate, blocked = null, hasModel, disabled }: ContextImpactStepProps) {
  const [all, setAll] = useState(false);
  const shown = all ? impact.changes : impact.changes.slice(0, FIRST_CHANGES);
  const canUpdate = canGenerate && !blocked && hasModel;
  const options: { value: ContextSaveChoice; label: string; help: string }[] = [
    ...(canUpdate && impact.datasets.length > 0
      ? [
          {
            value: 'affected' as const,
            label: 'Update only what it affects',
            help: impact.everything ? `Recommended. Here that is ${sizeWords(impact)}.` : 'Recommended. The rest of the model stays as it is.',
          },
        ]
      : []),
    { value: 'save', label: 'Save only', help: 'Nothing is rebuilt now. The next run uses the new context.' },
    ...(canUpdate ? [{ value: 'rebuild' as const, label: 'Rebuild the whole model', help: 'Every dataset, relationship and metric is generated again.' }] : []),
  ];

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      {/* The button that had the focus is gone: what it led to is read out */}
      <Typography variant="h5" component="h3" tabIndex={-1} ref={focusOnce} sx={{ '&:focus': { outline: 'none' } }}>
        {affects(impact)}
      </Typography>
      {impact.changes.length > 0 && (
        <Card variant="outlined" sx={{ p: 2 }}>
          <Box component="ul" aria-label="What you changed" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            {shown.map((change, i) => (
              <Change key={change.partId ?? `new-${i}`} change={change} />
            ))}
          </Box>
          {shown.length < impact.changes.length && (
            <Button onClick={() => setAll(true)} sx={{ minHeight: 44, mt: 1 }}>
              Show all {impact.changes.length.toLocaleString('en-US')} changes
            </Button>
          )}
        </Card>
      )}
      <RadioGroup value={choice} onChange={(e) => onChoice(e.target.value as ContextSaveChoice)} aria-label="What to do with the change" sx={{ gap: 1.5 }}>
        {options.map(({ value, label, help }) => (
          <Card key={value} variant="outlined" sx={{ borderColor: value === choice ? 'primary.main' : undefined, boxShadow: (t) => (value === choice ? `inset 0 0 0 1px ${t.palette.primary.main}` : 'none') }}>
            <FormControlLabel
              value={value}
              disabled={disabled}
              control={<Radio sx={{ width: 44, height: 44 }} />}
              sx={{ m: 0, px: 1, py: 1, width: '100%', alignItems: 'flex-start' }}
              label={
                <Box sx={{ py: 1 }}>
                  <Typography variant="body1" sx={{ fontWeight: 600 }}>
                    {label}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {help}
                  </Typography>
                </Box>
              }
            />
          </Card>
        ))}
      </RadioGroup>
      {!canGenerate && hasModel && <Alert severity="info">You can save the context. Updating the model with it needs the permission to generate semantic models.</Alert>}
      {canGenerate && blocked && hasModel && <Alert severity="info">You can save the context. Updating the model with it: {blocked.charAt(0).toLowerCase() + blocked.slice(1)}.</Alert>}
      {canUpdate && (
        <Typography variant="body2" color="text.secondary">
          What you accepted or edited is kept: a new version waits for you to compare. An update calls the AI model and uses tokens.
        </Typography>
      )}
    </Box>
  );
}

const focusOnce = (el: HTMLElement | null) => el?.focus();
