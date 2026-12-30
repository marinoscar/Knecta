/**
 * The Form tab of the dataset editor (#623, mock 03): the dataset's own
 * values and its fields. With `compact` (mock 09, while the relationships are
 * in focus) only the name and the source stay, and the rest is one line that
 * opens again.
 */
import { useState, type ReactNode } from 'react';
import { Box, Button, Card, CardContent, Chip, IconButton, Tooltip, Typography } from '@mui/material';
import { Add as AddIcon, DeleteOutline as RemoveIcon, Edit as EditIcon, ExpandMore as ExpandIcon, ViewColumnOutlined as ColumnsIcon } from '@mui/icons-material';
import type { SuggestionTarget } from '../../../../services/semanticModelSuggestions';
import type { Fragment } from '../../../../services/semanticModelAuthoring';
import { ResponsiveList, type Column } from '../../../../ui';
import { WarehouseAction } from '../../../access/WarehouseAccess';
import { SuggestButton } from '../../suggestions/SuggestButton';
import { SuggestionPanel } from '../../suggestions/SuggestionPanel';
import { datasetView, fieldSourceColumn, fieldValues, isKeyField } from '../../review/datasetDocument';
import type { ElementEditor } from '../useElementEditor';
import { fieldsOf, keyText, nameOf, parseKey, withContext, withKnecta, withPrimaryKey, withText, withUniqueKeys } from './datasetDraft';
import { ChipsInput, DraftText } from './DraftInputs';

export interface DatasetFormProps {
  modelId: string;
  fragment: Fragment;
  onChange: (next: (current: Fragment) => Fragment) => void;
  fieldProps: ElementEditor['fieldProps'];
  readOnly: boolean;
  /** The stored dataset: its Suggest buttons. */
  elementId: string | null;
  /** Under Description ("From the table comment"). */
  descriptionHelp?: string;
  /** Every field is still a column of the table the dataset came from. */
  onePerColumn: boolean;
  compact: boolean;
  onExpand: () => void;
  onAddField: () => void;
  /** Null when the connection cannot be read. */
  onAddColumns: (() => void) | null;
  onEditField: (index: number) => void;
  onRemoveField: (index: number) => void;
  /** Why a field the model has cannot be removed now; null when it can. */
  storedBlocked: string | null;
  /** Names of the fields the model already has: removing one rejects it. */
  storedFields: string[];
  /**
   * The dataset reads a query (#672): `source` stands in place of the Source
   * input, the primary key is required, and each field says which table its
   * column comes from, where the test of the query told.
   */
  query?: { source: ReactNode; from: Record<string, string> };
  /** Fields that cannot be removed here: the columns of a new query dataset. */
  lockedFields?: string[];
  /** Why the source, the keys and the list of fields cannot change; null when they can. */
  structureLocked?: string | null;
}

const TWO_COLUMNS = { display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 2, alignItems: 'start' } as const;

interface FieldRow {
  index: number;
  fragment: Fragment;
}

