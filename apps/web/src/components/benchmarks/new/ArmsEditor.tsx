// The arms of the new benchmark form (BM.15, #252; spec §11.2): label, provider,
// model, mode and semantics per arm; add and remove up to `maxArms`. Each arm is a
// labelled group so a screen reader hears "Arm 2, Provider". Semantics (BM.19,
// #295): Gold (the installed model) or Generated (the suite's generated variant);
// Generated is disabled with the reason when the variant is not ready, is stale,
// or the suite is an ontology suite. A schema-only arm has no semantics.
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import {
  Box,
  Button,
  FormControl,
  FormHelperText,
  IconButton,
  InputLabel,
  ListItemText,
  MenuItem,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';

import type { BenchmarkArmMode, BenchmarkArmSemantics } from '../../../types/benchmarks';
import type { LLMProviderInfo } from '../../../types';
import { MODE_LABELS, SEMANTICS_LABELS, effectiveArmLabel, providerOptionLabel, type ArmDraft, type ArmErrors } from './form';

export interface ArmsEditorProps {
  arms: ArmDraft[];
  providers: LLMProviderInfo[];
  maxArms: number;
  /** Errors per arm, shown only when `showErrors`. */
  errors: ArmErrors[];
  showErrors: boolean;
  /** Error of the list itself ("Add at least one arm"). */
  listError?: string;
  disabled?: boolean;
  /** Why Generated semantics cannot be chosen now; null when they can. */
  generatedReason: string | null;
  /** The suite is an ontology suite: no schema-only arm (it has no schema dump). */
  ontologySuite: boolean;
  onChange: (index: number, patch: Partial<ArmDraft>) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}

const MODES: BenchmarkArmMode[] = ['ontology', 'schema_only'];
const SEMANTICS: BenchmarkArmSemantics[] = ['gold', 'generated'];
const SCHEMA_ONLY_REASON = 'An ontology suite has no schema dump.';

export function ArmsEditor({
  arms,
  providers,
  maxArms,
  errors,
  showErrors,
  listError,
  disabled,
  generatedReason,
  ontologySuite,
  onChange,
  onAdd,
  onRemove,
}: ArmsEditorProps) {
  const full = arms.length >= maxArms;
  return (
    <Stack spacing={2}>
      {arms.map((arm, i) => {
        const n = i + 1;
        const e = showErrors ? errors[i] ?? {} : {};
        const ids = { provider: `arm-${arm.key}-provider`, mode: `arm-${arm.key}-mode`, semantics: `arm-${arm.key}-semantics` };
        const schemaOnly = arm.mode === 'schema_only';
        // A wrong choice (a prefill, or the suite changed) is an error even before the arm is touched.
        const semanticsError = errors[i]?.semantics;
        const modeError = errors[i]?.mode;
        const provider = providers.find((p) => p.id === arm.providerId);
        return (
          <Box
            key={arm.key}
            role="group"
            aria-label={`Arm ${n}`}
            sx={{
              display: 'grid',
              gap: 1.5,
              alignItems: 'start',
              // Two rows from `md`: who answers (label, provider, model), then how
              // (mode, semantics). Six fields in one row cut their values off.
              gridTemplateColumns: {
                xs: 'minmax(0, 1fr)',
                sm: 'repeat(2, minmax(0, 1fr))',
                md: 'repeat(3, minmax(0, 1fr)) auto',
              },
              gridTemplateAreas: {
                md: '"label provider model remove" "mode semantics . remove"',
              },
              pb: 2,
              borderBottom: 1,
              borderColor: 'divider',
            }}
          >
            <TextField
              label="Label"
              value={arm.label}
              placeholder={effectiveArmLabel({ ...arm, label: '' }, providers)}
              onChange={(ev) => onChange(i, { label: ev.target.value })}
              error={!!e.label}
              helperText={e.label}
              disabled={disabled}
              fullWidth
              InputLabelProps={{ shrink: true }}
              sx={{ gridArea: { md: 'label' } }}
            />
            <FormControl fullWidth error={!!e.providerId} disabled={disabled} sx={{ gridArea: { md: 'provider' } }}>
              <InputLabel id={`${ids.provider}-label`}>Provider</InputLabel>
              <Select
                labelId={`${ids.provider}-label`}
                id={ids.provider}
                label="Provider"
                value={provider ? arm.providerId : ''}
                onChange={(ev) => onChange(i, { providerId: String(ev.target.value) })}
              >
                {providers.map((p) => (
                  <MenuItem key={p.id} value={p.id}>
                    {providerOptionLabel(p)}
                  </MenuItem>
                ))}
              </Select>
              {e.providerId && <FormHelperText>{e.providerId}</FormHelperText>}
            </FormControl>
            <TextField
              label="Model"
              value={arm.model}
              placeholder={provider?.model ?? 'Saved model'}
              onChange={(ev) => onChange(i, { model: ev.target.value })}
              error={!!e.model}
              helperText={e.model ?? (arm.model.trim() ? undefined : 'Empty: the saved model')}
              disabled={disabled}
              fullWidth
              InputLabelProps={{ shrink: true }}
              sx={{ gridArea: { md: 'model' } }}
            />
            <FormControl fullWidth disabled={disabled} error={!!modeError} sx={{ gridArea: { md: 'mode' } }}>
              <InputLabel id={`${ids.mode}-label`}>Mode</InputLabel>
              <Select
                labelId={`${ids.mode}-label`}
                id={ids.mode}
                label="Mode"
                value={arm.mode}
                renderValue={(v) => MODE_LABELS[v as BenchmarkArmMode]}
                onChange={(ev) => onChange(i, { mode: ev.target.value as BenchmarkArmMode })}
              >
                {MODES.map((m) => {
                  const off = m === 'schema_only' && ontologySuite;
                  return (
                    <MenuItem key={m} value={m} disabled={off}>
                      <ListItemText primary={MODE_LABELS[m]} secondary={off ? SCHEMA_ONLY_REASON : undefined} />
                    </MenuItem>
                  );
                })}
              </Select>
              {modeError && <FormHelperText>{modeError}</FormHelperText>}
            </FormControl>
            <FormControl fullWidth disabled={disabled || schemaOnly} error={!schemaOnly && !!semanticsError} sx={{ gridArea: { md: 'semantics' } }}>
              <InputLabel id={`${ids.semantics}-label`}>Semantics</InputLabel>
              <Select
                labelId={`${ids.semantics}-label`}
                id={ids.semantics}
                label="Semantics"
                value={schemaOnly ? 'none' : arm.semantics}
                renderValue={(v) => (v === 'none' ? 'None (schema only)' : SEMANTICS_LABELS[v as BenchmarkArmSemantics])}
                onChange={(ev) => onChange(i, { semantics: ev.target.value as BenchmarkArmSemantics })}
              >
                {schemaOnly && <MenuItem value="none">None (schema only)</MenuItem>}
                {SEMANTICS.map((sem) => {
                  const off = sem === 'generated' && !!generatedReason;
                  return (
                    <MenuItem key={sem} value={sem} disabled={off}>
                      <ListItemText primary={SEMANTICS_LABELS[sem]} secondary={off ? generatedReason : undefined} />
                    </MenuItem>
                  );
                })}
              </Select>
              {/* The explanation stays readable (AA contrast) when the field is disabled. */}
              <FormHelperText sx={{ '&.Mui-disabled': { color: 'text.secondary' } }}>
                {schemaOnly
                  ? 'A schema-only arm has no semantics.'
                  : semanticsError ?? (arm.semantics === 'generated' ? 'The model Knecta generated for this suite.' : 'The installed model, as you see it.')}
              </FormHelperText>
            </FormControl>
            <Tooltip title={arms.length <= 1 ? 'A benchmark needs at least one arm' : ''}>
              <Box component="span" sx={{ gridArea: { md: 'remove' }, justifySelf: { xs: 'start', md: 'end' } }}>
                <IconButton
                  aria-label={`Remove arm ${n}`}
                  onClick={() => onRemove(i)}
                  disabled={disabled || arms.length <= 1}
                  sx={{ width: 44, height: 44, mt: { md: 0.5 } }}
                >
                  <DeleteOutlineIcon />
                </IconButton>
              </Box>
            </Tooltip>
          </Box>
        );
      })}
      {listError && showErrors && (
        <Typography variant="body2" color="error" role="alert">
          {listError}
        </Typography>
      )}
      <Box>
        <Button variant="outlined" startIcon={<AddIcon />} onClick={onAdd} disabled={disabled || full || providers.length === 0} sx={{ minHeight: 44 }}>
          Add arm
        </Button>
        {full && (
          <Typography variant="body2" color="text.secondary" component="span" sx={{ ml: 2 }}>
            Up to {maxArms} arms.
          </Typography>
        )}
      </Box>
      <Typography variant="body2" color="text.secondary">
        A schema-only arm gets the raw table list in one prompt and no ontology. The gap to its twin, the same provider and model with the
        ontology, is the ontology lift. Generated semantics answer on the model Knecta wrote for the suite, so the gap to a gold arm measures the
        whole pipeline.
      </Typography>
    </Stack>
  );
}
