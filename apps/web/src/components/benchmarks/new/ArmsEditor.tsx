// The arms of the new benchmark form (BM.15, #252; spec §11.2): label, provider,
// model, mode and semantics per arm; add and remove up to `maxArms`. Each arm is a
// labelled group so a screen reader hears "Arm 2, Provider". Semantics (BM.19,
// #295): Gold (the installed model) or Generated (the suite's generated variant);
// Generated is disabled with the reason when the variant is not ready, is stale,
// or the suite is an ontology suite. A schema-only arm has no semantics.
// MDL.9 (#1395): with registered models, one Model select lists them by provider
// (one that is off says so; one of a provider that is off cannot be chosen), then
// the providers without a registered model, which take a model name.
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import {
  Box,
  Button,
  FormControl,
  FormHelperText,
  IconButton,
  InputLabel,
  ListSubheader,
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
import { NO_MODELS, modelsByProvider, type ModelCatalogue } from './models';

export interface ArmsEditorProps {
  arms: ArmDraft[];
  providers: LLMProviderInfo[];
  /** The registered models; without any, each arm names a provider and a model. */
  catalogue?: ModelCatalogue;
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

/** A provider in the Model select, beside the ids of registered models. */
const PROVIDER_VALUE = 'provider:';
const SUBHEADER = { lineHeight: 1.4, py: 1, bgcolor: 'transparent', overflowWrap: 'anywhere' } as const;

interface ModelSelectProps {
  id: string;
  arm: ArmDraft;
  providers: LLMProviderInfo[];
  catalogue: ModelCatalogue;
  error?: string;
  disabled?: boolean;
  onChange: (patch: Partial<ArmDraft>) => void;
}

function ModelSelect({ id, arm, providers, catalogue, error, disabled, onChange }: ModelSelectProps) {
  const chosen = catalogue.models.find((m) => m.id === arm.modelId);
  // A provider without a registered model, and the one an arm already names (a benchmark run again).
  const byName = providers.filter((p) => p.id === arm.providerId || !catalogue.models.some((m) => m.providerId === p.id));
  const groups = modelsByProvider(catalogue.models);
  const notListed = !!arm.modelId && !chosen;
  const value = arm.modelId ? arm.modelId : byName.some((p) => p.id === arm.providerId) ? `${PROVIDER_VALUE}${arm.providerId}` : '';
  let help = error;
  if (!help && chosen) help = chosen.off ? `${chosen.providerName}. This model is off; a benchmark can still run on it.` : chosen.providerName;
  if (!help && notListed) help = 'Not in the list of models you can use. It may be off.';
  return (
    <FormControl fullWidth error={!!error} disabled={disabled} sx={{ gridColumn: { md: arm.modelId ? 'provider-start / model-end' : 'provider' }, gridRow: { md: 1 }, minWidth: 0 }}>
      <InputLabel id={`${id}-label`}>Model</InputLabel>
      <Select
        labelId={`${id}-label`}
        id={id}
        label="Model"
        value={value}
        inputProps={{ 'aria-describedby': help ? `${id}-help` : undefined }}
        renderValue={() => {
          if (chosen) return `${chosen.name}${chosen.off ? ' (off)' : ''}`;
          if (arm.modelId) return arm.modelName ?? 'Model not listed';
          const provider = byName.find((p) => p.id === arm.providerId);
          return provider ? providerOptionLabel(provider) : '';
        }}
        onChange={(ev) => {
          const next = String(ev.target.value);
          if (next.startsWith(PROVIDER_VALUE)) onChange({ modelId: undefined, modelName: undefined, providerId: next.slice(PROVIDER_VALUE.length), model: '' });
          else if (next) onChange({ modelId: next, modelName: catalogue.models.find((m) => m.id === next)?.name, providerId: '', model: '' });
        }}
      >
        {groups.flatMap((g) => [
          <ListSubheader key={g.id} disableSticky sx={SUBHEADER}>
            {g.name}
          </ListSubheader>,
          ...g.models.map((m) => (
            <MenuItem key={m.id} value={m.id} disabled={!!m.unavailable} sx={{ minHeight: 44, whiteSpace: 'normal' }}>
              <ListItemText primary={m.name} secondary={m.unavailable ?? (m.off ? 'Off. A benchmark can still run on it.' : undefined)} />
            </MenuItem>
          )),
        ])}
        {byName.length > 0 && (
          <ListSubheader disableSticky sx={SUBHEADER}>
            By provider and model name
          </ListSubheader>
        )}
        {byName.map((p) => (
          <MenuItem key={p.id} value={`${PROVIDER_VALUE}${p.id}`} sx={{ minHeight: 44, whiteSpace: 'normal' }}>
            {providerOptionLabel(p)}
          </MenuItem>
        ))}
        {/* Keeps the choice of a benchmark run again while it is not in the list. */}
        {notListed && (
          <MenuItem value={arm.modelId} sx={{ display: 'none' }}>
            {arm.modelName ?? 'Model not listed'}
          </MenuItem>
        )}
      </Select>
      {help && (
        <FormHelperText id={`${id}-help`} sx={{ '&.Mui-disabled': { color: 'text.secondary' } }}>
          {help}
        </FormHelperText>
      )}
    </FormControl>
  );
}

export function ArmsEditor({
  arms,
  providers,
  catalogue = NO_MODELS,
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
  const registered = catalogue.models.length > 0;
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
        // An arm of a benchmark run again can name a model when none is listed.
        const byModel = registered || !!arm.modelId;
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
              placeholder={effectiveArmLabel({ ...arm, label: '' }, providers, catalogue.models)}
              onChange={(ev) => onChange(i, { label: ev.target.value })}
              error={!!e.label}
              helperText={e.label}
              disabled={disabled}
              fullWidth
              InputLabelProps={{ shrink: true }}
              sx={{ gridArea: { md: 'label' } }}
            />
            {byModel ? (
              <ModelSelect
                id={ids.provider}
                arm={arm}
                providers={providers}
                catalogue={catalogue}
                error={errors[i]?.modelId ?? e.providerId}
                disabled={disabled}
                onChange={(patch) => onChange(i, patch)}
              />
            ) : (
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
            )}
            {!arm.modelId && (
              <TextField
                label={byModel ? 'Model name' : 'Model'}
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
            )}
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
        <Button variant="outlined" startIcon={<AddIcon />} onClick={onAdd} disabled={disabled || full || (providers.length === 0 && !registered)} sx={{ minHeight: 44 }}>
          Add arm
        </Button>
        {full && (
          <Typography variant="body2" color="text.secondary" component="span" sx={{ ml: 2 }}>
            Up to {maxArms} arms.
          </Typography>
        )}
      </Box>
      {catalogue.failed && (
        <Typography variant="body2" color="text.secondary">
          The registered models could not be read. Reload the page to choose one.
        </Typography>
      )}
      {registered && !catalogue.complete && (
        <Typography variant="body2" color="text.secondary">
          Only the models you can use now are listed. An administrator of the providers also sees the ones that are off.
        </Typography>
      )}
      <Typography variant="body2" color="text.secondary">
        A schema-only arm gets the raw table list in one prompt and no ontology. The gap to its twin, the same provider and model with the
        ontology, is the ontology lift. Generated semantics answer on the model Knecta wrote for the suite, so the gap to a gold arm measures the
        whole pipeline.
      </Typography>
    </Stack>
  );
}