export function DatasetForm(p: DatasetFormProps) {
  const { fragment, onChange, fieldProps, readOnly, structureLocked = null } = p;
  const locked = readOnly || structureLocked !== null;
  const v = datasetView(fragment, '');
  const name = nameOf(fragment);
  const fields = fieldsOf(fragment);
  const names = fields.map(nameOf).filter(Boolean);
  const [suggest, setSuggest] = useState<SuggestionTarget | null>(null);

  const nameInput = (
    <DraftText label="Name" required mono value={name} readOnly={readOnly} onValue={(s) => onChange((f) => withText(f, 'name', s))} {...fieldProps('/name', 'Used in formulas and relationships')} />
  );
  const sourceInput = (
    <DraftText label="Source" required mono value={v.source} readOnly={locked} onValue={(s) => onChange((f) => withText(f, 'source', s))} {...fieldProps('/source', 'database.schema.table')} />
  );

  if (p.compact) {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 0.5 }}>
        <Box sx={TWO_COLUMNS}>
          {nameInput}
          {p.query ? <DraftText label="Source" value="A query. Show the details to see it." readOnly onValue={() => undefined} /> : sourceInput}
        </Box>
        <Box
          component="section"
          aria-label="Fields"
          sx={{ display: 'flex', alignItems: 'center', gap: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.default', pl: 2, pr: 0.5, minHeight: 48 }}
        >
          <Typography component="h3" variant="subtitle1" sx={{ whiteSpace: 'nowrap', fontWeight: 600 }}>
            Fields <Count n={fields.length} />
          </Typography>
          <Typography variant="body2" color="text.secondary" noWrap sx={{ fontFamily: 'monospace', flex: '1 1 0', minWidth: 0 }}>
            {names.join(', ')}
          </Typography>
          {v.primaryKey.length > 0 && (
            <Typography variant="caption" color="text.secondary" noWrap sx={{ display: { xs: 'none', sm: 'block' } }}>
              Primary key{' '}
              <Box component="span" sx={{ fontFamily: 'monospace', color: 'text.primary' }}>
                {v.primaryKey.join(', ')}
              </Box>
            </Typography>
          )}
          <Tooltip title="Show the details and fields">
            <IconButton aria-label="Show the details and fields" aria-expanded={false} onClick={p.onExpand} sx={{ width: 44, height: 44 }}>
              <ExpandIcon />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>
    );
  }

  // The box is there in every case: the AI providers answer after the form opened, and an input that changes its parent is mounted again and loses what is being typed
  const suggestible = (target: SuggestionTarget, input: ReactNode) => (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      {input}
      {p.elementId && !readOnly && (
        <Box sx={{ alignSelf: 'flex-end' }}>
          <SuggestButton target={target} active={suggest === target} onClick={() => setSuggest((c) => (c === target ? null : target))} />
        </Box>
      )}
      {p.elementId && !readOnly && suggest === target && (
        <SuggestionPanel
          modelId={p.modelId}
          elementId={p.elementId}
          elementKey={name}
          target={target}
          formSynonyms={v.synonyms}
          currentDescription={v.description}
          onAddSynonyms={(list) =>
            onChange((f) => {
              const cur = datasetView(f, '').synonyms;
              const fresh = list.filter((s) => !cur.some((x) => x.toLowerCase() === s.toLowerCase()));
              return withContext(f, 'synonyms', [...cur, ...fresh]);
            })
          }
          onUseDescription={(text) => onChange((f) => withText(f, 'description', text))}
          onClose={() => setSuggest(null)}
        />
      )}
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5, pt: 0.5 }}>
      <Box sx={TWO_COLUMNS}>
        {nameInput}
        <DraftText label="Display name" value={v.label} readOnly={readOnly} onValue={(s) => onChange((f) => withKnecta(f, 'label', s))} {...fieldProps('/custom_extensions', undefined, true)} />
        {p.query ? <Box sx={{ gridColumn: '1 / -1', minWidth: 0 }}>{p.query.source}</Box> : sourceInput}
        {suggestible(
          'description',
          <DraftText
            label="Description"
            multiline
            value={v.description}
            readOnly={readOnly}
            onValue={(s) => onChange((f) => withText(f, 'description', s))}
            {...fieldProps('/description', p.descriptionHelp)}
          />,
        )}
        <ChipsInput
          label="Primary key"
          mono
          options={names}
          placeholder="None"
          value={v.primaryKey}
          readOnly={locked}
          onValue={(list) => onChange((f) => withPrimaryKey(f, list))}
          {...fieldProps('/primary_key', p.query ? 'A query declares no key: choose the fields that identify a row. Check proves it.' : 'Chosen from the fields', true)}
          required={p.query !== undefined}
        />
        <ChipsInput
          label="Unique keys"
          mono
          freeSolo
          options={names}
          placeholder={v.uniqueKeys.length === 0 ? 'None' : undefined}
          value={v.uniqueKeys.map(keyText)}
          readOnly={locked}
          onValue={(list) => onChange((f) => withUniqueKeys(f, list.map(parseKey).filter((k) => k.length > 0)))}
          {...fieldProps('/unique_keys', 'Choose a field, or type a key of several: order_id + line_no', true)}
        />
        {suggestible(
          'synonyms',
          <ChipsInput
            label="Synonyms"
            commaSeparated
            freeSolo
            placeholder="Add a synonym"
            value={v.synonyms}
            readOnly={readOnly}
            onValue={(list) => onChange((f) => withContext(f, 'synonyms', list))}
            {...fieldProps('/ai_context/synonyms', undefined, true)}
          />,
        )}
        <DraftText
          label="Instructions for AI"
          multiline
          placeholder="Optional. For example: a return can cover part of an order line."
          InputLabelProps={{ shrink: true }}
          value={v.instructions}
          readOnly={readOnly}
          onValue={(s) => onChange((f) => withContext(f, 'instructions', s))}
          {...fieldProps('/ai_context')}
        />
      </Box>
      <Fields {...p} rows={fields.map((f, index) => ({ index, fragment: f }))} />
    </Box>
  );
}

