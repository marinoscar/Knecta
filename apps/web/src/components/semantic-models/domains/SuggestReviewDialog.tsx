/**
 * Review of an AI domain suggestion (SMQ.21). The suggestion saved nothing:
 * this dialog lists the proposed domains and, under each, the datasets it
 * would move (current domain, proposed domain, the AI's reason), each with a
 * checkbox. Datasets with no domain or in a domain still marked Suggested are
 * ticked; datasets in a domain a person accepted or edited are not, and read
 * "Kept". "Apply selected" sends one write.
 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { ArrowForward as ArrowIcon } from '@mui/icons-material';
import type { DomainSuggestion } from '../../../services/semanticModelDomains';
import { useBreakpoint } from '../../../ui';
import { CodeText } from '../review/ReviewParts';
import { UNASSIGNED_LABEL, plural } from './DomainParts';
import type { SuggestionGroup, SuggestionPlan } from './domainChanges';

/** What the person reads when the AI's answer could not be used and the schemas were. */
export const SCHEMA_FALLBACK_SENTENCE = 'The AI could not suggest domains, so the database schemas were used.';

export interface SuggestReviewDialogProps {
  /** Null: closed. */
  review: { suggestion: DomainSuggestion; plan: SuggestionPlan } | null;
  busy: boolean;
  onClose: () => void;
  /** The ticked dataset names. */
  onApply: (selected: Set<string>) => void;
}

// `flexShrink: 0`: the dialog content is a flex column that scrolls; a section keeps its height instead of clipping its rows.
function GroupBlock({ group, selected, toggle, toggleGroup, disabled }: { group: SuggestionGroup; selected: Set<string>; toggle: (name: string) => void; toggleGroup: (group: SuggestionGroup) => void; disabled: boolean }) {
  const name = group.domain?.name ?? UNASSIGNED_LABEL;
  const ticked = group.changes.filter((c) => selected.has(c.dataset.name)).length;
  return (
    <Box component="section" aria-label={name} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden', flexShrink: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, p: 1, bgcolor: 'action.hover' }}>
        <Checkbox
          checked={ticked === group.changes.length}
          indeterminate={ticked > 0 && ticked < group.changes.length}
          onChange={() => toggleGroup(group)}
          disabled={disabled}
          inputProps={{ 'aria-label': `Select every change of ${name}` }}
          sx={{ width: 44, height: 44 }}
        />
        <Box sx={{ minWidth: 0, flex: 1, py: 0.75 }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
            <Typography variant="subtitle2" component="h3" sx={{ overflowWrap: 'anywhere' }}>
              {name}
            </Typography>
            {group.domain && (
              <Chip size="small" variant="outlined" color={group.domain.existing ? 'default' : 'info'} label={group.domain.existing ? 'Already in the model' : 'New domain'} />
            )}
            <Typography variant="caption" color="text.secondary">
              {plural(group.changes.length, 'dataset', 'datasets')}
            </Typography>
          </Box>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {group.domain ? group.domain.description || 'No description' : 'The AI found no domain for these datasets.'}
          </Typography>
        </Box>
      </Box>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {group.changes.map((c) => {
          const isTicked = selected.has(c.dataset.name);
          return (
            <Box component="li" key={c.dataset.name} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, px: 1, py: 0.5, borderTop: 1, borderColor: 'divider' }}>
              <Checkbox
                checked={isTicked}
                onChange={() => toggle(c.dataset.name)}
                disabled={disabled}
                inputProps={{ 'aria-label': `Move ${c.dataset.name} to ${name}` }}
                sx={{ width: 44, height: 44 }}
              />
              <Box sx={{ minWidth: 0, flex: 1, py: 0.75, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
                  {c.dataset.label && <Typography variant="body2">{c.dataset.label}</Typography>}
                  <CodeText>{c.dataset.name}</CodeText>
                  {c.kept && !isTicked && <Chip size="small" label="Kept" />}
                </Box>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, color: 'text.secondary' }}>
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {c.from ?? UNASSIGNED_LABEL}
                  </Typography>
                  <ArrowIcon fontSize="inherit" titleAccess="to" />
                  <Typography variant="body2" color="text.primary" sx={{ overflowWrap: 'anywhere' }}>
                    {c.to ?? UNASSIGNED_LABEL}
                  </Typography>
                </Box>
                {c.dataset.reason && (
                  <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                    {c.dataset.reason}
                  </Typography>
                )}
                {c.kept && (
                  <Typography variant="caption" color="text.secondary">
                    {`${c.from} was accepted or edited by a person, so it is kept unless you tick this.`}
                  </Typography>
                )}
              </Box>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

export function SuggestReviewDialog({ review, busy, onClose, onApply }: SuggestReviewDialogProps) {
  const { isPhone } = useBreakpoint();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const plan = review?.plan ?? null;

  useEffect(() => {
    if (plan) setSelected(new Set(plan.defaultSelected));
  }, [plan]);

  const total = useMemo(() => (plan ? plan.groups.reduce((n, g) => n + g.changes.length, 0) : 0), [plan]);

  const toggle = (name: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  const toggleGroup = (group: SuggestionGroup) =>
    setSelected((s) => {
      const next = new Set(s);
      const names = group.changes.map((c) => c.dataset.name);
      const all = names.every((n) => next.has(n));
      for (const n of names) {
        if (all) next.delete(n);
        else next.add(n);
      }
      return next;
    });

  const fellBack = Boolean(review && (review.suggestion.report.fallback || review.suggestion.report.answer === 'schema_only'));

  return (
    <Dialog open={review !== null} onClose={busy ? undefined : onClose} fullWidth maxWidth="md" fullScreen={isPhone} aria-labelledby="suggest-review-title">
      <DialogTitle id="suggest-review-title">Review the suggested domains</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, colorScheme: (theme) => theme.palette.mode }}>
        {fellBack && <Alert severity="warning">{SCHEMA_FALLBACK_SENTENCE}</Alert>}
        {plan && total === 0 ? (
          <Typography variant="body2" role="status">
            The suggestion matches the domains the model has. There is nothing to change.
          </Typography>
        ) : (
          <>
            <Typography variant="body2" color="text.secondary">
              {`Nothing is saved yet. Tick the changes you want, then apply them. ${
                plan && plan.unchanged > 0 ? `${plural(plan.unchanged, 'dataset stays', 'datasets stay')} where ${plan.unchanged === 1 ? 'it is' : 'they are'}.` : ''
              }`.trim()}
            </Typography>
            {plan?.groups.map((g) => (
              <GroupBlock key={g.domain?.name ?? '\u0000none'} group={g} selected={selected} toggle={toggle} toggleGroup={toggleGroup} disabled={busy} />
            ))}
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
        {total > 0 && (
          <Typography variant="body2" color="text.secondary" aria-live="polite" sx={{ mr: 'auto' }}>
            {`${selected.size.toLocaleString('en-US')} of ${plural(total, 'change', 'changes')} selected`}
          </Typography>
        )}
        <Button onClick={onClose} disabled={busy}>
          {total === 0 ? 'Close' : 'Cancel'}
        </Button>
        {total > 0 && (
          <Button variant="contained" disabled={busy || selected.size === 0} onClick={() => onApply(selected)}>
            Apply selected
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
