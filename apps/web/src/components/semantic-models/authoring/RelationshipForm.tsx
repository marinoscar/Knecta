/**
 * The form of one relationship (#624, mock 05): name, the two datasets, the
 * column pairs, cardinality and description. It holds no state: it reads a
 * fragment and hands back an edited one, so the YAML tab shows the same draft.
 *
 * With `fixedDataset` (a dataset that is not stored yet, #623) the side that
 * holds it cannot be changed; "Swap" still puts it on the other side.
 */
import { Autocomplete, Box, Button, IconButton, MenuItem, TextField, Tooltip, Typography } from '@mui/material';
import { Add as AddIcon, DeleteOutline as RemoveIcon, SwapHoriz as SwapIcon } from '@mui/icons-material';
import type { ReactNode } from 'react';
import type { Fragment } from '../../../services/semanticModelAuthoring';
import {
  CARDINALITY_LABEL,
  isProposedName,
  relationshipValues,
  withEnds,
  withEndsSwapped,
  withRelationshipValues,
  type Cardinality,
  type RelationshipDataset,
  type RelationshipValues,
} from './relationshipFragment';
import type { ElementEditor } from './useElementEditor';

export interface RelationshipFormProps {
  fragment: Fragment;
  /** `editor.update`. */
  onChange: (next: (current: Fragment) => Fragment) => void;
  /** What the pickers offer: `relationshipDatasets(document, unsaved)`. */
  datasets: RelationshipDataset[];
  /** Names of the other relationships, so the proposed name is a free one. */
  takenNames: string[];
  /** A new relationship: its name follows the datasets until a person changes it. */
  proposeName: boolean;
  /** The name of a dataset that has to stay one of the two ends. */
  fixedDataset?: string;
  /** `editor.fieldProps`. */
  fieldProps: ElementEditor['fieldProps'];
  readOnly?: boolean;
  /** Only the name and the description can change. */
  textsOnly?: boolean;
}

const TOUCH = { '& .MuiInputBase-root': { minHeight: 44 } };
const MONO = { ...TOUCH, '& input': { fontFamily: 'monospace' } };

function Picker({ label, value, options, onChange, disabled, error, helperText, emptyText }: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
  disabled?: boolean;
  error: boolean;
  helperText: ReactNode;
  emptyText: string;
}) {
  // A name typed in the YAML may not exist; it is shown, and the check says so
  const shown = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <Autocomplete
      options={shown}
      value={value || null}
      onChange={(_e, v) => onChange(v ?? '')}
      disabled={disabled}
      autoHighlight
      fullWidth
      noOptionsText={emptyText}
      ListboxProps={{ sx: { '& .MuiAutocomplete-option': { minHeight: 44, fontFamily: 'monospace' } } }}
      sx={MONO}
      renderInput={(params) => <TextField {...params} label={label} required error={error} helperText={helperText} />}
    />
  );
}

function cardinalityHelp(v: RelationshipValues): string {
  const [from, to] = [v.from || 'the first dataset', v.to || 'the second'];
  if (v.cardinality === 'one_to_one') return `One row of ${from} for one row of ${to}`;
  if (v.cardinality === 'many_to_one') return `Many rows of ${from} for one row of ${to}`;
  return 'Not set yet';
}

