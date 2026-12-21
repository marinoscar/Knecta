// The arms of the new benchmark form (BM.15, #252; spec §11.2): label, provider,
// model and mode per arm; add and remove up to `maxArms`. Each arm is a labelled
// group so a screen reader hears "Arm 2, Provider".
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import { Box, Button, FormControl, FormHelperText, IconButton, InputLabel, MenuItem, Select, Stack, TextField, Tooltip, Typography } from '@mui/material';

import type { BenchmarkArmMode } from '../../../types/benchmarks';
import type { LLMProviderInfo } from '../../../types';
import { MODE_LABELS, effectiveArmLabel, providerOptionLabel, type ArmDraft, type ArmErrors } from './form';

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
  onChange: (index: number, patch: Partial<ArmDraft>) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}

const MODES: BenchmarkArmMode[] = ['ontology', 'schema_only'];

export function ArmsEditor({ arms, providers, maxArms, errors, showErrors, listError, disabled, onChange, onAdd, onRemove }: ArmsEditorProps) {
  const full = arms.length >= maxArms;
  return (
    <Stack spacing={2}>
      {arms.map((arm, i) => {
        const n = i + 1;
        const e = showErrors ? errors[i] ?? {} : {};
        const ids = { provider: `arm-${arm.key}-provider`, mode: `arm-${arm.key}-mode` };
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
              gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', lg: 'minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1.1fr) auto' },
              pb: { xs: 2, lg: 0 },
              borderBottom: { xs: 1, lg: 0 },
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
            />
            <FormControl fullWidth error={!!e.providerId} disabled={disabled}>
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
            />
            <FormControl fullWidth disabled={disabled}>
              <InputLabel id={`${ids.mode}-label`}>Mode</InputLabel>
              <Select
                labelId={`${ids.mode}-label`}
                id={ids.mode}
                label="Mode"
                value={arm.mode}
                onChange={(ev) => onChange(i, { mode: ev.target.value as BenchmarkArmMode })}
              >
                {MODES.map((m) => (
                  <MenuItem key={m} value={m}>
                    {MODE_LABELS[m]}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <Tooltip title={arms.length <= 1 ? 'A benchmark needs at least one arm' : ''}>
              <span>
                <IconButton
                  aria-label={`Remove arm ${n}`}
                  onClick={() => onRemove(i)}
                  disabled={disabled || arms.length <= 1}
                  sx={{ width: 44, height: 44, mt: { lg: 0.5 } }}
                >
                  <DeleteOutlineIcon />
                </IconButton>
              </span>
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
        ontology, is the ontology lift.
      </Typography>
    </Stack>
  );
}
