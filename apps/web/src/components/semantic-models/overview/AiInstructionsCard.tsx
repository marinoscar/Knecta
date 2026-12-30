/**
 * "Instructions for AI" on the Overview tab (#1223): the instructions and
 * examples of the model's own Ossie `ai_context`, which the Data Agent reads
 * with every question, and a form for them. Not the generation context.
 *
 * A save writes a copy of the document with `PATCH /semantic-models/:id` and
 * `If-Match`, changing only what the person changed. Text being typed is never
 * lost: a 409 or a 422 keeps it, and when the stored model changes meanwhile
 * the form takes over the parts the person left alone and says what changed
 * under the others.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { Alert, AlertTitle, Box, Button, Card, CardContent, CircularProgress, TextField, Typography } from '@mui/material';
import { Check as SaveIcon, EditOutlined as EditIcon } from '@mui/icons-material';

import { ApiError, updateSemanticModel, type SemanticModelUpdate } from '../../../services/api';
import { STALE_VERSION_MESSAGE, isStaleVersion, writeErrorMessage } from '../../../services/semanticModelElements';
import type { OntologyOutOfDate } from '../../../types';
import { useConfirm } from '../../../ui';
import { HiddenOutOfDate, OutOfDateOntologyNotice } from '../../ontologies/build/OutOfDateOntologyNotice';
import { applyModelContextEdit, modelContextValues, type ModelContextValues } from '../review/datasetDocument';
import { problemsOf } from '../review/ossieProblems';

type Part = keyof ModelContextValues;
/** What is in the two text areas; examples one per line. */
type Draft = Record<Part, string>;

const PARTS: readonly Part[] = ['instructions', 'examples'];
const LABEL: Record<Part, string> = { instructions: 'Instructions', examples: 'Examples' };

const draftOf = (v: ModelContextValues): Draft => ({ instructions: v.instructions, examples: v.examples.join('\n') });
const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
/** Two texts that would be stored the same are the same. */
const same = (part: Part, a: string, b: string) => (part === 'examples' ? lines(a).join('\n') === lines(b).join('\n') : a.trim() === b.trim());

function sizeText(s: string): string {
  const characters = s.length;
  const tokens = Math.ceil(characters / 4);
  const n = (v: number, noun: string) => `${v.toLocaleString('en-US')} ${noun}${v === 1 ? '' : 's'}`;
  return `${n(characters, 'character')}, about ${n(tokens, 'token')}`;
}

const TEXT = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxWidth: '80ch' } as const;

function ReadPart({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box>
      <Typography variant="subtitle2" component="h3" color="text.secondary" gutterBottom>
        {label}
      </Typography>
      {children}
    </Box>
  );
}