function Count({ n, more }: { n: number; more?: string }) {
  return (
    <Box component="span" sx={{ color: 'text.secondary', fontWeight: 400 }}>
      · {n.toLocaleString('en-US')}
      {more}
    </Box>
  );
}

function Fields({ rows, fragment, readOnly, fieldProps, onePerColumn, onAddField, onAddColumns, onEditField, onRemoveField, storedFields, storedBlocked, query, lockedFields = [], structureLocked = null }: DatasetFormProps & { rows: FieldRow[] }) {
  const undescribed = rows.filter((r) => !fieldValues(r.fragment).description.trim()).length;

  const nameCell = (r: FieldRow) => {
    const problem = fieldProps(`/fields/${r.index}`, undefined, true);
    return (
      // `anywhere` lets the table squeeze this column to a few letters: from `md` a name of ordinary length keeps its line
      <Box sx={{ minWidth: { xs: 0, md: 170 } }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center' }}>
          <Typography component="span" variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 600, overflowWrap: 'anywhere', whiteSpace: 'normal' }}>
            {nameOf(r.fragment) || 'No name'}
          </Typography>
          {isKeyField(fragment, nameOf(r.fragment), r.fragment) && <Chip size="small" color="info" variant="outlined" label="Key" />}
          {fieldValues(r.fragment).isTime && <Chip size="small" color="info" variant="outlined" label="Time" />}
        </Box>
        {problem.error && (
          <Typography variant="caption" color="error" component="p" sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
            {problem.helperText}
          </Typography>
        )}
      </Box>
    );
  };
  const type = (r: FieldRow) => (
    <Typography variant="body2" color={fieldValues(r.fragment).dataType ? 'text.primary' : 'text.secondary'} sx={{ fontFamily: fieldValues(r.fragment).dataType ? 'monospace' : undefined }}>
      {fieldValues(r.fragment).dataType || 'Not recorded'}
    </Typography>
  );
  // Which table the column of a field comes from: only what the test of the query said
  const fromOf = (r: FieldRow): string | null => {
    const column = fieldSourceColumn(r.fragment);
    const table = column === null ? undefined : (query?.from[column] ?? Object.entries(query?.from ?? {}).find(([name]) => name.toLowerCase() === column.toLowerCase())?.[1]);
    return table ? (table.split('.').pop() ?? table) : null;
  };
  const showFrom = query !== undefined && rows.some((r) => fromOf(r) !== null);
  const from = (r: FieldRow) => {
    const table = fromOf(r);
    return (
      <Typography variant="body2" color={table ? 'text.primary' : 'text.secondary'} sx={{ fontFamily: table ? 'monospace' : undefined, overflowWrap: 'break-word', whiteSpace: 'normal', minWidth: 130 }}>
        {table ?? (fieldSourceColumn(r.fragment) === null ? 'Computed' : 'Not known')}
      </Typography>
    );
  };
  const description = (r: FieldRow) => {
    const text = fieldValues(r.fragment).description;
    return (
      <Typography variant="body2" color={text ? 'text.primary' : 'text.secondary'} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere', fontStyle: text ? undefined : 'italic' }}>
        {text || 'No description'}
      </Typography>
    );
  };
  const actions = (r: FieldRow) => {
    const name = nameOf(r.fragment) || `field ${r.index + 1}`;
    const stored = storedFields.includes(nameOf(r.fragment));
    const column = lockedFields.includes(nameOf(r.fragment));
    return (
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', flexShrink: 0 }}>
        <Tooltip title="Edit field">
          <IconButton aria-label={`Edit ${name}`} onClick={() => onEditField(r.index)} sx={{ width: 44, height: 44 }}>
            <EditIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Tooltip title={column ? 'A column of the query: take it out of the query with Edit query' : (stored && storedBlocked) || (stored ? 'Remove from the model (reject)' : 'Remove field')}>
          <span>
            <IconButton aria-label={`Remove ${name}`} onClick={() => onRemoveField(r.index)} disabled={column || (stored && storedBlocked !== null)} sx={{ width: 44, height: 44 }}>
              <RemoveIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      </Box>
    );
  };

  const columns: Column<FieldRow>[] = [
    { key: 'field', header: 'Field', width: '28%', render: nameCell },
    { key: 'type', header: 'Data type', width: 130, render: type },
    ...(showFrom ? [{ key: 'from', header: 'From', width: 190, render: from }] : []),
    { key: 'description', header: 'Description', grow: true, render: description },
    ...(readOnly ? [] : [{ key: 'actions', header: '', width: 104, align: 'right' as const, render: actions }]),
  ];
  const listProblem = fieldProps('/fields');

  return (
    <Box component="section" aria-label="Fields" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, flex: '1 1 auto' }}>
          Fields <Count n={rows.length} more={onePerColumn ? (query ? ', one per column of the query' : ', one per column') : ''} />
        </Typography>
        {undescribed > 0 && (
          <Typography variant="caption" color="text.secondary">
            {undescribed.toLocaleString('en-US')} {undescribed === 1 ? 'has' : 'have'} no description
          </Typography>
        )}
        {!readOnly && (
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', '& .MuiButton-root': { minHeight: { xs: 44, sm: 36 }, textTransform: 'none' } }}>
            <WarehouseAction blocked={structureLocked !== null}>
              <Button variant="outlined" startIcon={<AddIcon aria-hidden />} onClick={onAddField}>
                Add field
              </Button>
            </WarehouseAction>
            {onAddColumns && (
              <WarehouseAction blocked={structureLocked !== null}>
                <Button variant="outlined" startIcon={<ColumnsIcon aria-hidden />} onClick={onAddColumns}>
                  Add from columns
                </Button>
              </WarehouseAction>
            )}
          </Box>
        )}
      </Box>
      {listProblem.error && (
        <Typography variant="body2" color="error">
          {listProblem.helperText}
        </Typography>
      )}
      {rows.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ border: 1, borderStyle: 'dashed', borderColor: 'divider', borderRadius: 1, p: 2 }}>
          {query ? 'No fields yet. Add one by hand: each field reads a column of the query.' : 'No fields yet. Add one by hand, or fill in the source and add them from the columns of its table.'}
        </Typography>
      ) : (
        <Box sx={{ border: { md: 1 }, borderColor: { md: 'divider' }, borderRadius: 1, overflow: 'hidden' }}>
          <ResponsiveList
            aria-label="Fields of the dataset"
            items={rows}
            columns={columns}
            getKey={(r) => String(r.index)}
            renderCard={(r) => (
              <Card variant="outlined">
                <CardContent sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', p: 1.5, '&:last-child': { pb: 1.5 } }}>
                  <Box sx={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
                    {nameCell(r)}
                    {type(r)}
                    {showFrom && (
                      <Typography variant="caption" color="text.secondary" component="div">
                        From {from(r)}
                      </Typography>
                    )}
                    {description(r)}
                  </Box>
                  {!readOnly && actions(r)}
                </CardContent>
              </Card>
            )}
          />
        </Box>
      )}
      {!readOnly && storedFields.length > 0 && (
        <Typography variant="caption" color="text.secondary">
          {storedBlocked ? `${storedBlocked} to rename or remove a field the model already has.` : 'A field the model already has is saved on its own. Removing one rejects it: it leaves the model and stays in the review list.'}
        </Typography>
      )}
    </Box>
  );
}
