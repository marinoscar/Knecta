/**
 * The panel of one field (SMQ.12, mock 2), with two tabs.
 *
 * Form: display name, description, datatype (read-only when the catalog gave
 * it), time dimension, expression, synonyms as chips with Add and remove,
 * instructions for AI, examples, and "Evidence from the data" (the counts the
 * generation run stored, never a warehouse value beyond the sample data the
 * document already holds). YAML: the field's Ossie fragment in the YAML
 * document editor, checked against the Ossie schema as you type, problems
 * marked on their lines.
 *
 * "Suggest" next to Description and Synonyms (SMS.3) opens the suggestion
 * panel; what it keeps only fills the form, saved with the form.
 *
 * Buttons: "Save and accept", "Save", "Reject", and "Reopen" (SMS.7) for an
 * accepted or rejected field, which puts it back to "needs review". A save writes a copy of the
 * document with `PATCH /semantic-models/:id` and `If-Match`; a 409 asks to
 * reload, a 422 lists the problems. Without `semantic_models:write` both tabs
 * are read-only and the buttons are hidden.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import * as jsYaml from 'js-yaml';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Chip,
  CircularProgress,
  FormControlLabel,
  IconButton,
  Stack,
  Switch,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import { Close as CloseIcon, SwapHoriz as RemapIcon } from '@mui/icons-material';
import { ElementHistoryLink } from '../../history/ElementHistoryLink';
import { ApiError, getSemanticModel, updateSemanticModel, validateSemanticModel } from '../../../services/api';
import { STALE_VERSION_MESSAGE, isStaleVersion, reviewElement, writeErrorMessage, type ModelElement } from '../../../services/semanticModelElements';
import { YamlCodeEditor, useConfirm } from '../../../ui';
import { YamlDocumentEditor } from '../../ontologies/business/YamlDocumentEditor';
import { PanelField, ReopenButton, ReviewStatusChip, decisionMessage } from './ReviewParts';
import { WarehouseAction } from '../../access/WarehouseAccess';
import { reasonSentence } from './reasonSentences';
import { WhereFrom } from './WhereFrom';
import {
  applyFieldEdit,
  fieldEvidenceLines,
  fieldPointer,
  fieldSampleData,
  fieldValues,
  fieldValuesDiffer,
  findField,
  replaceField,
  type FieldValues,
} from './datasetDocument';
import { fragmentProblems, isOwnFragmentProblem, problemsOf } from './ossieProblems';
import { NumberFormatInput } from '../authoring/NumberFormatInput';
import { isNumberFormatProblem, mayBeNumber, numberFormatMissing } from '../authoring/numberFormatValue';
import { ProposalNotice } from '../regeneration/ProposalCompare';
import { SuggestButton } from '../suggestions/SuggestButton';
import { SuggestionPanel } from '../suggestions/SuggestionPanel';
import type { SuggestionTarget } from '../../../services/semanticModelSuggestions';

export interface FieldPanelProps {
  modelId: string;
  /** The stored Ossie document and the version it was loaded at. */
  document: Record<string, unknown> | null;
  modelVersion: number;
  field: ModelElement;
  canWrite: boolean;
  /** After a write: the message to show, and the field's key when a YAML edit renamed it. */
  onSaved: (message: string, newKey?: string) => void;
  /** Load the latest model (after a stale-version answer). */
  onReload: () => void;
  onClose: () => void;
  /** Unsaved changes in the form or the YAML. */
  onDirtyChange: (dirty: boolean) => void;
  /** OD.16: change the column the field reads; absent for a computed field and without write permission. */
  onRemap?: () => void;
  /** Only the texts can change: no access to the connection of the dataset. */
  textsOnly?: boolean;
  /** The heading's id, for the drawer's accessible name. */
  headingId?: string;
}

type PanelTab = 'form' | 'yaml';

const dump = (v: unknown) => jsYaml.dump(v, { indent: 2, lineWidth: 120, noRefs: true });

