/**
 * The concept form (BF.4, #1231): one concept with its attributes and its
 * relationships, in the words of the business, for a person who knows neither
 * tables nor YAML. A modal panel at the right edge, the whole screen on a phone.
 *
 * It reads and writes through the compose routes (BF.3): one write, one
 * version of change history. The data mapping stays, but an attribute or a
 * relationship that is removed takes its link to data with it: the form says
 * so and can put it back. What the form does not show (`notShown`) is said,
 * with a way to the YAML tab.
 *
 * Nothing typed is lost. A refused or unanswered save leaves the form as it
 * is, with each problem at its field. When someone else changed the model
 * (409) the person chooses between their text and the new state; a change
 * that did not touch this concept only asks for another save.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Checkbox, CircularProgress, Drawer, FormControlLabel, IconButton, Link, MenuItem, TextField, Tooltip, Typography } from '@mui/material';
import { Add as AddIcon, Close as CloseIcon, DeleteOutlined as DeleteIcon } from '@mui/icons-material';
import { composeConcept, getBusinessDomains, getConceptForm, isStaleLayer, recomposeConcept } from '../../../../services/businessOntology';
import type { BusinessDomain } from '../../../../services/businessOntology';
import type { ConceptFormView, MappingStatus } from '../../../../services/businessOntology';
import { ApiError } from '../../../../services/api';
import { gotNoAnswer } from '../../../../services/http';
import { CardSkeleton, ErrorBanner, SAFE_AREA_BOTTOM, useConfirm } from '../../../../ui';
import { MappingStatusLabel } from '../ConceptDrawerParts';
import { ConceptDomainPicker } from '../domains/ConceptDomainPicker';
import { ConceptTargetPicker } from './ConceptTargetPicker';
import {
  VALUE_KINDS,
  draftOf,
  emptyDraft,
  fingerprint,
  hiddenSentence,
  inSentence,
  missingFields,
  newAttribute,
  newRelationship,
  placeProblems,
  problemsOf,
  removedRows,
  savedText,
  toRequest,
  type AttributeRow,
  type ConceptDraft,
  type FieldProblems,
  type RelationshipRow,
} from './conceptFormModel';

const TOUCH = { '& .MuiInputBase-root': { minHeight: 44 } };
const TARGET = { minWidth: 44, minHeight: 44 };

/** What the form is open for. */
export type ConceptFormRequest = { mode: 'new'; /** The domain chosen when the form opens. */ domain?: string | null } | { mode: 'edit'; name: string; status?: MappingStatus | null };

export interface ConceptFormSaved {
  concept: ConceptFormView;
  created: boolean;
  /** The old name, when the write renamed the concept. */
  renamedFrom?: string;
  /** "Save and add another": the form stays open for the next one. */
  another: boolean;
  /** The save changed nothing: there is no new version. */
  unchanged: boolean;
}

export interface ConceptFormDrawerProps {
  ontologyId: string;
  open: boolean;
  request: ConceptFormRequest;
  onClose: () => void;
  onSaved: (saved: ConceptFormSaved) => void;
  /** The YAML tab of the concept, for what the form does not show. */
  onOpenYaml: (name: string) => void;
  /** The version a save stored, in the history. */
  onOpenVersion: (version: number) => void;
}

/** A notice above the fields. `choose`: the concept changed under the person. */
type Notice = { kind: 'error' | 'info'; text: string[] } | { kind: 'choose'; latest: ConceptFormView } | { kind: 'reread'; text: string };

