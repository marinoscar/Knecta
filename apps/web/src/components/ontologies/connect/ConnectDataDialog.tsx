/**
 * "Choose a semantic model" (BF.10, #1507): the model for an ontology that started from
 * the business. It is chosen once and stays, so nothing is chosen beforehand
 * unless there is only one, and the dialog says what happens to the concepts.
 */
import { useCallback, useEffect, useId, useState, useContext } from 'react';
import { Close as CloseIcon, WarningAmber as WarningIcon } from '@mui/icons-material';
import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Link, Radio, RadioGroup, Skeleton, TextField, Typography, alpha, type Theme } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import { AuthContext } from '../../../contexts/AuthContext';
import { usePermissions } from '../../../hooks/usePermissions';
import { getSemanticModels } from '../../../services/api';
import { connectSemanticModel } from '../../../services/connectData';
import { ONTOLOGY_DELETING, hasErrorCode } from '../../../services/errorCodes';
import { getElementSummary } from '../../../services/semanticModelElements';
import type { Ontology, SemanticModel } from '../../../types';
import { EmptyState, ErrorBanner, useBreakpoint } from '../../../ui';
import { CHOOSE_MODEL } from '../DataSteps';
import { countOf, listOf } from './connectText';
import { fileModelName } from '../fileModelName';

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
  const { hasPermission } = usePermissions();
  const userId = useContext(AuthContext)?.user?.id;
  // The model the last imported file was made for (OSL.8)
  const named = open && userId ? fileModelName(userId, ontologyId)?.trim().toLowerCase() : undefined;
  const mayCreate = hasPermission('semantic_models:generate') && hasPermission('connections:read');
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
  const next: [string, string][] = [
    [
      'Your concepts',
      concepts === 0
        ? 'You have none yet, so Knecta drafts them from the semantic model.'
        : 'Stay as they are. Nothing is matched until you confirm it.',
    ],
    ['More tables later', 'You can add tables and connections to this semantic model at any time.'],
  ];
  const picked = models?.find((m) => m.id === chosen) ?? null;

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} maxWidth="sm" fullWidth fullScreen={isPhone} aria-labelledby={titleId}>
      <Box sx={{ display: 'flex', alignItems: 'center', pr: 1.5 }}>
        <DialogTitle id={titleId} sx={{ flex: 1, minWidth: 0 }}>
          {CHOOSE_MODEL}
        </DialogTitle>
        <IconButton aria-label="Close" onClick={onClose} disabled={saving} sx={{ width: 44, height: 44 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      <DialogContent>
        <ErrorBanner error={error} />
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          {concepts === 0 ? 'It describes the tables Knecta drafts your concepts from.' : 'It describes the tables Knecta can match to your concepts.'}
        </Typography>
        <ErrorBanner error={loadError} onRetry={() => void load()} />
        {!models && !loadError && (
          <Box role="status" aria-label="Reading the semantic models">
            <Skeleton variant="rounded" height={72} sx={{ mb: 1 }} />
            <Skeleton variant="rounded" height={72} />
          </Box>
        )}
        {models?.length === 0 && (
          <EmptyState
            title="No semantic model is ready yet"
            body="A semantic model describes the tables and fields of your data. Create one first, then come back."
            action={mayCreate ? { key: 'create', label: 'Create a semantic model', to: '/semantic-models/new' } : { key: 'models', label: 'Open semantic models', to: '/semantic-models' }}
          />
        )}
        {models && models.length > FILTER_FROM && (
          <TextField size="small" fullWidth value={text} onChange={(e) => setText(e.target.value)} placeholder="Find a semantic model" inputProps={{ 'aria-label': 'Find a semantic model' }} sx={{ mb: 1, '& .MuiInputBase-root': { minHeight: 44 } }} />
        )}
        {models && models.length > 0 && (
          <RadioGroup aria-label="Semantic model" value={chosen} onChange={(e) => setChosen(e.target.value)} sx={{ gap: 1, flexWrap: 'nowrap', maxHeight: models.length > 5 ? { sm: 320 } : undefined, overflowY: { sm: 'auto' }, p: 0.25 }}>
            {shown.map((m) => (
              <ModelCard key={m.id} model={m} on={m.id === chosen} reviewed={reviewed[m.id] === true} named={!!named && m.name.trim().toLowerCase() === named} disabled={saving} />
            ))}
          </RadioGroup>
        )}
        {models && models.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>
              What happens next
            </Typography>
            <Box component="dl" sx={{ m: 0 }}>
              {next.map(([term, text]) => (
                <Box key={term} sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, py: 1, borderBottom: 1, borderColor: 'divider' }}>
                  <Typography component="dt" variant="body2" sx={{ flex: { xs: '1 1 100%', sm: '0 0 160px' } }}>
                    {term}
                  </Typography>
                  <Typography component="dd" variant="body2" color="text.secondary" sx={{ flex: '1 1 200px', m: 0 }}>
                    {text}
                  </Typography>
                </Box>
              ))}
            </Box>
            <Alert severity="warning" variant="outlined" role="note" icon={<WarningIcon fontSize="inherit" aria-hidden />} sx={{ mt: 1.5, overflowWrap: 'anywhere' }}>
              <Box component="strong">You cannot switch to another semantic model later.</Box> If you are not sure, look at it first.
              {picked && (
                <Box>
                  <Link component={RouterLink} to={`/semantic-models/${picked.id}`} target="_blank" rel="noopener" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
                    Open {picked.name}
                  </Link>
                </Box>
              )}
            </Alert>
            {mayCreate && (
              <Typography variant="body2" sx={{ mt: 1 }}>
                None of these has your data?{' '}
                <Link component={RouterLink} to="/semantic-models/new" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
                  Create a semantic model
                </Link>
              </Typography>
            )}
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="contained" disabled={!picked || saving} onClick={() => void handleConnect()}>
          {saving ? 'Connecting...' : picked ? `Use ${picked.name}` : 'Use this model'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** "10 tables from Purchasing warehouse and Finance database". */
function tablesText(model: SemanticModel): string {
  const from = [...new Set((model.sources ?? []).map((s) => s.connectionName))];
  return `${countOf(model.tableCount, 'table')}${from.length > 0 ? ` from ${listOf(from)}` : ''}`;
}

function ModelCard({ model, on, reviewed, named, disabled }: { model: SemanticModel; on: boolean; reviewed: boolean; named: boolean; disabled: boolean }) {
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
        <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
          {tablesText(model)}
        </Typography>
      </Box>
      {(named || reviewed) && (
        <Box component="span" sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: 'flex-end', gap: 0.5, flex: 'none' }}>
          {named && <Chip size="small" variant="outlined" color="primary" label="Named in your file" />}
          {reviewed && <Chip size="small" variant="outlined" color="success" label="Reviewed" />}
        </Box>
      )}
    </Box>
  );
}
