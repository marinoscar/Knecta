/**
 * "Suggest domains" for the concepts of an ontology (SMQ.21), in two steps
 * that follow the semantic model's Domains tab.
 *
 * 1. `SuggestScopeDialog`: which concepts to place, and that the AI is asked
 *    (it uses tokens). Nothing is asked before "Suggest".
 * 2. `SuggestConceptDomainsDialog`: the proposed domains and, under each, the
 *    concepts it would take (current domain, proposed domain, the reason,
 *    where the suggestion came from), each with a checkbox. Nothing is saved
 *    before "Apply selected".
 */
import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControlLabel,
  Radio,
  RadioGroup,
  Typography,
} from '@mui/material';
import { ArrowForward as ArrowIcon } from '@mui/icons-material';
import { UNASSIGNED_DOMAIN } from '../../../../services/businessOntology';
import type { BusinessDomainSuggestion, ConceptDomainSuggestion, DomainSuggestionScope } from '../../../../services/businessOntology';
import { useBreakpoint } from '../../../../ui';
import { Code } from '../ConceptDrawerParts';
import { suggestionNotes } from './conceptDomainSuggestions';
import type { ConceptSuggestionGroup, ConceptSuggestionPlan } from './conceptDomainSuggestions';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const SOURCE_LABEL: Record<ConceptDomainSuggestion['source'], string> = {
  semantic_model: 'From the semantic model',
  ai: 'Suggested by AI',
};

export interface SuggestScopeDialogProps {
  open: boolean;
  /** The AI is being asked. */
  busy: boolean;
  onClose: () => void;
  onSuggest: (scope: DomainSuggestionScope) => void;
}

