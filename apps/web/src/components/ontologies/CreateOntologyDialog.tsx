import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Radio,
  RadioGroup,
  Select,
  Skeleton,
  TextField,
  Typography,
} from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { AccountTreeOutlined as ModelIcon, Close as CloseIcon } from '@mui/icons-material';
import type { SvgIconComponent } from '@mui/icons-material';
import type { CreateOntologyPayload, Ontology, SemanticModel } from '../../types';
import { getSemanticModels, createOntology as createOntologyApi } from '../../services/api';
import { ErrorBanner, useBreakpoint } from '../../ui';
import { BusinessIcon } from './businessOnly';

type Start = 'model' | 'business';

interface CreateOntologyDialogProps {
  open: boolean;
  onClose: () => void;
  /** The new ontology: still being built from a semantic model, ready at once from the business. */
  onCreated: (created: Ontology) => void;
}

/** "New ontology": from a semantic model, or from the business with no data (#1229). */
export function CreateOntologyDialog({ open, onClose, onCreated }: CreateOntologyDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const startId = useId();
  const modelLabelId = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [semanticModelId, setSemanticModelId] = useState('');
  const [semanticModels, setSemanticModels] = useState<SemanticModel[]>([]);
  /** What the person chose; until then the models that are ready decide. */
  const [chosen, setChosen] = useState<Start | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchSemanticModels = useCallback(async () => {
    setLoadingModels(true);
    setModelsError(null);
    try {
      const response = await getSemanticModels({ status: 'ready', pageSize: 100 });
      setSemanticModels(response.items);
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : 'Failed to load semantic models');
    } finally {
      setLoadingModels(false);
    }
  }, []);

  useEffect(() => {
    if (open) void fetchSemanticModels();
  }, [open, fetchSemanticModels]);

  const noModel = !loadingModels && !modelsError && semanticModels.length === 0;
  const start: Start = noModel ? 'business' : (chosen ?? 'model');

  const handleClose = () => {
    setName('');
    setDescription('');
    setSemanticModelId('');
    setChosen(null);
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload: CreateOntologyPayload = { name };
      if (description.trim()) payload.description = description.trim();
      if (start === 'model') payload.semanticModelId = semanticModelId;
      const created = await createOntologyApi(payload);
      onCreated(created);
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create ontology');
    } finally {
      setSaving(false);
    }
  };

  const isValid = name.trim() !== '' && (start === 'business' || semanticModelId !== '');

  return (
    <Dialog open={open} onClose={saving ? undefined : handleClose} maxWidth="sm" fullWidth fullScreen={isPhone} aria-labelledby={titleId}>
      <Box component="form" onSubmit={handleSubmit} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', pr: 1.5 }}>
          <DialogTitle id={titleId} sx={{ flex: 1, minWidth: 0 }}>
            New ontology
          </DialogTitle>
          <IconButton aria-label="Close" onClick={handleClose} disabled={saving} sx={{ width: 44, height: 44 }}>
            <CloseIcon />
          </IconButton>
        </Box>
        <DialogContent>
          <ErrorBanner error={error} />

          <Typography id={startId} variant="subtitle2" component="p" sx={{ mb: 1 }}>
            Where do you want to start?
          </Typography>
          <RadioGroup
            aria-labelledby={startId}
            value={start}
            onChange={(e) => setChosen(e.target.value as Start)}
            sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5, mb: 2 }}
          >
            <StartCard
              value="model"
              on={start === 'model'}
              disabled={saving || noModel}
              Icon={ModelIcon}
              title="From a semantic model"
              text={noModel ? 'No semantic model is ready yet.' : 'Your data is already described. Knecta drafts the concepts from it.'}
            />
            <StartCard
              value="business"
              on={start === 'business'}
              disabled={saving}
              Icon={BusinessIcon}
              title="From the business"
              text="Describe your process first. You can connect data later, or never."
            />
          </RadioGroup>

          <TextField autoFocus={!isPhone} margin="dense" label="Name" fullWidth required value={name} onChange={(e) => setName(e.target.value)} disabled={saving} />
          <TextField margin="dense" label="Description" fullWidth multiline rows={3} value={description} onChange={(e) => setDescription(e.target.value)} disabled={saving} />

          {start === 'model' && modelsError && (
            <Box sx={{ mt: 1 }}>
              <ErrorBanner error={modelsError} onRetry={() => void fetchSemanticModels()} />
            </Box>
          )}
          {start === 'model' && loadingModels && <Skeleton variant="rounded" height={56} sx={{ mt: 1 }} aria-label="Reading the semantic models" />}
          {start === 'model' && !loadingModels && !modelsError && (
            <FormControl fullWidth margin="dense" required disabled={saving}>
              <InputLabel id={modelLabelId}>Semantic Model</InputLabel>
              <Select labelId={modelLabelId} value={semanticModelId} onChange={(e) => setSemanticModelId(e.target.value)} label="Semantic Model">
                {semanticModels.map((model) => (
                  <MenuItem key={model.id} value={model.id}>
                    {model.name}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          )}
          {start === 'business' && (
            <Alert severity="info" sx={{ mt: 1.5 }}>
              It is ready at once. You add the concepts and how they relate, search them, see their history and ask the Data Agent about them. What needs data starts when data is connected.
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
          <Button onClick={handleClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!isValid || saving || (start === 'model' && loadingModels)}>
            {saving ? 'Creating...' : 'Create ontology'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

function StartCard({ value, on, disabled, Icon, title, text }: { value: Start; on: boolean; disabled: boolean; Icon: SvgIconComponent; title: string; text: string }) {
  return (
    <Box
      component="label"
      sx={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 1,
        p: 1.5,
        border: 1,
        borderRadius: 1,
        borderColor: on ? 'primary.main' : 'divider',
        bgcolor: on ? (t: Theme) => alpha(t.palette.primary.main, 0.12) : undefined,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled && !on ? 0.6 : 1,
        minWidth: 0,
        '&:focus-within': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 },
      }}
    >
      <Icon color={on ? 'primary' : 'action'} aria-hidden sx={{ mt: 0.25 }} />
      <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
        <Typography component="span" variant="subtitle2" sx={{ display: 'block' }}>
          {title}
        </Typography>
        <Typography component="span" variant="body2" color="text.secondary">
          {text}
        </Typography>
      </Box>
      <Radio value={value} disabled={disabled} sx={{ width: 44, height: 44, mt: -1, mr: -1 }} />
    </Box>
  );
}