function EvidenceBox({ field, fragment }: { field: ModelElement; fragment: Record<string, unknown> | null }) {
  const lines = fieldEvidenceLines(field.evidence);
  const samples = fieldSampleData(fragment);
  const reason = reasonSentence(field.reasonCode);
  return (
    <Box
      component="section"
      aria-label="Evidence from the data"
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, px: 1.5, py: 1.25, bgcolor: 'action.hover' }}
    >
      <Typography variant="caption" component="h3" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
        Evidence from the data
      </Typography>
      {lines.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No profile counts were stored for this field. They are recorded when the model is generated.
        </Typography>
      ) : (
        <Box component="dl" sx={{ m: 0, display: 'flex', flexWrap: 'wrap', columnGap: 2.5, rowGap: 0.5 }}>
          {lines.map((l) => (
            <Box key={`${l.label}:${l.value}`} sx={{ display: 'flex', gap: 0.5, minWidth: 0, whiteSpace: 'nowrap' }}>
              <Typography component="dt" variant="body2" color="text.secondary">
                {l.label}:
              </Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: 'anywhere' }}>
                {l.value}
              </Typography>
            </Box>
          ))}
        </Box>
      )}
      {samples.length > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75, overflowWrap: 'anywhere' }}>
          Sample values in the model: {samples.join(', ')}
        </Typography>
      )}
      {reason && (
        <Typography variant="body2" sx={{ mt: 0.75 }} data-reason={field.reasonCode ?? undefined}>
          {reason}
        </Typography>
      )}
    </Box>
  );
}