function PartField({ id, part, value, onChange, minRows, helper, readOnly, inputRef }: {
  id: string;
  part: Part;
  value: string;
  onChange: (value: string) => void;
  minRows: number;
  helper: ReactNode;
  readOnly: boolean;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  return (
    <Box>
      <Typography component="label" htmlFor={id} variant="subtitle2" sx={{ display: 'block', mb: 0.75 }}>
        {LABEL[part]}
      </Typography>
      <TextField
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        multiline
        minRows={minRows}
        fullWidth
        helperText={helper}
        inputRef={inputRef}
        InputProps={{ readOnly }}
        FormHelperTextProps={{ sx: { mx: 0 } }}
      />
    </Box>
  );
}

export interface AiInstructionsCardProps {
  modelId: string;
  /** The stored Ossie document and the version it was loaded at. */
  document: Record<string, unknown>;
  modelVersion: number;
  /** `semantic_models:write`. */
  canWrite: boolean;
  /** `ontologies:write`: rebuild an ontology after a save. */
  canWriteOntologies: boolean;
  /** What the API stored. */
  onSaved: (updated: SemanticModelUpdate) => void;
  /** Loads the latest model, after a stale-version answer. */
  onReload: () => Promise<void> | void;
}

export function AiInstructionsCard({ modelId, document, modelVersion, canWrite, canWriteOntologies, onSaved, onReload }: AiInstructionsCardProps) {
  const confirm = useConfirm();
  const ids = useId();
  const stored = useMemo(() => modelContextValues(document), [document]);
  /** Null while reading. `base` is the stored text the draft is compared with. */
  const [form, setForm] = useState<{ draft: Draft; base: Draft; changedMeanwhile: Part[] } | null>(null);
  const [busy, setBusy] = useState<'saving' | 'reloading' | null>(null);
  const [stale, setStale] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** The last save here; `outOfDate` is null when the API could not tell. */
  const [saved, setSaved] = useState<{ version: number; outOfDate: OntologyOutOfDate[] | null; hidden?: number } | null>(null);
  /** "Saved as version 8", until the next edit: Cancel must not announce it again. */
  const [justSaved, setJustSaved] = useState(false);

  const editing = form !== null;
  const changed = form ? PARTS.filter((p) => !same(p, form.draft[p], form.base[p])) : [];
  const dirty = changed.length > 0;

  // The stored text changed under the form (a reload, another write): keep what was typed, take over the rest
  useEffect(() => {
    const now = draftOf(stored);
    setForm((cur) => {
      if (!cur || PARTS.every((p) => cur.base[p] === now[p])) return cur;
      const draft = { ...cur.draft };
      const changedMeanwhile: Part[] = [];
      for (const p of PARTS) {
        if (same(p, cur.draft[p], cur.base[p])) draft[p] = now[p];
        else if ((!same(p, now[p], cur.base[p]) || cur.changedMeanwhile.includes(p)) && !same(p, cur.draft[p], now[p])) changedMeanwhile.push(p);
      }
      return { draft, base: now, changedMeanwhile };
    });
  }, [stored]);

  // Closing or reloading the browser page with unsaved changes asks
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  // The button that was used is gone after each switch: the focus goes to the text, or back to Edit
  const instructionsRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current === editing) return;
    wasEditing.current = editing;
    (editing ? instructionsRef : editRef).current?.focus();
  }, [editing]);

  const clearRefusal = () => {
    setStale(false);
    setProblems([]);
    setError(null);
  };
  const close = () => {
    clearRefusal();
    setForm(null);
  };
  const edit = () => {
    const now = draftOf(stored);
    setJustSaved(false);
    setForm({ draft: now, base: now, changedMeanwhile: [] });
  };
  const type = (part: Part) => (value: string) => setForm((cur) => cur && { ...cur, draft: { ...cur.draft, [part]: value } });

  const cancel = async () => {
    if (dirty) {
      const ok = await confirm({
        title: 'Discard your changes?',
        body: 'Your unsaved changes to the instructions for AI are lost.',
        confirmLabel: 'Discard',
        destructive: true,
      });
      if (!ok) return;
    }
    close();
  };

  const save = async () => {
    if (!form || !dirty || busy) return;
    clearRefusal();
    setBusy('saving');
    try {
      const model = applyModelContextEdit(document, {
        ...(changed.includes('instructions') && { instructions: form.draft.instructions }),
        ...(changed.includes('examples') && { examples: lines(form.draft.examples) }),
      });
      const updated = await updateSemanticModel(modelId, { model }, modelVersion);
      setSaved({ version: updated.modelVersion, outOfDate: updated.ontologiesOutOfDate ?? null, hidden: updated.ontologiesOutOfDateHidden });
      setJustSaved(true);
      close();
      onSaved(updated);
    } catch (err) {
      if (isStaleVersion(err)) setStale(true);
      else if (err instanceof ApiError && err.status === 422) setProblems(problemsOf(err));
      else setError(writeErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const reload = async () => {
    setBusy('reloading');
    try {
      await onReload();
      setStale(false);
    } finally {
      setBusy(null);
      instructionsRef.current?.focus();
    }
  };

  const titleId = `${ids}-title`;
  const empty = stored.instructions.trim() === '' && stored.examples.length === 0;

  return (
    <Card variant="outlined" component="section" aria-labelledby={titleId}>
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: 'flex-start', gap: 1.5 }}>
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography id={titleId} variant="subtitle1" component="h2">
              Instructions for AI
            </Typography>
            <Typography variant="body2" color="text.secondary">
              The Data Agent reads these with every question on this model.
            </Typography>
          </Box>
          {canWrite && !editing && (
            <Button ref={editRef} variant="outlined" startIcon={<EditIcon aria-hidden />} onClick={edit} aria-label="Edit instructions for AI" sx={{ minHeight: 44, flexShrink: 0 }}>
              Edit
            </Button>
          )}
        </Box>

        {/* Always there, so that a screen reader hears the text that comes into it */}
        <Box role="status" sx={{ '&:empty': { display: 'none' } }}>
          {saved && justSaved && <Typography variant="body2">Saved as version {saved.version}.</Typography>}
        </Box>
        {/* Stay while editing, so a rebuild that was started is not offered again after Cancel */}
        {saved?.outOfDate?.map((o) => (
          <OutOfDateOntologyNotice key={`${saved.version}:${o.id}`} ontology={o} waitingFor="the new instructions" canWrite={canWriteOntologies} />
        ))}
        <HiddenOutOfDate count={saved?.hidden} waitingFor="the new instructions" />
        {saved && saved.outOfDate === null && (
          <Alert severity="warning" variant="outlined">
            Knecta could not check which ontologies are out of date. An ontology built from this model needs a rebuild before the Data Agent uses the new instructions.
          </Alert>
        )}

        {!form && empty && (
          <Typography variant="body2" color="text.secondary" sx={TEXT}>
            {canWrite
              ? 'Nothing written yet. Write what holds for the whole model: what it covers, units, the fiscal calendar, what to leave out.'
              : 'Nothing is written for this model yet.'}
          </Typography>
        )}
        {!form && stored.instructions.trim() !== '' && (
          <ReadPart label={LABEL.instructions}>
            <Typography variant="body1" sx={TEXT}>
              {stored.instructions.trim()}
            </Typography>
          </ReadPart>
        )}
        {!form && stored.examples.length > 0 && (
          <ReadPart label={LABEL.examples}>
            <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
              {stored.examples.map((example, i) => (
                <Typography key={i} component="li" variant="body1" sx={TEXT}>
                  {example.trim()}
                </Typography>
              ))}
            </Box>
          </ReadPart>
        )}

        {form && (
          <Box
            component="form"
            aria-labelledby={titleId}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
            sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}
          >
            <PartField
              id={`${ids}-instructions`}
              part="instructions"
              value={form.draft.instructions}
              onChange={type('instructions')}
              minRows={5}
              readOnly={busy === 'saving'}
              inputRef={instructionsRef}
              helper={
                <Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 2 }}>
                  <span>Rules for the whole model: what it covers, units, fiscal calendar, what to leave out.</span>
                  <span>{sizeText(form.draft.instructions)}</span>
                </Box>
              }
            />
            <PartField
              id={`${ids}-examples`}
              part="examples"
              value={form.draft.examples}
              onChange={type('examples')}
              minRows={3}
              readOnly={busy === 'saving'}
              helper="One per line"
            />
            <Typography variant="body2" color="text.secondary">
              Not the same as{' '}
              <Box component="strong" sx={{ color: 'text.primary' }}>
                Context
              </Box>{' '}
              at the top of the page. Context guides how the model is generated; the Data Agent never reads it.
            </Typography>

            {form.changedMeanwhile
              .filter((p) => changed.includes(p))
              .map((p) => (
                <Alert key={p} severity="warning" sx={{ '& .MuiAlert-message': { minWidth: 0 } }}>
                  <AlertTitle>The stored {p} changed while you were editing</AlertTitle>
                  {form.base[p].trim() === '' ? (
                    'They are empty now. Saving stores your text.'
                  ) : (
                    <>
                      Your text is still here. Saving replaces what is stored now:
                      <Typography variant="body2" sx={{ ...TEXT, mt: 1 }}>
                        {form.base[p]}
                      </Typography>
                    </>
                  )}
                </Alert>
              ))}
            {stale && (
              <Alert
                severity="warning"
                action={
                  <Button color="inherit" size="small" onClick={() => void reload()} disabled={busy !== null} sx={{ minHeight: 44 }}>
                    {busy === 'reloading' ? 'Reloading…' : 'Reload'}
                  </Button>
                }
              >
                {STALE_VERSION_MESSAGE} Your text stays here.
              </Alert>
            )}
            {problems.length > 0 && (
              <Alert severity="error" sx={{ overflowWrap: 'anywhere', '& .MuiAlert-message': { minWidth: 0 } }}>
                <AlertTitle>The model would not be valid with this change</AlertTitle>
                <Box component="ul" sx={{ m: 0, pl: 2 }}>
                  {problems.map((p) => (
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

            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
              <Button
                type="submit"
                variant="contained"
                disabled={!dirty || busy !== null}
                startIcon={busy === 'saving' ? <CircularProgress size={16} color="inherit" /> : <SaveIcon aria-hidden />}
              >
                {busy === 'saving' ? 'Saving…' : 'Save'}
              </Button>
              <Button onClick={() => void cancel()} disabled={busy !== null}>
                Cancel
              </Button>
            </Box>
          </Box>
        )}
      </CardContent>
    </Card>
  );
}
