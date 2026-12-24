/** Step 2 of "New semantic model" (#643): the name of the model and its generation context. */
import { useState, type ReactNode } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Box, Button, Paper, TextField, Typography } from '@mui/material';
import { ArrowBack as BackIcon, ArrowForward as NextIcon, ExpandMore as ExpandIcon } from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';
import type { ContextDraft } from '../context/contextDraft';
import { ContextSizeMeter } from '../context/ContextSizeMeter';
import { GenerationContextEditor } from '../context/GenerationContextEditor';
import { isOver, useContextMeasure } from '../context/useContextMeasure';
import { useModelNameCheck } from './useModelNameCheck';
import type { TablePicker } from './useTablePicker';

/** Next waits this long for the size and the name; then the run's own checks answer. */
const CHECK_TIMEOUT_MS = 5000;
const MAX_NAME = 255;
const MAX_DESCRIPTION = 1000;

export interface NameContextStepProps {
  picker: TablePicker;
  modelName: string;
  onModelName: (value: string) => void;
  /** The name the last start was refused for. */
  refusedName: string | null;
  description: string;
  onDescription: (value: string) => void;
  draft: ContextDraft;
  onBack: () => void;
  onNext: () => void;
}

const n = (v: number) => v.toLocaleString('en-US');
const within = <T,>(answer: Promise<T>, otherwise: T) => Promise.race([answer, new Promise<T>((resolve) => setTimeout(() => resolve(otherwise), CHECK_TIMEOUT_MS))]);

