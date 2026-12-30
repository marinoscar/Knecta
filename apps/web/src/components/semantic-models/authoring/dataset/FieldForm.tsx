/**
 * The form of one field in the field editor (#623). It only changes the
 * fragment it is given; `FieldEditor` applies or stores it. (`FieldPanel` of
 * the review list edits a stored field without its name.)
 */
import { Box, FormControlLabel, Switch } from '@mui/material';
import type { Fragment } from '../../../../services/semanticModelAuthoring';
import { fieldValues } from '../../review/datasetDocument';
import { problemsAt } from '../draftProblems';
import { NumberFormatInput } from '../NumberFormatInput';
import { isNumberFormatProblem, mayBeNumber } from '../numberFormatValue';
import type { ElementEditor } from '../useElementEditor';
import { nameOf, withContext, withExpression, withKnecta, withNumberFormat, withText, withTime } from './datasetDraft';
import { ChipsInput, DraftText } from './DraftInputs';

export interface FieldFormProps {
  fragment: Fragment;
  onChange: (next: (current: Fragment) => Fragment) => void;
  /** Why the name cannot change now; null when it can. */
  nameLocked: string | null;
  /** A new field: its expression is the column of its name until a person writes another one. */
  isNew: boolean;
  readOnly: boolean;
  /** Only the name and the texts can change. */
  textsOnly?: boolean;
  fieldProps: ElementEditor['fieldProps'];
  /** The problems the form shows: those of the number format are shown at its own section. */
  problems?: ElementEditor['problems'];
}

export function FieldForm({ fragment, onChange, nameLocked, isNew, readOnly, textsOnly = false, fieldProps, problems = [] }: FieldFormProps) {
  const v = fieldValues(fragment);
  const name = nameOf(fragment);
  // Renaming a field that exists must not move it to another column
  const follows = isNew && (v.expression === '' || v.expression === name);
  const formatProblems = problems.filter((p) => isNumberFormatProblem(p.message));
  // The data type shares its pointer with the number format: the message tells them apart
  const dataTypeHint = 'For example: integer, varchar, timestamp';
  const typeProblems = problemsAt(problems, '/custom_extensions', true).filter((p) => !isNumberFormatProblem(p.message));
  const dataTypeProps =
    formatProblems.length > 0
      ? { error: typeProblems.length > 0, helperText: typeProblems.map((p) => p.message).join(' ') || dataTypeHint }
      : fieldProps('/custom_extensions', dataTypeHint, true);
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 2, pt: 0.5, alignItems: 'start' }}>
      <DraftText
        label="Name"
        required
        mono
        value={name}
        readOnly={readOnly || nameLocked !== null}
        onValue={(s) => onChange((f) => (follows ? withExpression(withText(f, 'name', s), s) : withText(f, 'name', s)))}
        {...fieldProps('/name', nameLocked ?? 'Used in formulas and relationships')}
      />
      <DraftText label="Display name" value={v.label} readOnly={readOnly} onValue={(s) => onChange((f) => withText(f, 'label', s))} {...fieldProps('/label')} />
      <DraftText
        label="Expression"
        required
        mono
        value={v.expression}
        readOnly={readOnly || textsOnly}
        onValue={(s) => onChange((f) => withExpression(f, s))}
        {...fieldProps('/expression', 'A column of the table, or SQL over its columns', true)}
      />
      <DraftText label="Data type" mono value={v.dataType} readOnly={readOnly || textsOnly} onValue={(s) => onChange((f) => withKnecta(f, 'data_type', s))} {...dataTypeProps} />
      {(v.numberFormat !== null || mayBeNumber(v.dataType)) && (
        <Box sx={{ gridColumn: '1 / -1', minWidth: 0 }}>
          <NumberFormatInput
            value={v.numberFormat}
            onChange={(format) => onChange((f) => withNumberFormat(f, format))}
            readOnly={readOnly}
            error={formatProblems.map((p) => p.message).join(' ') || undefined}
          />
        </Box>
      )}
      <DraftText
        label="Description"
        multiline
        minRows={2}
        value={v.description}
        readOnly={readOnly}
        onValue={(s) => onChange((f) => withText(f, 'description', s))}
        {...fieldProps('/description')}
      />
      <DraftText
        label="Instructions for AI"
        multiline
        minRows={2}
        value={v.instructions}
        readOnly={readOnly}
        onValue={(s) => onChange((f) => withContext(f, 'instructions', s))}
        {...fieldProps('/ai_context', 'Optional')}
      />
      <ChipsInput
        label="Synonyms"
        commaSeparated
        freeSolo
        placeholder="Add a synonym"
        value={v.synonyms}
        readOnly={readOnly}
        onValue={(list) => onChange((f) => withContext(f, 'synonyms', list))}
        {...fieldProps('/ai_context/synonyms', undefined, true)}
      />
      <ChipsInput
        label="Examples"
        freeSolo
        placeholder="Add an example question"
        value={v.examples}
        readOnly={readOnly}
        onValue={(list) => onChange((f) => withContext(f, 'examples', list))}
        {...fieldProps('/ai_context/examples', undefined, true)}
      />
      <FormControlLabel
        sx={{ minHeight: 44, ml: 0 }}
        control={<Switch checked={v.isTime} disabled={readOnly || textsOnly} onChange={(e) => onChange((f) => withTime(f, e.target.checked))} />}
        label="Time dimension"
      />
    </Box>
  );
}
