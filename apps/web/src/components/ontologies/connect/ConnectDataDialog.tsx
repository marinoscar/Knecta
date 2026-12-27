/**
 * "Connect data" (BF.10): the semantic model for an ontology that started from
 * the business. It is chosen once and stays, so nothing is chosen beforehand
 * unless there is only one, and the dialog says what happens to the concepts.
 */
import { useCallback, useEffect, useId, useState } from 'react';
import { Check as CheckIcon, Close as CloseIcon, WarningAmber as WarningIcon } from '@mui/icons-material';
import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Paper, Radio, RadioGroup, Skeleton, TextField, Typography, alpha, type Theme } from '@mui/material';

import { getSemanticModels } from '../../../services/api';
import { connectSemanticModel } from '../../../services/connectData';
import { ONTOLOGY_DELETING, hasErrorCode } from '../../../services/errorCodes';
import { getElementSummary } from '../../../services/semanticModelElements';
import type { Ontology, SemanticModel } from '../../../types';
import { EmptyState, ErrorBanner, RelativeTime, useBreakpoint } from '../../../ui';
import { CONNECT_DATA, countOf } from './connectText';

/** With more models, whether one is reviewed is asked for the chosen one only. */
const ASK_ALL_REVIEWS = 20;
const FILTER_FROM = 8;

export interface ConnectDataDialogProps {
  open: boolean;
  ontologyId: string;
  /** Concepts the ontology has; null while not known. */
  concepts: number | null;
  onClose: () => void;
  /** The model is connected and the graph is being built. */
  onConnected: (ontology: Ontology) => void;
  /** Refused because the ontology changed meanwhile: the page is out of date. */
  onOutOfDate: (message: string) => void;
}