export function NameContextStep({ picker, modelName, onModelName, refusedName, description, onDescription, draft, onBack, onNext }: NameContextStepProps) {
  const { selection, nameOf } = picker;
  const tables = [...selection.tables.values()];
  const uncounted = tables.filter((t) => t.columnCount === undefined).length;
  const columns = tables.reduce((sum, t) => sum + (t.columnCount ?? 0), 0);

  const meter = useContextMeasure(draft, tables.length > 0 && uncounted === 0 ? { tables: tables.length, columns } : undefined);
  const names = useModelNameCheck(refusedName);
  const [checking, setChecking] = useState(false);
  const taken = names.taken(modelName);
  const nameMissing = modelName.trim().length === 0;

  const next = async () => {
    setChecking(true);
    // A text typed a moment ago is not measured yet, and a name just typed not checked
    const [size, nameTaken] = await Promise.all([within(meter.settle(), null), within(names.check(modelName), false)]);
    setChecking(false);
    if (!nameTaken && !(size && isOver(size))) onNext();
  };

  const panel = { p: { xs: 2, sm: 2.5 }, minWidth: 0 };
  return (
    <>
      <Box sx={{ display: 'grid', gap: 2, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 320px' } }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <Paper variant="outlined" component="section" aria-labelledby="wizard-name-title" sx={panel}>
            <Typography id="wizard-name-title" component="h2" variant="h6" sx={{ mb: 2 }}>
              Name
            </Typography>
            <TextField
              fullWidth
              required
              label="Model name"
              value={modelName}
              onChange={(e) => onModelName(e.target.value)}
              onBlur={() => void names.check(modelName)}
              error={taken}
              helperText={taken ? 'A semantic model already has this name. Choose another one.' : 'What people call this area of the business, for example "Ventas y operaciones".'}
              FormHelperTextProps={taken ? { role: 'alert' } : undefined}
              inputProps={{ maxLength: MAX_NAME }}
              sx={{ mb: 2 }}
            />
            <TextField
              fullWidth
              label="Short description (optional)"
              value={description}
              onChange={(e) => onDescription(e.target.value)}
              helperText="Without one, the agent writes it."
              inputProps={{ maxLength: MAX_DESCRIPTION }}
            />
          </Paper>
          <Paper variant="outlined" component="section" aria-labelledby="wizard-context-title" sx={{ ...panel, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 2 }}>
              <Typography id="wizard-context-title" component="h2" variant="h6">
                Generation context
              </Typography>
              <Typography variant="body2" sx={{ color: 'success.main', fontWeight: 500 }}>
                No length limit
              </Typography>
            </Box>
            <Typography variant="body2" color="text.secondary">
              Tell the agent what it cannot see in the data: what the business calls things, how the connections relate, what to ignore. Every AI step reads all of it, and it is saved with the model.
            </Typography>
            <GenerationContextEditor draft={draft} label="Generation context" />
            <ContextSizeMeter meter={meter} bannerId="wizard-context-over" overConsequence="Shorten the text or remove a file to go on." perRunUnknown={uncounted > 0} />
          </Paper>
        </Box>

        <Box component="aside" aria-label="Help for this step" sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <SidePanel title="Your selection">
            <Box component="dl" sx={{ m: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
              <Fact label="Tables">{n(tables.length)}</Fact>
              <Fact label={selection.connectionIds.length === 1 ? 'Connection' : 'Connections'}>{selection.connectionIds.map(nameOf).join(', ')}</Fact>
              <Fact label="Columns to profile">{uncounted === tables.length ? 'Not known' : uncounted > 0 ? `more than ${n(columns)}` : `about ${n(columns)}`}</Fact>
            </Box>
            <Button onClick={onBack} sx={{ minHeight: 44, ml: -1, mb: -1 }}>
              Change tables
            </Button>
          </SidePanel>
          <SidePanel title="What to write">
            <Hint term="Business words.">Names people use that differ from column names.</Hint>
            <Hint term="Links between connections.">Which keys mean the same thing in two systems, and which do not.</Hint>
            <Hint term="Rules.">How a number is counted, fiscal calendar, currency.</Hint>
            <Hint term="What to leave out.">Technical columns and tables nobody asks about.</Hint>
          </SidePanel>
          <SidePanel title="Where it is used">
            <Typography variant="body2" color="text.secondary">
              Describing tables and fields, finding relationships within and across connections, proposing metrics, and every later regeneration or suggestion. Edit it any time with the model&apos;s Context button.
            </Typography>
          </SidePanel>
        </Box>
      </Box>

      <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, mt: 3 }}>
        <Button startIcon={<BackIcon />} onClick={onBack} sx={{ minHeight: 44 }}>
          Back to tables
        </Button>
        <Button
          variant="contained"
          endIcon={<NextIcon />}
          disabled={!picker.canContinue || nameMissing || taken || meter.over || checking}
          aria-describedby={meter.over ? 'wizard-context-over' : undefined}
          onClick={() => void next()}
          sx={{ minHeight: 44 }}
        >
          {checking ? 'Checking...' : 'Next: generate'}
        </Button>
      </Box>
    </>
  );
}

/** A card next to the editor; on a phone it is closed, under the editor. */
function SidePanel({ title, children }: { title: string; children: ReactNode }) {
  const { isPhone } = useBreakpoint();
  if (isPhone) {
    return (
      <Accordion variant="outlined" disableGutters sx={{ borderRadius: 1, '&::before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<ExpandIcon />} sx={{ minHeight: 48 }}>
          <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>
            {title}
          </Typography>
        </AccordionSummary>
        <AccordionDetails>{children}</AccordionDetails>
      </Accordion>
    );
  }
  return (
    <Paper variant="outlined" component="section" sx={{ p: 2.5, minWidth: 0 }}>
      <Typography component="h2" variant="h6" sx={{ mb: 1.5 }}>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
      <Typography component="dt" variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
        {label}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, textAlign: 'right', overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
    </Box>
  );
}

function Hint({ term, children }: { term: string; children: string }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ '& + &': { mt: 1.25 } }}>
      <Box component="strong" sx={{ color: 'text.primary', fontWeight: 600 }}>
        {term}
      </Box>{' '}
      {children}
    </Typography>
  );
}