export function FieldPanel({ modelId, document, modelVersion, field, canWrite, onSaved, onReload, onClose, onDirtyChange, onRemap, textsOnly = false, headingId }: FieldPanelProps) {
  const confirm = useConfirm();
  const fragment = useMemo(() => findField(document, field.key), [document, field.key]);
  const stored = useMemo(() => fieldValues(fragment), [fragment]);
  const [tab, setTab] = useState<PanelTab>('form');
  const [values, setValues] = useState<FieldValues>(stored);
  const [synonymDraft, setSynonymDraft] = useState('');
  const [yamlDirty, setYamlDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [suggest, setSuggest] = useState<SuggestionTarget | null>(null);

  // A new field, or the stored document changed (a save, a reload): start from what is stored
  useEffect(() => {
    setValues(stored);
    setSynonymDraft('');
  }, [stored]);
  useEffect(() => {
    setTab('form');
    setSuggest(null);
    setStale(false);
    setProblems([]);
    setError(null);
  }, [field.key]);

  const formDirty = fieldValuesDiffer(values, stored);
  const dirty = formDirty || yamlDirty;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const notInModel = !field.inModel || fragment === null;
  const readOnly = !canWrite || notInModel;
  const catalogType = stored.dataType !== '';
  const expressionMissing = values.expression.trim() === '';
  const dataset = field.dataset ?? field.key.split('.')[0];

  const formatMissing = numberFormatMissing(values.numberFormat);
  // A problem of this field's format is shown at its section; the others are listed above the form.
  // It shares its pointer with the display name: the message tells them apart
  const formatPrefix = `${fieldPointer(document, field.key) ?? ''}/custom_extensions: `;
  const formatProblems = problems.filter((p) => p.startsWith(formatPrefix) && isNumberFormatProblem(p.slice(formatPrefix.length)));
  const listedProblems = problems.filter((p) => !formatProblems.includes(p));
  const set = <K extends keyof FieldValues>(k: K, v: FieldValues[K]) => setValues((cur) => ({ ...cur, [k]: v }));
  const addSynonyms = (list: string[]) =>
    setValues((cur) => {
      const next = [...cur.synonyms];
      for (const s of list) if (!next.some((x) => x.toLowerCase() === s.toLowerCase())) next.push(s);
      return { ...cur, synonyms: next };
    });
  const suggestPanel = (target: SuggestionTarget) =>
    suggest === target && !readOnly ? (
      <SuggestionPanel
        modelId={modelId}
        elementId={field.id}
        elementKey={field.key}
        target={target}
        formSynonyms={values.synonyms}
        currentDescription={values.description}
        onAddSynonyms={addSynonyms}
        onUseDescription={(text) => set('description', text)}
        onClose={() => setSuggest(null)}
      />
    ) : null;
  const toggleSuggest = (target: SuggestionTarget) => setSuggest((cur) => (cur === target ? null : target));
  const addSynonym = () => {
    const s = synonymDraft.trim();
    if (!s) return;
    if (!values.synonyms.some((x) => x.toLowerCase() === s.toLowerCase())) set('synonyms', [...values.synonyms, s]);
    setSynonymDraft('');
  };

  const fail = (err: unknown) => {
    if (isStaleVersion(err)) setStale(true);
    else if (err instanceof ApiError && err.status === 422) setProblems(problemsOf(err));
    else setError(writeErrorMessage(err));
  };

  const save = async (accept: boolean) => {
    if (!document || readOnly || expressionMissing || formatMissing) return;
    setBusy(true);
    setStale(false);
    setProblems([]);
    setError(null);
    let version = modelVersion;
    try {
      if (formDirty) {
        const updated = await updateSemanticModel(modelId, { model: applyFieldEdit(document, field.key, values) }, modelVersion);
        version = updated.modelVersion;
      }
    } catch (err) {
      fail(err);
      setBusy(false);
      return;
    }
    if (accept && field.reviewStatus !== 'accepted') {
      try {
        await reviewElement(modelId, field.id, 'accepted', version);
      } catch (err) {
        setBusy(false);
        if (formDirty) {
          // The edit is stored; only the decision failed
          setError(`Saved, but the field could not be accepted: ${writeErrorMessage(err)}`);
          onSaved(`${field.key} saved`);
        } else fail(err);
        return;
      }
    }
    setBusy(false);
    onSaved(accept ? `${field.key} ${formDirty ? 'saved and accepted' : 'accepted'}` : `${field.key} saved`);
  };

  const decide = async (status: 'accepted' | 'rejected' | 'needs_review') => {
    if (dirty) {
      const ok = await confirm({
        title: 'Discard your changes?',
        body: `Your unsaved changes to ${field.key} are lost when you ${status === 'rejected' ? 'reject' : status === 'accepted' ? 'accept' : 'reopen'} it.`,
        confirmLabel: 'Discard and continue',
        destructive: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    setStale(false);
    setProblems([]);
    setError(null);
    try {
      await reviewElement(modelId, field.id, status, modelVersion);
      setValues(stored);
      onSaved(decisionMessage(field.key, status));
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const switchTab = async (next: PanelTab) => {
    if (next === tab) return;
    const leaving = tab === 'form' ? formDirty : yamlDirty;
    if (leaving) {
      const ok = await confirm({
        title: 'Discard your changes?',
        body: tab === 'form' ? 'The YAML shows the stored field. Your unsaved form changes are lost.' : 'The form shows the stored field. Your unsaved YAML changes are lost.',
        confirmLabel: 'Discard',
        destructive: true,
      });
      if (!ok) return;
      if (tab === 'form') setValues(stored);
    }
    setTab(next);
  };

  // YAML tab: the fragment checked inside the whole document
  const pointer = useMemo(() => fieldPointer(document, field.key), [document, field.key]);
  const validateYaml = useCallback(
    async (fragmentDoc: Record<string, unknown>) => {
      const result = await validateSemanticModel(replaceField(document, field.key, fragmentDoc));
      return { valid: result.isValid, problems: fragmentProblems(result, pointer ?? '', field.key) };
    },
    [document, field.key, pointer],
  );
  const saveYaml = useCallback(
    async (fragmentDoc: Record<string, unknown>) => {
      try {
        await updateSemanticModel(modelId, { model: replaceField(document, field.key, fragmentDoc) }, modelVersion);
      } catch (err) {
        if (err instanceof ApiError && err.status === 422) {
          throw new ApiError(err.message, 422, err.code, { problems: fragmentProblems(err.details as never, pointer ?? '', field.key) });
        }
        throw err;
      }
      const name = typeof fragmentDoc.name === 'string' ? fragmentDoc.name : field.name;
      return name !== field.name ? `${dataset}.${name}` : field.key;
    },
    [modelId, document, field.key, field.name, modelVersion, pointer, dataset],
  );
  const reloadYaml = useCallback(async () => {
    onReload();
    const fresh = await getSemanticModel(modelId);
    return dump(findField(fresh.model, field.key) ?? {});
  }, [modelId, field.key, onReload]);

  const yamlText = useMemo(() => (fragment ? dump(fragment) : ''), [fragment]);

  const inputProps = { readOnly };

  return (
    <Stack spacing={2} sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0 }}>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography id={headingId} variant="subtitle1" component="h2" sx={{ fontFamily: 'monospace', fontWeight: 600, overflowWrap: 'anywhere' }}>
            {field.key}
          </Typography>
          {field.editedByUser && (
            <Typography variant="caption" color="text.secondary">
              Edited by a person
            </Typography>
          )}
        </Box>
        <ReviewStatusChip reviewStatus={field.reviewStatus} checkStatus={field.checkStatus} />
        <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44, mt: -1, mr: -1 }}>
          <CloseIcon />
        </IconButton>
      </Box>

      <ProposalNotice
        modelId={modelId}
        element={field}
        modelVersion={modelVersion}
        canWrite={canWrite}
        onResolved={(message) => onSaved(message)}
        onReload={onReload}
      />

      {notInModel && (
        <Alert severity="info">
          This field was rejected, so it is not in the model. {canWrite ? 'Accept or reopen it to put it back and edit it.' : ''}
        </Alert>
      )}

      {!notInModel && (
        <Tabs
          value={tab}
          onChange={(_e, v: PanelTab) => void switchTab(v)}
          aria-label="Field editor"
          sx={{ borderBottom: 1, borderColor: 'divider', '& .MuiTab-root': { minHeight: 44, textTransform: 'none' } }}
        >
          <Tab value="form" label="Form" />
          <Tab value="yaml" label="YAML" />
        </Tabs>
      )}

      {stale && (
        <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => { setStale(false); onReload(); }}>Reload</Button>}>
          {STALE_VERSION_MESSAGE}
        </Alert>
      )}
      {listedProblems.length > 0 && (
        <Alert severity="error">
          <AlertTitle>The model would not be valid with this change</AlertTitle>
          <Box component="ul" sx={{ m: 0, pl: 2 }}>
            {listedProblems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </Box>
        </Alert>
      )}
      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {!notInModel && tab === 'form' && (
        <Box
          component="form"
          aria-label={`Edit ${field.key}`}
          onSubmit={(e) => {
            e.preventDefault();
            void save(false);
          }}
          sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}
        >
          <TextField label="Display name" value={values.label} onChange={(e) => set('label', e.target.value)} InputProps={inputProps} />
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {!readOnly && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
                  Description
                </Typography>
                <SuggestButton target="description" active={suggest === 'description'} onClick={() => toggleSuggest('description')} />
              </Box>
            )}
            <TextField label="Description" value={values.description} onChange={(e) => set('description', e.target.value)} multiline minRows={2} InputProps={inputProps} />
            {suggestPanel('description')}
          </Box>
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2, alignItems: 'start' }}>
            {catalogType || readOnly || textsOnly ? (
              <PanelField label="Datatype">
                <Typography variant="body2">{values.dataType || 'Not recorded'}</Typography>
                {catalogType && (
                  <Typography variant="caption" color="text.secondary">
                    From the database catalog
                  </Typography>
                )}
              </PanelField>
            ) : (
              <TextField label="Datatype" value={values.dataType} onChange={(e) => set('dataType', e.target.value)} helperText="Not in the catalog" />
            )}
            <PanelField label="Time dimension">
              <FormControlLabel
                sx={{ ml: 0, minHeight: 44 }}
                control={<Switch checked={values.isTime} onChange={(e) => set('isTime', e.target.checked)} disabled={readOnly || textsOnly} />}
                label={values.isTime ? 'Yes' : 'No'}
              />
            </PanelField>
          </Box>
          <TextField
            label="Expression"
            value={values.expression}
            onChange={(e) => set('expression', e.target.value)}
            required
            error={!readOnly && expressionMissing}
            helperText={!readOnly && expressionMissing ? 'A field needs an expression' : 'SQL over the columns of the dataset'}
            InputProps={{ ...inputProps, ...(textsOnly ? { readOnly: true } : {}), sx: { fontFamily: 'monospace' } }}
          />
          {onRemap && (
            <Box sx={{ alignSelf: 'flex-start', mt: -1 }}>
              <WarehouseAction blocked={textsOnly}>
                <Button startIcon={<RemapIcon aria-hidden />} onClick={onRemap} sx={{ minHeight: 44 }}>
                  Change source column
                </Button>
              </WarehouseAction>
            </Box>
          )}
          {(values.numberFormat !== null || stored.numberFormat !== null || mayBeNumber(values.dataType)) && (
            <NumberFormatInput
              value={values.numberFormat}
              onChange={(v) => set('numberFormat', v)}
              readOnly={readOnly}
              error={formatProblems.map((p) => p.slice(formatPrefix.length)).join(' ') || undefined}
            />
          )}
          <PanelField
            label={
              <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box component="span" sx={{ flexGrow: 1 }}>
                  Synonyms (Ossie <code>ai_context.synonyms</code>)
                </Box>
                {!readOnly && <SuggestButton target="synonyms" active={suggest === 'synonyms'} onClick={() => toggleSuggest('synonyms')} />}
              </Box>
            }
          >
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center' }}>
              {values.synonyms.length === 0 && readOnly && (
                <Typography variant="body2" color="text.secondary">
                  None
                </Typography>
              )}
              {values.synonyms.map((s) => (
                <Chip
                  key={s}
                  label={s}
                  variant="outlined"
                  onDelete={readOnly ? undefined : () => set('synonyms', values.synonyms.filter((x) => x !== s))}
                  deleteIcon={readOnly ? undefined : <CloseIcon aria-label={`Remove ${s}`} />}
                  sx={readOnly ? undefined : { height: { xs: 44, sm: 32 }, borderRadius: { xs: '22px', sm: '16px' }, '& .MuiChip-deleteIcon': { width: { xs: 44, sm: 22 }, height: { xs: 44, sm: 22 }, p: { xs: '11px', sm: 0 }, mr: { xs: 0, sm: '4px' }, ml: { xs: '-8px', sm: '-6px' } } }}
                />
              ))}
            </Box>
            {!readOnly && (
              <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
                <TextField
                  size="small"
                  value={synonymDraft}
                  onChange={(e) => setSynonymDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addSynonym();
                    }
                  }}
                  placeholder="New synonym"
                  inputProps={{ 'aria-label': 'New synonym' }}
                  sx={{ flex: 1, '& .MuiInputBase-root': { minHeight: 44 } }}
                />
                <Button variant="outlined" onClick={addSynonym} disabled={synonymDraft.trim() === ''} sx={{ minHeight: 44 }}>
                  Add
                </Button>
              </Box>
            )}
            {suggestPanel('synonyms') && <Box sx={{ mt: 1.5 }}>{suggestPanel('synonyms')}</Box>}
          </PanelField>
          <TextField
            label="Instructions for AI"
            value={values.instructions}
            onChange={(e) => set('instructions', e.target.value)}
            multiline
            minRows={2}
            InputProps={inputProps}
          />
          <TextField
            label="Examples"
            value={values.examples.join('\n')}
            onChange={(e) => set('examples', e.target.value.split('\n'))}
            multiline
            minRows={2}
            helperText={readOnly ? undefined : 'One per line'}
            InputProps={inputProps}
          />
          <EvidenceBox field={field} fragment={fragment} />
        </Box>
      )}

      {!notInModel && tab === 'yaml' &&
        (canWrite && !textsOnly ? (
          <YamlDocumentEditor
            key={field.key}
            initialText={yamlText}
            title={`Editing ${field.key}`}
            checkNote="checked against the Ossie schema as you type"
            staleTitle="Someone else changed this model"
            footnote="Saving changes this field of the model only."
            validate={validateYaml}
            // Resolves with the field's key (new when the YAML renamed it); onSaved gets it back
            save={saveYaml}
            isOwnProblem={isOwnFragmentProblem}
            reload={reloadYaml}
            onCancel={() => void switchTab('form')}
            onSaved={(key) => onSaved(`${key} saved`, key !== field.key ? key : undefined)}
            onDirtyChange={setYamlDirty}
            aria-label={`YAML of ${field.key}`}
          />
        ) : (
          <YamlCodeEditor value={yamlText} readOnly minHeight="240px" maxHeight="56vh" aria-label={`YAML of ${field.key}`} />
        ))}

      {(notInModel || tab === 'form') && <WhereFrom modelId={modelId} element={field} />}

      {canWrite && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
          {notInModel ? (
            <>
              <Button variant="contained" onClick={() => void decide('accepted')} disabled={busy}>
                Accept
              </Button>
              <ReopenButton reviewStatus={field.reviewStatus} onClick={() => void decide('needs_review')} disabled={busy} />
            </>
          ) : (
            tab === 'form' && (
              <>
                {formatMissing && (
                  <Typography variant="body2" color="error" sx={{ flexBasis: '100%' }}>
                    {formatMissing}
                  </Typography>
                )}
                <Button
                  variant="contained"
                  onClick={() => void save(true)}
                  disabled={busy || expressionMissing || formatMissing !== null || (!formDirty && field.reviewStatus === 'accepted')}
                  startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
                >
                  Save and accept
                </Button>
                <Button variant="outlined" onClick={() => void save(false)} disabled={busy || !formDirty || expressionMissing || formatMissing !== null}>
                  Save
                </Button>
                {field.reviewStatus !== 'rejected' && (
                  <Button variant="outlined" color="error" onClick={() => void decide('rejected')} disabled={busy}>
                    Reject
                  </Button>
                )}
                <ReopenButton reviewStatus={field.reviewStatus} onClick={() => void decide('needs_review')} disabled={busy} />
              </>
            )
          )}
        </Box>
      )}
      {/* It leaves the page: not over unsaved changes */}
      <ElementHistoryLink modelId={modelId} element={field} disabled={formDirty || yamlDirty} />
    </Stack>
  );
}