export function RelationshipForm({ fragment, onChange, datasets, takenNames, proposeName, fixedDataset, fieldProps, readOnly = false, textsOnly = false }: RelationshipFormProps) {
  const joinLocked = readOnly || textsOnly;
  const v = relationshipValues(fragment);
  const names = datasets.map((d) => d.name);
  const fields = (dataset: string) => datasets.find((d) => d.name === dataset)?.fields ?? [];
  const set = (change: (current: RelationshipValues) => Partial<RelationshipValues>) => onChange((f) => withRelationshipValues(f, change(relationshipValues(f))));
  const setPair = (i: number, side: 'from' | 'to', column: string) => set((c) => ({ pairs: c.pairs.map((p, j) => (j === i ? { ...p, [side]: column } : p)) }));

  const fixedSide = fixedDataset === undefined ? null : v.from === fixedDataset ? 'from' : v.to === fixedDataset ? 'to' : null;
  const ends = (['from', 'to'] as const).map((side) => {
    const fixed = fixedSide === side;
    return (
      <Picker
        key={side}
        label={side === 'from' ? 'From dataset' : 'To dataset'}
        value={v[side]}
        options={names}
        onChange={(name) => onChange((f) => withEnds(f, { [side]: name }, datasets, takenNames, proposeName))}
        disabled={joinLocked || fixed}
        emptyText="No dataset matches"
        {...fieldProps(`/${side}`, fixed ? 'The new dataset' : undefined)}
      />
    );
  });

  // A problem of a whole column list, not of one column in it
  const listProblems = (['from_columns', 'to_columns'] as const).map((key) => fieldProps(`/${key}`)).filter((p) => p.error);
  const canSwap = !joinLocked && (v.from !== '' || v.to !== '');

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <TextField
        label="Name"
        required
        fullWidth
        value={v.name}
        onChange={(e) => set(() => ({ name: e.target.value }))}
        disabled={readOnly}
        inputProps={{ spellCheck: false, autoCapitalize: 'none' }}
        sx={MONO}
        {...fieldProps('/name', proposeName && isProposedName(v, takenNames) ? 'Proposed from the two datasets; you can change it' : undefined)}
      />

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) 44px minmax(0, 1fr)' }, columnGap: 1, rowGap: 1, alignItems: 'start' }}>
        {ends[0]}
        <Tooltip title="Swap the two datasets">
          <Box component="span" sx={{ justifySelf: 'center', alignSelf: 'start', mt: { xs: 0, sm: 0.75 } }}>
            <IconButton aria-label="Swap the two datasets" onClick={() => onChange((f) => withEndsSwapped(f, takenNames, proposeName))} disabled={!canSwap} sx={{ width: 44, height: 44 }}>
              <SwapIcon sx={{ transform: { xs: 'rotate(90deg)', sm: 'none' } }} />
            </IconButton>
          </Box>
        </Tooltip>
        {ends[1]}
      </Box>

      <Box role="group" aria-label="Column pairs" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
          <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
            Column pairs
          </Typography>
          {!joinLocked && (
            <Button variant="outlined" startIcon={<AddIcon />} onClick={() => set((c) => ({ pairs: [...c.pairs, { from: '', to: '' }] }))} sx={{ minHeight: { xs: 44, sm: 36 }, textTransform: 'none' }}>
              Add pair
            </Button>
          )}
        </Box>
        {v.pairs.map((p, i) => (
          <Box
            key={i}
            role="group"
            aria-label={`Column pair ${i + 1}`}
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: 'minmax(0, 1fr) 44px', sm: 'minmax(0, 1fr) auto minmax(0, 1fr) 44px' },
              columnGap: 1,
              rowGap: 1.5,
              alignItems: 'start',
            }}
          >
            <Box sx={{ gridColumn: { xs: 1, sm: 1 }, minWidth: 0 }}>
              <Picker
                label={v.from ? `Column of ${v.from}` : 'Column'}
                value={p.from}
                options={fields(v.from)}
                onChange={(c) => setPair(i, 'from', c)}
                disabled={joinLocked || !v.from}
                emptyText={v.from ? 'No field matches' : 'Choose the dataset first'}
                {...fieldProps(`/from_columns/${i}`)}
              />
            </Box>
            <Typography aria-hidden color="text.secondary" sx={{ display: { xs: 'none', sm: 'block' }, px: 0.5, mt: 2 }}>
              =
            </Typography>
            <Box sx={{ gridColumn: { xs: 1, sm: 3 }, gridRow: { xs: 2, sm: 1 }, minWidth: 0 }}>
              <Picker
                label={v.to ? `Column of ${v.to}` : 'Column'}
                value={p.to}
                options={fields(v.to)}
                onChange={(c) => setPair(i, 'to', c)}
                disabled={joinLocked || !v.to}
                emptyText={v.to ? 'No field matches' : 'Choose the dataset first'}
                {...fieldProps(`/to_columns/${i}`)}
              />
            </Box>
            <IconButton
              aria-label={`Remove column pair ${i + 1}`}
              onClick={() => set((c) => ({ pairs: c.pairs.filter((_, j) => j !== i) }))}
              disabled={joinLocked || v.pairs.length === 1}
              sx={{ width: 44, height: 44, gridColumn: { xs: 2, sm: 4 }, gridRow: 1, mt: 0.75 }}
            >
              <RemoveIcon />
            </IconButton>
          </Box>
        ))}
        {listProblems.map((p, i) => (
          <Typography key={i} variant="caption" color="error">
            {p.helperText}
          </Typography>
        ))}
      </Box>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 2, alignItems: 'start' }}>
        <TextField
          select
          label="Cardinality"
          value={v.cardinality}
          onChange={(e) => set(() => ({ cardinality: e.target.value as Cardinality }))}
          disabled={joinLocked}
          sx={TOUCH}
          {...fieldProps('/custom_extensions', cardinalityHelp(v), true)}
        >
          {(Object.keys(CARDINALITY_LABEL) as Cardinality[]).map((c) => (
            <MenuItem key={c} value={c} sx={{ minHeight: 44 }}>
              {CARDINALITY_LABEL[c]}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          label="Description"
          value={v.description}
          onChange={(e) => set(() => ({ description: e.target.value }))}
          disabled={readOnly}
          multiline
          maxRows={4}
          sx={TOUCH}
          {...fieldProps('/ai_context', 'What the join means. The Data Agent reads it.', true)}
        />
      </Box>
    </Box>
  );
}