export function ConnectDataDialog({ open, ontologyId, concepts, onClose, onConnected, onOutOfDate }: ConnectDataDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const [models, setModels] = useState<SemanticModel[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState('');
  const [text, setText] = useState('');
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    setModels(null);
    try {
      const first = await getSemanticModels({ status: 'ready', pageSize: 100 });
      const items = [...first.items];
      for (let page = 2; page <= first.totalPages; page += 1) items.push(...(await getSemanticModels({ status: 'ready', pageSize: 100, page })).items);
      setModels(items);
      if (items.length === 1) setChosen(items[0].id);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? err.message : 'The semantic models could not be read');
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setChosen('');
    setText('');
    setError(null);
    void load();
  }, [open, load]);

  // "Reviewed" only when nothing waits for a review; a failed read leaves the word out.
  const asking = (models ?? []).length <= ASK_ALL_REVIEWS ? (models ?? []).map((m) => m.id).join(' ') : chosen;
  useEffect(() => {
    if (!open || !asking) return undefined;
    let current = true;
    for (const id of asking.split(' ')) {
      getElementSummary(id).then(
        (s) => current && setReviewed((prev) => ({ ...prev, [id]: s.total > 0 && s.needs_review === 0 })),
        () => undefined,
      );
    }
    return () => {
      current = false;
    };
  }, [open, asking]);

  const handleConnect = async () => {
    setSaving(true);
    setError(null);
    try {
      onConnected(await connectSemanticModel(ontologyId, chosen));
    } catch (err) {
      if (hasErrorCode(err, 'ONTOLOGY_HAS_SEMANTIC_MODEL')) onOutOfDate('Someone else already connected a semantic model to this ontology.');
      else if (hasErrorCode(err, 'ONTOLOGY_BUILDING')) onOutOfDate('This ontology is being built already.');
      else if (hasErrorCode(err, ONTOLOGY_DELETING)) onOutOfDate('This ontology is being deleted.');
      else if (hasErrorCode(err, 'SEMANTIC_MODEL_DELETING')) setError('This semantic model is being deleted. Choose another one.');
      else setError(err instanceof Error && err.message ? err.message : 'The semantic model could not be connected');
    } finally {
      setSaving(false);
    }
  };

  const wanted = text.trim().toLowerCase();
  const shown = (models ?? []).filter((m) => !wanted || m.id === chosen || m.name.toLowerCase().includes(wanted));
  const facts = [
    concepts === 0
      ? 'You have no concepts yet, so Knecta drafts them from the semantic model.'
      : `Your ${concepts === null ? 'concepts' : countOf(concepts, 'concept')}, ${concepts === 1 ? 'its definition' : 'their definitions'} and relationships stay as they are.`,
    ...(concepts === 0 ? [] : ['Nothing is matched until a person confirms it.', 'Items without a match stay without data.']),
  ];

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} maxWidth="sm" fullWidth fullScreen={isPhone} aria-labelledby={titleId}>
      <Box sx={{ display: 'flex', alignItems: 'center', pr: 1.5 }}>
        <DialogTitle id={titleId} sx={{ flex: 1, minWidth: 0 }}>
          {CONNECT_DATA}
        </DialogTitle>
        <IconButton aria-label="Close" onClick={onClose} disabled={saving} sx={{ width: 44, height: 44 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      <DialogContent>
        <ErrorBanner error={error} />
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          Choose the semantic model that describes the data. Knecta then suggests which table and field belongs to each concept.
        </Typography>
        <ErrorBanner error={loadError} onRetry={() => void load()} />
        {!models && !loadError && (
          <Box role="status" aria-label="Reading the semantic models">
            <Skeleton variant="rounded" height={72} sx={{ mb: 1 }} />
            <Skeleton variant="rounded" height={72} />
          </Box>
        )}
        {models?.length === 0 && (
          <EmptyState title="No semantic model is ready yet" body="A semantic model describes the tables and fields of your data. Create one first, then come back." action={{ key: 'models', label: 'Open semantic models', to: '/semantic-models' }} />
        )}
        {models && models.length > FILTER_FROM && (
          <TextField size="small" fullWidth value={text} onChange={(e) => setText(e.target.value)} placeholder="Find a semantic model" inputProps={{ 'aria-label': 'Find a semantic model' }} sx={{ mb: 1, '& .MuiInputBase-root': { minHeight: 44 } }} />
        )}
        {models && models.length > 0 && (
          <RadioGroup aria-label="Semantic model" value={chosen} onChange={(e) => setChosen(e.target.value)} sx={{ gap: 1, flexWrap: 'nowrap', maxHeight: models.length > 5 ? { sm: 320 } : undefined, overflowY: { sm: 'auto' }, p: 0.25 }}>
            {shown.map((m) => (
              <ModelCard key={m.id} model={m} on={m.id === chosen} reviewed={reviewed[m.id] === true} disabled={saving} />
            ))}
          </RadioGroup>
        )}
        {models && models.length > 0 && (
          <Paper variant="outlined" sx={{ mt: 2, p: 2, bgcolor: 'background.default' }}>
            <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
              What happens to your work
            </Typography>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.75 }}>
              {facts.map((fact) => (
                <Box component="li" key={fact} sx={{ display: 'flex', gap: 1 }}>
                  <CheckIcon color="success" fontSize="small" aria-hidden />
                  <Typography variant="body2">{fact}</Typography>
                </Box>
              ))}
            </Box>
          </Paper>
        )}
        {models && models.length > 0 && (
          <Alert severity="warning" role="note" icon={<WarningIcon fontSize="inherit" aria-hidden />} sx={{ mt: 1.5, overflowWrap: 'anywhere' }}>
            <Box component="strong" sx={{ display: 'block' }}>
              This choice is for good
            </Box>
            The semantic model cannot be changed later, or deleted while this ontology exists.
          </Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="contained" disabled={!chosen || saving} onClick={() => void handleConnect()}>
          {saving ? 'Connecting...' : concepts === 0 ? CONNECT_DATA : 'Find matches'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function ModelCard({ model, on, reviewed, disabled }: { model: SemanticModel; on: boolean; reviewed: boolean; disabled: boolean }) {
  return (
    <Box
      component="label"
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        py: 1,
        px: 1.5,
        flex: 'none',
        border: 1,
        borderRadius: 1,
        borderColor: on ? 'primary.main' : 'divider',
        bgcolor: on ? (t: Theme) => alpha(t.palette.primary.main, 0.12) : undefined,
        cursor: disabled ? 'default' : 'pointer',
        minWidth: 0,
        '&:focus-within': { outline: 2, outlineColor: 'primary.main' },
      }}
    >
      <Radio value={model.id} disabled={disabled} sx={{ width: 44, height: 44, ml: -1 }} />
      <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
        <Typography component="span" variant="subtitle2" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
          {model.name}
        </Typography>
        <Typography component="span" variant="body2" color="text.secondary">
          {countOf(model.tableCount, 'dataset')} · {countOf(model.fieldCount, 'field')} · <RelativeTime value={model.createdAt} prefix="created" interactive={false} />
        </Typography>
      </Box>
      {reviewed && <Chip size="small" variant="outlined" color="success" label="Reviewed" />}
    </Box>
  );
}