export function SuggestScopeDialog({ open, busy, onClose, onSuggest }: SuggestScopeDialogProps) {
  const { isPhone } = useBreakpoint();
  const [scope, setScope] = useState<DomainSuggestionScope>('unassigned');

  useEffect(() => {
    if (open) setScope('unassigned');
  }, [open]);

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" fullScreen={isPhone} aria-labelledby="suggest-scope-title">
      <DialogTitle id="suggest-scope-title">Suggest domains with AI</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 1 }}>
          A concept with data first takes the domain of its dataset in the semantic model. For the rest, the AI reads the names and descriptions of the concepts and
          proposes domains. This uses AI tokens. Nothing changes until you apply what you want to keep.
        </DialogContentText>
        <RadioGroup aria-label="Concepts to place" value={scope} onChange={(e) => setScope(e.target.value as DomainSuggestionScope)}>
          <FormControlLabel value="unassigned" control={<Radio />} label="Only concepts without a domain" disabled={busy} sx={{ minHeight: 44 }} />
          <FormControlLabel value="all" control={<Radio />} label="All concepts" disabled={busy} sx={{ minHeight: 44 }} />
        </RadioGroup>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" disabled={busy} onClick={() => onSuggest(scope)}>
          {busy ? 'Asking the AI…' : 'Suggest'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// `flexShrink: 0`: the dialog content is a flex column that scrolls; a section keeps its height instead of clipping its rows.
function GroupBlock({
  group,
  selected,
  toggle,
  toggleGroup,
  disabled,
}: {
  group: ConceptSuggestionGroup;
  selected: Set<string>;
  toggle: (name: string) => void;
  toggleGroup: (group: ConceptSuggestionGroup) => void;
  disabled: boolean;
}) {
  const ticked = group.suggestions.filter((s) => selected.has(s.concept)).length;
  return (
    <Box component="section" aria-label={group.domain} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden', flexShrink: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, p: 1, bgcolor: 'action.hover' }}>
        <Checkbox
          checked={ticked === group.suggestions.length}
          indeterminate={ticked > 0 && ticked < group.suggestions.length}
          onChange={() => toggleGroup(group)}
          disabled={disabled}
          inputProps={{ 'aria-label': `Select every change of ${group.domain}` }}
          sx={{ width: 44, height: 44 }}
        />
        <Box sx={{ minWidth: 0, flex: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Typography variant="subtitle2" component="h3" sx={{ overflowWrap: 'anywhere' }}>
            {group.domain}
          </Typography>
          {group.isNew && <Chip size="small" variant="outlined" color="info" label="New" />}
          <Typography variant="caption" color="text.secondary">
            {plural(group.suggestions.length, 'concept', 'concepts')}
          </Typography>
        </Box>
      </Box>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {group.suggestions.map((s) => {
          const label = s.displayName || s.concept;
          return (
            <Box component="li" key={s.concept} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, px: 1, py: 0.5, borderTop: 1, borderColor: 'divider' }}>
              <Checkbox
                checked={selected.has(s.concept)}
                onChange={() => toggle(s.concept)}
                disabled={disabled}
                inputProps={{ 'aria-label': `Move ${label} to ${group.domain}` }}
                sx={{ width: 44, height: 44 }}
              />
              <Box sx={{ minWidth: 0, flex: 1, py: 0.75, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5 }}>
                  <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                    {label}
                  </Typography>
                  {s.displayName && s.displayName !== s.concept && <Code>{s.concept}</Code>}
                  <Chip size="small" variant="outlined" label={SOURCE_LABEL[s.source]} />
                </Box>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, color: 'text.secondary' }}>
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {s.currentDomain ?? UNASSIGNED_DOMAIN}
                  </Typography>
                  <ArrowIcon fontSize="inherit" titleAccess="to" />
                  <Typography variant="body2" color="text.primary" sx={{ overflowWrap: 'anywhere' }}>
                    {s.domain}
                  </Typography>
                </Box>
                {s.reason && (
                  <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                    {s.reason}
                  </Typography>
                )}
                {s.currentDomain !== null && (
                  <Typography variant="caption" color="text.secondary">
                    {`It is in ${s.currentDomain} now, so it stays there unless you tick this.`}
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

export interface SuggestConceptDomainsDialogProps {
  /** Null: closed. */
  review: { suggestion: BusinessDomainSuggestion; plan: ConceptSuggestionPlan } | null;
  busy: boolean;
  onClose: () => void;
  /** The ticked concept names. */
  onApply: (selected: Set<string>) => void;
}

export function SuggestConceptDomainsDialog({ review, busy, onClose, onApply }: SuggestConceptDomainsDialogProps) {
  const { isPhone } = useBreakpoint();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const plan = review?.plan ?? null;

  useEffect(() => {
    if (plan) setSelected(new Set(plan.defaultSelected));
  }, [plan]);

  const toggle = (name: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  const toggleGroup = (group: ConceptSuggestionGroup) =>
    setSelected((s) => {
      const next = new Set(s);
      const names = group.suggestions.map((x) => x.concept);
      const all = names.every((n) => next.has(n));
      for (const n of names) {
        if (all) next.delete(n);
        else next.add(n);
      }
      return next;
    });

  const total = plan?.total ?? 0;
  const notes = review ? suggestionNotes(review.suggestion.report) : [];
  const left = review?.suggestion.unassigned.length ?? 0;

  return (
    <Dialog open={review !== null} onClose={busy ? undefined : onClose} fullWidth maxWidth="md" fullScreen={isPhone} aria-labelledby="suggest-concepts-title">
      <DialogTitle id="suggest-concepts-title">Review the suggested domains</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, colorScheme: (theme) => theme.palette.mode }}>
        {notes.map((note) => (
          <Alert key={note} severity="warning">
            {note}
          </Alert>
        ))}
        {plan && total === 0 ? (
          <Typography variant="body2" role="status">
            {plan.unchanged > 0 ? 'The suggestion matches the domains the concepts have. There is nothing to change.' : 'No domain could be suggested for these concepts.'}
          </Typography>
        ) : (
          <>
            <Typography variant="body2" color="text.secondary">
              {[
                'Nothing is saved yet. Tick the changes you want, then apply them.',
                plan && plan.unchanged > 0 ? `${plural(plan.unchanged, 'concept stays', 'concepts stay')} where ${plan.unchanged === 1 ? 'it is' : 'they are'}.` : '',
                left > 0 ? `${plural(left, 'concept', 'concepts')} got no suggestion.` : '',
              ]
                .filter(Boolean)
                .join(' ')}
            </Typography>
            {plan?.groups.map((g) => (
              <GroupBlock key={g.domain} group={g} selected={selected} toggle={toggle} toggleGroup={toggleGroup} disabled={busy} />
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
            {busy ? 'Applying…' : 'Apply selected'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