export function ConceptFormDrawer(props: ConceptFormDrawerProps) {
  const titleId = useId();
  // The form tells the drawer how to leave: Escape and a click beside it ask first, as its own buttons do.
  const leave = useRef<() => void>(props.onClose);
  return (
    <Drawer
      anchor="right"
      open={props.open}
      onClose={() => leave.current()}
      PaperProps={{
        elevation: 0,
        role: 'dialog',
        'aria-modal': true,
        'aria-labelledby': titleId,
        'data-testid': 'concept-form',
        sx: { width: { xs: '100%', sm: 680 }, maxWidth: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
      } as object}
    >
      <ConceptForm {...props} titleId={titleId} leaveRef={leave} />
    </Drawer>
  );
}

function ConceptForm({
  ontologyId,
  request,
  onClose,
  onSaved,
  onOpenYaml,
  onOpenVersion,
  titleId,
  leaveRef,
}: ConceptFormDrawerProps & { titleId: string; leaveRef: React.MutableRefObject<() => void> }) {
  const confirm = useConfirm();
  const editing = request.mode === 'edit' ? request.name : null;
  const startDomain = request.mode === 'new' ? (request.domain ?? null) : null;
  const [draft, setDraft] = useState<ConceptDraft | null>(() => (editing === null ? emptyDraft(startDomain) : null));
  const [baseline, setBaseline] = useState(() => (editing === null ? fingerprint(emptyDraft(startDomain)) : ''));
  const [view, setView] = useState<ConceptFormView | null>(null);
  const [domains, setDomains] = useState<BusinessDomain[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [problems, setProblems] = useState<FieldProblems>({});
  const [saving, setSaving] = useState(false);
  const [added, setAdded] = useState<ConceptFormView | null>(null);
  /** The layer version the next write sends; null until read. */
  const version = useRef<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  /** The field to focus after the next render; empty for the notice. */
  const [focus, setFocus] = useState<{ field: string } | null>(null);

  const dirty = draft !== null && fingerprint(draft) !== baseline;

  const accept = useCallback((read: ConceptFormView) => {
    const next = draftOf(read);
    setView(read);
    setDraft(next);
    setBaseline(fingerprint(next));
    version.current = read.layerVersion;
  }, []);

  /** The domains to offer and, for a new concept, the version its write sends. */
  const readLayer = useCallback(async (): Promise<number | null> => {
    try {
      const read = await getBusinessDomains(ontologyId);
      setDomains(read.domains);
      return read.layerVersion;
    } catch {
      return null; // The form works without the list; a save that needs the version says so.
    }
  }, [ontologyId]);

  const load = useCallback(async () => {
    setLoadError(null);
    const layer = readLayer().then((v) => {
      if (editing === null) version.current = v;
    });
    if (editing !== null) {
      try {
        accept(await getConceptForm(ontologyId, editing));
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'The concept could not be loaded.');
      }
    }
    await layer;
  }, [accept, editing, ontologyId, readLayer]);

  useEffect(() => {
    void load();
  }, [load]);

  // --- Leaving -----------------------------------------------------------------

  const mayLeave = async () =>
    !dirty ||
    confirm({
      title: 'Discard your changes?',
      body: editing === null ? 'This concept is not saved. Closing the form throws away what you typed.' : 'Your changes to this concept are not saved. Closing the form throws them away.',
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      destructive: true,
    });
  const leaveTo = async (then: () => void) => {
    if (!saving && (await mayLeave())) then();
  };
  leaveRef.current = () => void leaveTo(onClose);

  useEffect(() => {
    if (!dirty) return undefined;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);

  useEffect(() => {
    if (!focus) return;
    const place = body.current?.querySelector(focus.field ? `[data-field="${focus.field}"]` : '[data-field="notice"]');
    const target = focus.field ? place?.querySelector<HTMLElement>('input:not([aria-hidden]), textarea:not([aria-hidden]), [role="combobox"], button') : (place as HTMLElement | null);
    target?.focus();
    setFocus(null);
  }, [focus]);

  // --- Typing ------------------------------------------------------------------

  /** Changes the draft; a problem goes away when its field is changed. */
  const change = (patch: (d: ConceptDraft) => Partial<ConceptDraft>, field?: string) => {
    setDraft((d) => d && { ...d, ...patch(d) });
    if (field && problems[field]) setProblems(({ [field]: _gone, ...rest }) => rest);
    if (added) setAdded(null);
  };
  const changeAttribute = (id: string, patch: Partial<AttributeRow>, field: string) =>
    change((d) => ({ attributes: d.attributes.map((a) => (a.id === id ? { ...a, ...patch } : a)) }), `${id}.${field}`);
  const changeRelationship = (id: string, patch: Partial<RelationshipRow>, field: string) =>
    change((d) => ({ relationships: d.relationships.map((r) => (r.id === id ? { ...r, ...patch } : r)) }), `${id}.${field}`);
  const add = (list: 'attributes' | 'relationships') => {
    const row = list === 'attributes' ? newAttribute() : newRelationship();
    change((d) => ({ [list]: [...d[list], row] }), `add-${list}`);
    setFocus({ field: list === 'attributes' ? `${row.id}.displayName` : `${row.id}.verb` });
  };
  const remove = (list: 'attributes' | 'relationships', id: string) => {
    change((d) => ({ [list]: (d[list] as { id: string }[]).filter((r) => r.id !== id) }));
    setFocus({ field: `add-${list}` });
  };

  const removed = useMemo(() => (draft ? removedRows(draft, view) : { attributes: [], relationships: [] }), [draft, view]);
  const putBack = (list: 'attributes' | 'relationships') => {
    change((d) => ({ [list]: [...d[list], ...removed[list]] }), `add-${list}`);
    setFocus({ field: `add-${list}` });
  };
  const hasData = request.mode === 'edit' && request.status !== 'none';

  // --- Saving ------------------------------------------------------------------

  const say = (next: Notice) => {
    setNotice(next);
    setFocus({ field: '' });
  };

  /** After a 409: read what is there now. Nothing typed is touched. */
  const readAgain = async () => {
    if (editing === null) {
      const v = await readLayer();
      if (v === null) return say({ kind: 'reread', text: 'Someone else changed this business model, and its new state could not be loaded.' });
      version.current = v;
      return say({ kind: 'info', text: ['Someone else changed this business model while you were typing. The new state is loaded and what you typed is still here. Check it, then save again.'] });
    }
    try {
      const latest = await getConceptForm(ontologyId, editing);
      void readLayer();
      if (fingerprint(draftOf(latest)) !== baseline) return say({ kind: 'choose', latest });
      version.current = latest.layerVersion;
      say({ kind: 'info', text: ['Someone else changed the business model, but not this concept. What you typed is still here. Save again.'] });
    } catch (err) {
      say(
        err instanceof ApiError && err.status === 404
          ? { kind: 'error', text: ['Someone else renamed or deleted this concept, so it cannot be saved here. What you typed is still here to copy.'] }
          : { kind: 'reread', text: 'Someone else changed this business model, and its new state could not be loaded.' },
      );
    }
  };

  const loadLatest = async (latest: ConceptFormView) => {
    accept(latest);
    setProblems({});
    say({ kind: 'info', text: ['This is the concept as it is now.'] });
  };
  const keepMine = (latest: ConceptFormView) => {
    version.current = latest.layerVersion;
    setView(latest);
    setBaseline(fingerprint(draftOf(latest)));
    setNotice(null);
  };

  const save = async (another: boolean) => {
    if (!draft || saving) return;
    setAdded(null);
    const missing = missingFields(draft);
    setProblems(missing);
    if (Object.keys(missing).length > 0) {
      setNotice(null);
      setFocus({ field: Object.keys(missing)[0] });
      return;
    }
    setNotice(null);
    setSaving(true);
    const { input, attributeIds, relationshipIds } = toRequest(draft);
    try {
      version.current ??= await readLayer();
      if (version.current === null) {
        say({ kind: 'error', text: ['The business model could not be read, so nothing was saved. What you typed is still here. Check your connection, then save again.'] });
        return;
      }
      const sent = version.current;
      const concept = editing === null ? await composeConcept(ontologyId, input, sent) : await recomposeConcept(ontologyId, editing, input, sent);
      version.current = concept.layerVersion;
      onSaved({ concept, created: editing === null, another, unchanged: concept.layerVersion === sent, ...(editing !== null && concept.name !== editing ? { renamedFrom: editing } : {}) });
      if (another) {
        // Concepts are written down a subject at a time: the next one starts in the same domain.
        const next = emptyDraft(draft.domain);
        setDraft(next);
        setBaseline(fingerprint(next));
        setAdded(concept);
        void readLayer();
        setFocus({ field: 'displayName' });
      }
    } catch (err) {
      const refused = problemsOf(err);
      if (isStaleLayer(err)) await readAgain();
      else if (refused) {
        const { fields, general } = placeProblems(refused, attributeIds, relationshipIds);
        setProblems(fields);
        if (general.length > 0) say({ kind: 'error', text: general });
        else setFocus({ field: Object.keys(fields)[0] });
      } else if (gotNoAnswer(err)) {
        say({ kind: 'error', text: ['The server did not answer, so Knecta cannot tell whether the concept was saved. What you typed is still here. Check your connection, then save again.'] });
      } else say({ kind: 'error', text: [err instanceof Error ? err.message : 'The concept could not be saved.'] });
    } finally {
      setSaving(false);
    }
  };

  // --- Screen ------------------------------------------------------------------

  const subject = draft?.displayName.trim() || 'This concept';
  const hidden = useMemo(() => hiddenSentence(view?.notShown ?? []), [view]);
  const yamlLink = view && (
    <Link component="button" type="button" variant="body2" onClick={() => void leaveTo(() => onOpenYaml(view.name))} sx={{ display: { xs: 'block', sm: 'inline' }, verticalAlign: 'baseline', py: { xs: 1.5, sm: 0 } }}>
      Open the YAML tab
    </Link>
  );
  const choosing = notice?.kind === 'choose' || notice?.kind === 'reread';

  return (
    <>
      <Box sx={{ flex: 'none', display: 'flex', alignItems: 'flex-start', gap: 1, px: { xs: 2, sm: 3 }, pt: 2, pb: 1.5 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography id={titleId} variant="h5" component="h2" sx={{ overflowWrap: 'anywhere' }}>
            {editing === null ? 'New concept' : `Edit ${view?.displayName ?? editing}`}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {editing === null ? 'Use the words your team uses. No tables or SQL needed.' : 'Saving keeps the data mapping, except for what you remove here.'}
          </Typography>
        </Box>
        <Tooltip title="Close">
          <IconButton onClick={() => leaveRef.current()} aria-label="Close the concept form" edge="end" sx={{ flex: 'none', ...TARGET }}>
            <CloseIcon />
          </IconButton>
        </Tooltip>
      </Box>

      <Box ref={body} aria-busy={saving} sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', px: { xs: 2, sm: 3 }, pt: 1, pb: 3 }}>
        {loadError && <ErrorBanner error={loadError} onRetry={() => void load()} />}
        {!draft && !loadError && <CardSkeleton rows={5} />}

        <Box data-field="notice" tabIndex={-1} sx={{ outline: 'none' }}>
          {notice && (notice.kind === 'error' || notice.kind === 'info') && (
            <Alert severity={notice.kind} role="alert" sx={{ mb: 2, overflowWrap: 'anywhere' }} onClose={() => setNotice(null)}>
              {notice.text.map((t) => (
                <div key={t}>{t}</div>
              ))}
            </Alert>
          )}
          {notice?.kind === 'reread' && (
            <Alert severity="warning" role="alert" sx={{ mb: 2 }}>
              {notice.text} What you typed is still here.
              <Box sx={{ mt: 1 }}>
                <Button color="inherit" variant="outlined" onClick={() => void readAgain()} sx={{ minHeight: 44 }}>
                  Load the new state
                </Button>
              </Box>
            </Alert>
          )}
          {notice?.kind === 'choose' && (
            <Alert severity="warning" role="alert" sx={{ mb: 2 }}>
              Someone else changed this concept while you were editing it. What you typed is still here. Load the new state to start from it, or keep your text: saving then replaces what the other person
              changed.
              <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                <Button color="inherit" variant="outlined" onClick={() => void loadLatest(notice.latest)} sx={{ minHeight: 44 }}>
                  Load the new state
                </Button>
                <Button color="inherit" onClick={() => keepMine(notice.latest)} sx={{ minHeight: 44 }}>
                  Keep my text
                </Button>
              </Box>
            </Alert>
          )}
        </Box>
        {added && (
          <Alert severity="success" role="status" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
            {savedText(added)} <VersionLink onClick={() => void leaveTo(() => onOpenVersion(added.layerVersion))} />
          </Alert>
        )}
        {hidden && !hidden.mild && (
          <Alert severity="info" sx={{ mb: 2 }}>
            {hidden.text} {yamlLink}
          </Alert>
        )}

        {draft && (
          <Box component="fieldset" disabled={saving} sx={{ border: 0, m: 0, p: 0, minWidth: 0 }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 2 }}>
              <TextField
                data-field="displayName"
                size="small"
                label="Name"
                required
                autoFocus={editing === null}
                value={draft.displayName}
                onChange={(e) => change(() => ({ displayName: e.target.value }), 'displayName')}
                error={!!problems.displayName}
                helperText={problems.displayName}
                sx={TOUCH}
              />
              <Box data-field="domain" sx={{ minWidth: 0 }}>
                <ConceptDomainPicker
                  domains={domains}
                  value={draft.domain}
                  onChange={(domain) => change(() => ({ domain }), 'domain')}
                  label="Domain"
                  fieldLabel="Domain"
                  helperText={problems.domain}
                  error={!!problems.domain}
                  fullWidth
                  keepTyped
                />
              </Box>
            </Box>
            <TextField
              data-field="description"
              label="What does it mean?"
              fullWidth
              multiline
              minRows={3}
              value={draft.description}
              onChange={(e) => change(() => ({ description: e.target.value }), 'description')}
              error={!!problems.description}
              helperText={problems.description}
              sx={{ mt: 2.5 }}
            />
            <TextField
              data-field="synonyms"
              size="small"
              label="Also called"
              fullWidth
              value={draft.synonyms}
              onChange={(e) => change(() => ({ synonyms: e.target.value }), 'synonyms')}
              error={!!problems.synonyms}
              helperText={problems.synonyms ?? 'Separate with commas. The Data Agent understands these words too.'}
              sx={{ mt: 2.5, ...TOUCH }}
            />

            <Section title="Attributes" hint={`What you need to know about ${inSentence(draft.displayName)}`}>
              {draft.attributes.map((a, i) => (
                <AttributeFields
                  key={a.id}
                  row={a}
                  label={a.displayName.trim() || `attribute ${i + 1}`}
                  problems={problems}
                  onChange={(patch, field) => changeAttribute(a.id, patch, field)}
                  onRemove={() => remove('attributes', a.id)}
                />
              ))}
              <RemovedNote names={removed.attributes.map((a) => a.displayName)} linked={removed.attributes.some((a) => a.mapped)} problem={problems['add-attributes']} onPutBack={() => putBack('attributes')} />
              <Box data-field="add-attributes">
                <Button startIcon={<AddIcon />} onClick={() => add('attributes')} sx={{ minHeight: 44 }}>
                  Add attribute
                </Button>
              </Box>
              {hidden?.mild && (
                <Typography variant="body2" color="text.secondary">
                  {hidden.text} {yamlLink}
                </Typography>
              )}
            </Section>

            <Section title="Relationships" hint="How it connects to the rest">
              {draft.relationships.map((r, i) => (
                <RelationshipFields
                  key={r.id}
                  ontologyId={ontologyId}
                  row={r}
                  index={i}
                  subject={subject}
                  ownName={editing === null ? draft.displayName : undefined}
                  problems={problems}
                  onChange={(patch, field) => changeRelationship(r.id, patch, field)}
                  onRemove={() => remove('relationships', r.id)}
                />
              ))}
              <RemovedNote names={removed.relationships.map((r) => `${r.verb} ${r.typed}`)} linked={hasData} problem={problems['add-relationships']} onPutBack={() => putBack('relationships')} />
              <Box data-field="add-relationships">
                <Button startIcon={<AddIcon />} onClick={() => add('relationships')} sx={{ minHeight: 44 }}>
                  Add relationship
                </Button>
              </Box>
            </Section>
          </Box>
        )}
      </Box>

      <Box
        sx={{
          flex: 'none',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 1,
          px: { xs: 2, sm: 3 },
          pt: 1.5,
          pb: `calc(12px + ${SAFE_AREA_BOTTOM})`,
          borderTop: 1,
          borderColor: 'divider',
        }}
      >
        <Box sx={{ mr: 'auto', width: { xs: '100%', sm: 'auto' } }}>
          {(editing === null || (request.mode === 'edit' && request.status)) && (
            <MappingStatusLabel status={request.mode === 'edit' ? request.status : 'none'} />
          )}
        </Box>
        {editing === null ? (
          <Button variant="outlined" onClick={() => void save(true)} disabled={saving || choosing} sx={{ minHeight: 44, whiteSpace: 'nowrap', px: { xs: 1.5, sm: 2 }, flex: { xs: '1 1 auto', sm: 'none' } }}>
            Save and add another
          </Button>
        ) : (
          <Button variant="outlined" onClick={() => leaveRef.current()} disabled={saving} sx={{ minHeight: 44, flex: { xs: '1 1 0', sm: 'none' } }}>
            Cancel
          </Button>
        )}
        <Button
          variant="contained"
          onClick={() => void save(false)}
          disabled={!draft || saving || choosing}
          startIcon={saving ? <CircularProgress size={16} color="inherit" /> : undefined}
          sx={{ minHeight: 44, whiteSpace: 'nowrap', flex: { xs: '1 1 auto', sm: 'none' } }}
        >
          {saving ? 'Saving...' : 'Save concept'}
        </Button>
      </Box>
    </>
  );
}

/** The link of a confirmation to the version the save stored. */
export function VersionLink({ onClick }: { onClick: () => void }) {
  return (
    <Link component="button" type="button" variant="body2" color="inherit" underline="always" onClick={onClick} sx={{ verticalAlign: 'baseline', py: { xs: 1.5, sm: 0 } }}>
      See it in the history
    </Link>
  );
}

function Section({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <Box role="group" aria-labelledby={id} sx={{ mt: 3 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5, mb: 1.5 }}>
        <Typography id={id} variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {hint}
        </Typography>
      </Box>
      {children}
    </Box>
  );
}

/** What a save removes, with a way back; and why the API refused to remove it. */
function RemovedNote({ names, linked, problem, onPutBack }: { names: string[]; linked: boolean; problem?: string; onPutBack: () => void }) {
  if (names.length === 0 && !problem) return null;
  return (
    <Alert
      severity={problem ? 'error' : linked ? 'warning' : 'info'}
      role={problem ? 'alert' : 'status'}
      sx={{ mb: 1, overflowWrap: 'anywhere' }}
      action={
        names.length > 0 && (
          <Button color="inherit" onClick={onPutBack} sx={{ minHeight: 44, whiteSpace: 'nowrap' }}>
            Put back
          </Button>
        )
      }
    >
      {problem ?? `Removed when you save: ${names.join(', ')}.${linked ? ' Links to data are removed with it.' : ''}`}
    </Alert>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tooltip title="Remove">
      <IconButton aria-label={label} onClick={onClick} sx={TARGET}>
        <DeleteIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );
}

function AttributeFields({
  row,
  label,
  problems,
  onChange,
  onRemove,
}: {
  row: AttributeRow;
  label: string;
  problems: FieldProblems;
  onChange: (patch: Partial<AttributeRow>, field: string) => void;
  onRemove: () => void;
}) {
  const name = problems[`${row.id}.displayName`];
  const kind = problems[`${row.id}.valueKind`];
  const identifier = problems[`${row.id}.identifier`];
  return (
    <Box
      role="group"
      aria-label={label}
      sx={{
        display: 'grid',
        // A phone gives the name a line of its own.
        gridTemplateColumns: { xs: 'minmax(0, 1fr) auto 44px', sm: 'minmax(0, 1.5fr) minmax(0, 1fr) auto 44px' },
        gap: 1,
        alignItems: 'start',
        mb: { xs: 2, sm: 1 },
      }}
    >
      <TextField
        data-field={`${row.id}.displayName`}
        size="small"
        value={row.displayName}
        placeholder="Attribute name"
        onChange={(e) => onChange({ displayName: e.target.value }, 'displayName')}
        error={!!name}
        helperText={name}
        inputProps={{ 'aria-label': 'Attribute name' }}
        sx={{ gridColumn: { xs: '1 / -1', sm: 'auto' }, ...TOUCH }}
      />
      <TextField
        data-field={`${row.id}.valueKind`}
        select
        size="small"
        value={row.valueKind}
        onChange={(e) => onChange({ valueKind: e.target.value as AttributeRow['valueKind'] }, 'valueKind')}
        error={!!kind}
        helperText={kind}
        SelectProps={{ SelectDisplayProps: { 'aria-label': `Kind of value of ${label}` } }}
        sx={TOUCH}
      >
        {VALUE_KINDS.map((k) => (
          <MenuItem key={k.value} value={k.value} sx={{ minHeight: 44 }}>
            {k.label}
          </MenuItem>
        ))}
      </TextField>
      <Box data-field={`${row.id}.identifier`}>
        <FormControlLabel
          control={
            <Checkbox
              checked={row.identifier}
              onChange={(e) => onChange({ identifier: e.target.checked }, 'identifier')}
              inputProps={{ 'aria-label': `${label} is an identifier` }}
              sx={TARGET}
            />
          }
          label={<Typography variant="body2">Identifier</Typography>}
          sx={{ m: 0, minHeight: 44 }}
        />
        {identifier && (
          <Typography variant="caption" color="error" component="p">
            {identifier}
          </Typography>
        )}
      </Box>
      <RemoveButton label={`Remove ${label}`} onClick={onRemove} />
    </Box>
  );
}

function RelationshipFields({
  ontologyId,
  row,
  index,
  subject,
  ownName,
  problems,
  onChange,
  onRemove,
}: {
  ontologyId: string;
  row: RelationshipRow;
  index: number;
  subject: string;
  ownName?: string;
  problems: FieldProblems;
  onChange: (patch: Partial<RelationshipRow>, field: string) => void;
  onRemove: () => void;
}) {
  const verb = problems[`${row.id}.verb`];
  const sentence = row.verb.trim() && row.typed.trim() ? `${subject} ${row.verb.trim()} ${row.typed.trim()}` : `relationship ${index + 1}`;
  return (
    <Box
      role="group"
      aria-label={sentence}
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr) 44px', sm: 'minmax(0, 0.7fr) minmax(0, 1fr) minmax(0, 1.4fr) 44px' },
        gap: 1,
        alignItems: 'start',
        mb: { xs: 2, sm: 1 },
      }}
    >
      <Typography
        variant="body2"
        color="text.secondary"
        title={subject}
        sx={{ gridColumn: { xs: '1 / -1', sm: 'auto' }, lineHeight: { sm: '44px' }, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
      >
        {subject}
      </Typography>
      <TextField
        data-field={`${row.id}.verb`}
        size="small"
        value={row.verb}
        placeholder="holds"
        onChange={(e) => onChange({ verb: e.target.value }, 'verb')}
        error={!!verb}
        helperText={verb}
        inputProps={{ 'aria-label': 'How they connect' }}
        sx={{ gridColumn: { xs: '1 / -1', sm: 'auto' }, ...TOUCH }}
      />
      <Box data-field={`${row.id}.concept`} sx={{ minWidth: 0 }}>
        <ConceptTargetPicker
          ontologyId={ontologyId}
          value={row.target}
          typed={row.typed}
          onChange={(target, typed) => onChange({ target, typed }, 'concept')}
          label="Connected concept"
          ownName={ownName}
          problem={problems[`${row.id}.concept`]}
        />
      </Box>
      <RemoveButton label={`Remove ${sentence}`} onClick={onRemove} />
    </Box>
  );
}
