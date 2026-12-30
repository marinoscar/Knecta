/**
 * The Form tab of the metric editor (#625, mocks 07 and 08). Every input
 * reads the shared fragment and writes one value of it as typed; leaving a
 * text field takes the spaces around its text away. The formula stays as typed,
 * because "Insert a field" leaves it with the caret after a space; the editor
 * trims it when it checks or saves (`prepareMetric`). "Suggest" (a stored metric
 * only) fills the description or the synonyms, as in the other editors.
 */
import { useMemo, useState } from 'react';
import { Autocomplete, Box, Chip, TextField } from '@mui/material';
import { Close as RemoveIcon } from '@mui/icons-material';
import type { ModelElement } from '../../../services/semanticModelElements';
import type { SuggestionTarget } from '../../../services/semanticModelSuggestions';
import { formulaFields, mergeSynonyms, metricValues, tidyMetricValue, withMetricValue, type MetricValues } from '../review/metricDocument';
import { SuggestButton } from '../suggestions/SuggestButton';
import { SuggestionPanel } from '../suggestions/SuggestionPanel';
import { problemsAt } from './draftProblems';
import { FormulaInput } from './FormulaInput';
import { NumberFormatInput } from './NumberFormatInput';
import { isNumberFormatProblem } from './numberFormatValue';
import type { ElementEditor } from './useElementEditor';

/** The plain text inputs. */
type TextKey = Exclude<keyof MetricValues, 'synonyms' | 'expression' | 'numberFormat'>;

export interface MetricFormProps {
  editor: ElementEditor;
  modelId: string;
  document: Record<string, unknown> | null;
  /** The stored metric "Suggest" asks about; null hides the buttons. */
  suggestFor: ModelElement | null;
}

export function MetricForm({ editor: e, modelId, document, suggestFor }: MetricFormProps) {
  const values = useMemo(() => metricValues(e.fragment), [e.fragment]);
  const fields = useMemo(() => formulaFields(document), [document]);
  const [synonymDraft, setSynonymDraft] = useState('');
  const [suggest, setSuggest] = useState<SuggestionTarget | null>(null);

  const set = <K extends keyof MetricValues>(key: K, value: MetricValues[K]) => e.update((f) => withMetricValue(f, key, value));
  const tidy = (key: TextKey) => () => {
    if (e.readOnly || !e.dirty) return;
    const next = tidyMetricValue(e.fragment, key);
    if (next !== e.fragment) e.update(next);
  };
  const addSynonyms = (added: string[]) => {
    const next = mergeSynonyms(values.synonyms, added);
    if (next.length > values.synonyms.length) set('synonyms', next);
  };

  // The display name and the number format share the pointer of the extension: the message tells them apart
  const formatProblems = e.problems.filter((p) => isNumberFormatProblem(p.message));
  const fieldProps: ElementEditor['fieldProps'] = (pointer, helper, deep) => {
    if (pointer !== '/custom_extensions') return e.fieldProps(pointer, helper, deep);
    const own = problemsAt(e.problems, pointer, deep).filter((p) => !isNumberFormatProblem(p.message));
    return { error: own.length > 0, helperText: own.length > 0 ? own.map((p) => p.message).join(' ') : helper };
  };

  /** A text input of the fragment, with the problems at its pointer. */
  const field = (key: TextKey, label: string, pointer: string, deep = false) => (
    <TextField
      label={label}
      value={values[key]}
      onChange={(ev) => set(key, ev.target.value)}
      onBlur={tidy(key)}
      fullWidth
      multiline={key === 'description'}
      required={key === 'name' && !e.readOnly}
      InputProps={{ readOnly: e.readOnly, ...(key === 'name' ? { sx: { '& input': { fontFamily: 'monospace' } } } : {}) }}
      {...fieldProps(pointer, undefined, deep)}
    />
  );

  const suggestion = (target: SuggestionTarget) =>
    suggestFor && !e.readOnly ? (
      <>
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 0.75 }}>
          <SuggestButton target={target} active={suggest === target} onClick={() => setSuggest((cur) => (cur === target ? null : target))} />
        </Box>
        {suggest === target && (
          <Box sx={{ mt: 1 }}>
            <SuggestionPanel
              modelId={modelId}
              elementId={suggestFor.id}
              elementKey={suggestFor.name}
              target={target}
              formSynonyms={values.synonyms}
              currentDescription={values.description}
              onAddSynonyms={addSynonyms}
              onUseDescription={(text) => set('description', text)}
              onClose={() => setSuggest(null)}
            />
          </Box>
        )}
      </>
    ) : null;

  const formula = e.fieldProps(
    '/expression',
    <>
      ANSI SQL over <code>dataset.field</code>
    </>,
    true,
  );

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 2.5, alignItems: 'start' }}>
        {field('name', 'Name', '/name')}
        {field('label', 'Display name', '/custom_extensions', true)}
      </Box>
      <FormulaInput
        value={values.expression}
        onChange={(v) => set('expression', v)}
        readOnly={e.readOnly || e.textsOnly !== null}
        fields={fields}
        error={formula.error}
        helperText={formula.helperText}
      />
      <NumberFormatInput
        value={values.numberFormat}
        onChange={(v) => set('numberFormat', v)}
        readOnly={e.readOnly}
        error={formatProblems.map((p) => p.message).join(' ') || undefined}
      />
      <Box>
        {field('description', 'Description', '/description')}
        {suggestion('description')}
      </Box>
      {field('question', 'Business question', '/ai_context/examples', true)}
      <Box>
        <Autocomplete
          multiple
          freeSolo
          options={[]}
          value={values.synonyms}
          inputValue={synonymDraft}
          onInputChange={(_ev, v, reason) => {
            // MUI clears the text on blur; onBlur below adds it first
            if (reason !== 'reset' || v === '') setSynonymDraft(v);
          }}
          onChange={(_ev, next) => {
            if (next.length > values.synonyms.length) addSynonyms(next.slice(values.synonyms.length));
            else set('synonyms', next);
          }}
          readOnly={e.readOnly}
          disableClearable
          renderTags={(tags, tagProps) =>
            tags.map((s, index) => {
              const { key, onDelete, ...rest } = tagProps({ index });
              return <Chip key={key} label={s} variant="outlined" {...rest} {...(e.readOnly ? {} : { onDelete, deleteIcon: <RemoveIcon aria-label={`Remove ${s}`} /> })} />;
            })
          }
          renderInput={(params) => (
            <TextField
              {...params}
              label="Synonyms"
              placeholder={e.readOnly ? undefined : 'Add a synonym'}
              onBlur={() => {
                if (synonymDraft.trim()) addSynonyms([synonymDraft]);
                setSynonymDraft('');
              }}
              {...e.fieldProps('/ai_context/synonyms', e.readOnly ? undefined : 'Press Enter after each one', true)}
            />
          )}
        />
        {suggestion('synonyms')}
      </Box>
    </Box>
  );
}
