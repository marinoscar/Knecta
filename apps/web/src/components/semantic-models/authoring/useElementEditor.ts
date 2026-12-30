/**
 * The state of one authoring editor (#618): a single fragment draft that the
 * Form and the YAML tab both edit, its last check, and the save.
 *
 * - Every change of the draft clears the check result, so "Save and accept"
 *   can only follow a check of what is on the screen.
 * - The draft is based on the model version of the moment it was opened; a
 *   newer version in the props does not slip into `If-Match`. After a 409 the
 *   person reloads, and then keeps the draft or takes the stored element.
 * - Reload reads a stored element again by its id (`readStoredElement`): row,
 *   fragment and version from one answer. The `element` and `initialFragment`
 *   props are read when the editor opens, never on a newer version: a caller
 *   that looks them up by name would miss a rename made elsewhere.
 * - Mount it when the editor opens and unmount it when it closes (give it a
 *   `key` per element): the state starts at mount.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as jsYaml from 'js-yaml';
import { gotNoAnswer } from '../../../services/http';
import type { BusinessProblem } from '../../../services/businessOntology';
import { isStaleVersion, writeErrorMessage, type CheckStatus, type ElementKind, type ModelElement } from '../../../services/semanticModelElements';
import { checkElement, checkErrorMessage, createElement, replaceElement, type CheckElementResult, type Fragment, type FragmentProblem } from '../../../services/semanticModelAuthoring';
import type { SourceChoice } from '../../../types';
import { useConfirm } from '../../../ui';
import { problemsAt, refusedResult, yamlProblems } from './draftProblems';
import { readStoredElement, renameInYaml, type StoredElement, type StoredRead } from './storedElement';
import { runSaveSequence, type SaveOutcome, type SaveStep, type WrittenElements } from './saveSequence';
import { kindWord } from '../../shell/flowText';

/** How long a reload may take to bring a newer model version. The caller loads it, and does not say when that failed. */
export const RELOAD_TIMEOUT_MS = 15_000;

export type EditorTab = 'form' | 'yaml';
export type EditorBusy = 'check' | 'save' | 'accept' | null;

export interface ElementEditorOptions<R extends CheckElementResult = CheckElementResult> {
  modelId: string;
  /** The version of the loaded model. */
  modelVersion: number;
  kind: ElementKind;
  /** The stored element being edited; null for a new one. Read when the editor opens: use `editor.element` afterwards. */
  element: ModelElement | null;
  /** What the draft starts from: the stored fragment, or a prefilled new one. Read when the editor opens. */
  initialFragment: Fragment;
  canWrite: boolean;
  /**
   * Why only the name and the texts can change (no access to the connection
   * of the element); null or absent when everything can. Nothing is checked then.
   */
  textsOnly?: string | null;
  /**
   * The draft holds work from a step before the editor (a query that was
   * written and tested), so closing asks first even while nothing was
   * changed here.
   */
  unsavedWork?: boolean;
  /** Names the draft in messages while it has no name ("the new relationship"). */
  fallbackName: string;
  /** What is still missing before the draft can be saved, in a sentence; null when nothing. `stored`: see `editor.stored`. */
  missing?: (fragment: Fragment, stored: StoredElement | null) => string | null;
  /**
   * The draft as it is checked and stored (a formula without the spaces around
   * it). The form keeps what was typed; a draft that differs from the stored
   * element only by this is not a change. Pure, and the same function on every render.
   */
  prepare?: (fragment: Fragment) => Fragment;
  /** The dataset of a new field. */
  dataset?: string;
  /** With a relationship: a dataset that is not stored yet, used as one side. */
  datasetFragment?: Fragment;
  /** Where the table of `datasetFragment` is, when the person chose a connection. */
  datasetSource?: SourceChoice;
  /**
   * Replaces the default `POST elements/check` (a dataset with its
   * relationships). `run: false` asks for schema and rules only. Give
   * `check.status` `passed` only when everything passed: it turns on "Save
   * and accept".
   */
  runCheck?: (fragment: Fragment, options: { run: boolean; modelVersion: number }) => Promise<R>;
  /** Replaces the default create or replace (a dataset sent with its relationships). */
  write?: (fragment: Fragment, modelVersion: number) => Promise<WrittenElements>;
  /**
   * Runs before the write (a rename's dry run and confirmation); false stops
   * the save. A thrown error is shown. Compare names with `stored`, which is
   * what the save replaces, not with the element the editor opened on.
   */
  beforeSave?: (fragment: Fragment, modelVersion: number, stored: StoredElement | null) => Promise<boolean>;
  /** Passed to `runSaveSequence`. */
  acceptIds?: (written: WrittenElements) => string[];
  /**
   * A draft that belongs to another draft (a relationship of an unsaved
   * dataset): one button with `label` hands it back instead of Save.
   */
  apply?: { label: string; onApply: (fragment: Fragment, result: R | null) => void };
  /** The element is stored. `outcome.complete` false: show `outcome.message` as a warning. Close the editor. */
  onSaved: (outcome: SaveOutcome) => void;
  onClose: () => void;
  /** Load the latest model; the new `modelVersion` arrives as a prop. The editor reads its own element. */
  onReload: () => void;
}

export interface ElementEditor<R extends CheckElementResult = CheckElementResult> {
  kind: ElementKind;
  /** The row the draft replaces, as last read; null for a new element. */
  element: ModelElement | null;
  /** That row with its fragment: what a save replaces, under its current name. */
  stored: StoredElement | null;
  isNew: boolean;
  /** The name in the draft, or the fallback. */
  name: string;
  canWrite: boolean;
  /** The form takes no input: no permission, a save or a reload is under way, or the element is gone. */
  readOnly: boolean;
  /** Why only the name and the texts can change; null when everything can. */
  textsOnly: string | null;

  fragment: Fragment;
  /** A person's edit in the form: clears the check and the "Drafted by AI" note. */
  update: (next: Fragment | ((current: Fragment) => Fragment)) => void;
  /** Puts an AI draft in the form. */
  applyAiDraft: (fragment: Fragment) => void;
  /** Something outside the fragment that is saved with it changed (a dataset's ticked relationships). */
  touch: () => void;
  aiDrafted: boolean;
  dirty: boolean;

  tab: EditorTab;
  switchTab: (tab: EditorTab) => Promise<void>;
  yaml: {
    /** Changes when the text must be read again. */
    key: number;
    text: string;
    problems: BusinessProblem[];
    onChange: (text: string, document: Fragment | null) => void;
    validate: (document: Fragment) => Promise<{ valid: boolean; problems: BusinessProblem[] }>;
  };
  /** The YAML text is not a readable document. */
  yamlInvalid: boolean;
  /** The YAML was typed and its schema check has not answered yet. */
  yamlPending: boolean;

  /** The last check of the current draft, or the problems of a refused write; null after any change. */
  result: R | CheckElementResult | null;
  /** When `result` came from a full check. */
  checkedAt: Date | null;
  /** The check status to show: of the current draft, or the stored one while nothing changed. */
  checkStatus: CheckStatus;
  problems: FragmentProblem[];
  /** `error` and `helperText` of the form field at a pointer; `deep` also takes the problems below it. */
  fieldProps: (pointer: string, helperText?: React.ReactNode, deep?: boolean) => { error: boolean; helperText: React.ReactNode };

  missing: string | null;
  busy: EditorBusy;
  step: SaveStep | null;
  canCheck: boolean;
  canSave: boolean;
  canAccept: boolean;
  check: () => Promise<void>;
  save: (accept: boolean) => Promise<void>;
  applyLabel: string | null;
  apply: () => void;

  error: string | null;
  clearError: () => void;
  stale: boolean;
  /** Waiting for the latest model and the stored element. */
  reloading: boolean;
  /** Why the stored element cannot be saved any more (rejected, removed), found on a reload. */
  gone: string | null;
  /** Someone else renamed the element, and the draft was kept: what a save does to the name. */
  renamed: string | null;
  /** After a stale version: load the latest model, then keep this draft or start from what is stored. */
  reload: (keepDraft: boolean) => void;
  /** Close, asking first when there are unsaved changes. */
  requestClose: () => Promise<void>;
}

export const dumpFragment = (fragment: Fragment): string => jsYaml.dump(fragment, { indent: 2, lineWidth: 120, noRefs: true });

/** Words for a write that threw: nothing was stored, or the answer never came and nobody can tell. */
function saveErrorMessage(err: unknown): string {
  if (!gotNoAnswer(err)) return writeErrorMessage(err);
  return 'The server did not answer, so Knecta cannot tell whether the change was saved. Reload the model and look before you try again.';
}

export function useElementEditor<R extends CheckElementResult = CheckElementResult>(options: ElementEditorOptions<R>): ElementEditor<R> {
  const { canWrite, kind, modelId, modelVersion, initialFragment, prepare } = options;
  const textsOnly = options.textsOnly ?? null;
  const confirm = useConfirm();
  const opts = useRef(options);
  opts.current = options;

  const [base, setBase] = useState({ version: modelVersion, fragment: initialFragment, element: options.element });
  const { element } = base;
  const stored = useMemo(() => (base.element ? { element: base.element, fragment: base.fragment } : null), [base]);
  const [fragment, setFragment] = useState<Fragment>(initialFragment);
  const [tab, setTab] = useState<EditorTab>('form');
  // The text as typed, so comments and layout survive a look at the form; null: written from the fragment
  const [yamlText, setYamlText] = useState<string | null>(null);
  const [yamlKey, setYamlKey] = useState(0);
  const [yamlInvalid, setYamlInvalid] = useState(false);
  const [yamlPending, setYamlPending] = useState(false);
  const [aiDrafted, setAiDrafted] = useState(false);
  const [touched, setTouched] = useState(false);
  const [result, setResult] = useState<R | CheckElementResult | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [busy, setBusy] = useState<EditorBusy>(null);
  const [step, setStep] = useState<SaveStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [rebase, setRebase] = useState<'keep' | 'discard' | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [renamedElsewhere, setRenamedElsewhere] = useState<{ from: string; to: string } | null>(null);
  /** Raised by every change: an answer for an older draft is dropped. */
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current += 1;
    },
    [],
  );

  const isNew = element === null;
  const name = typeof fragment.name === 'string' && fragment.name.trim() !== '' ? fragment.name : options.fallbackName;
  /** What a check and a save send. */
  const prepared = useMemo(() => (prepare ? prepare(fragment) : fragment), [prepare, fragment]);
  const unchanged = useMemo(() => JSON.stringify(prepare ? prepare(base.fragment) : base.fragment), [prepare, base.fragment]);
  const dirty = useMemo(() => touched || yamlInvalid || JSON.stringify(prepared) !== unchanged, [touched, yamlInvalid, prepared, unchanged]);
  const missing = options.missing?.(fragment, stored) ?? null;

  /** What every change of the draft does. */
  const changed = useCallback(() => {
    revision.current += 1;
    setResult(null);
    setCheckedAt(null);
    setYamlPending(false);
    setError(null);
    setBusy((b) => (b === 'check' ? null : b));
  }, []);

  /** The fragment changed from outside the YAML text. */
  const replaceDraft = useCallback(
    (next: Fragment | ((current: Fragment) => Fragment)) => {
      changed();
      setFragment(next);
      setYamlText(null);
      setYamlInvalid(false);
      setYamlKey((k) => k + 1);
    },
    [changed],
  );

  const update = useCallback(
    (next: Fragment | ((current: Fragment) => Fragment)) => {
      replaceDraft(next);
      setAiDrafted(false);
    },
    [replaceDraft],
  );
  const applyAiDraft = useCallback(
    (next: Fragment) => {
      replaceDraft(next);
      setAiDrafted(true);
    },
    [replaceDraft],
  );
  const touch = useCallback(() => {
    changed();
    setTouched(true);
  }, [changed]);

  /** The stored element was read again: go on from it, with the draft or without. */
  const onStored = (read: StoredRead, keepDraft: boolean) => {
    setStale(false);
    setRebase(null);
    if (!read.found) {
      // The draft stays on the screen, to be read or copied, but there is nothing to save it over
      changed();
      setGone(read.reason);
      if (read.element) setBase((b) => ({ ...b, element: read.element }));
      return;
    }
    const from = base.fragment.name;
    const to = read.stored.fragment.name;
    setBase({ version: read.version, ...read.stored });
    if (!keepDraft) {
      replaceDraft(read.stored.fragment);
      setAiDrafted(false);
      setTouched(false);
      setRenamedElsewhere(null);
      return;
    }
    changed();
    if (typeof from !== 'string' || typeof to !== 'string' || from === to) return;
    setRenamedElsewhere({ from, to });
    // A name the person did not touch follows the rename; a name they chose is theirs, and `renamed` says so
    if (fragment.name !== from) return;
    setFragment((f) => ({ ...f, name: to }));
    if (yamlText === null) setYamlKey((k) => k + 1);
    else {
      const text = renameInYaml(yamlText, from, to);
      // Unreadable text is never thrown away; `renamed` follows the name it ends up with
      if (text !== null || !yamlInvalid) {
        setYamlText(text);
        setYamlKey((k) => k + 1);
      }
    }
  };
  const arrived = useRef(onStored);
  arrived.current = onStored;

  // The latest model arrived after a stale answer, or it did not in time
  useEffect(() => {
    if (!rebase) return undefined;
    if (modelVersion === base.version) {
      const timer = setTimeout(() => {
        // Also for a reload of an editor that was not stale: its base may be an old one, and the banner offers the reload again
        setError('The latest version could not be loaded, so the editor still shows the one before it. Try again.');
        setStale(true);
        setRebase(null);
      }, RELOAD_TIMEOUT_MS);
      return () => clearTimeout(timer);
    }
    if (!base.element) {
      setBase((b) => ({ ...b, version: modelVersion }));
      changed();
      setStale(false);
      setRebase(null);
      return undefined;
    }
    let live = true;
    readStoredElement(modelId, base.element)
      .then((read) => {
        if (live) arrived.current(read, rebase === 'keep');
      })
      .catch((err) => {
        if (!live) return;
        // Without the stored element there is no safe base: stay stale, and offer the reload again
        setError(`The stored ${kindWord(kind)} could not be read, so nothing was loaded. ${err instanceof Error ? err.message : ''}`.trim());
        setStale(true);
        setRebase(null);
      });
    return () => {
      live = false;
    };
  }, [rebase, modelVersion, modelId, kind, base.version, base.element, changed]);

  const reload = useCallback((keepDraft: boolean) => {
    setRebase(keepDraft ? 'keep' : 'discard');
    setError(null);
    opts.current.onReload();
  }, []);

  // Reloading or leaving the site would lose the draft too
  useEffect(() => {
    if (!(dirty || options.unsavedWork) || !canWrite) return undefined;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty, options.unsavedWork, canWrite]);

  const runCheck = useCallback(
    (draft: Fragment, run: boolean): Promise<R | CheckElementResult> => {
      const o = opts.current;
      if (o.runCheck) return o.runCheck(draft, { run, modelVersion: base.version });
      return checkElement(
        modelId,
        {
          kind,
          fragment: draft,
          run,
          ...(base.element ? { elementId: base.element.id } : {}),
          ...(o.dataset ? { dataset: o.dataset } : {}),
          ...(o.datasetFragment ? { datasetFragment: o.datasetFragment, ...(o.datasetSource ? { datasetSource: o.datasetSource } : {}) } : {}),
        },
        base.version,
      );
    },
    [modelId, kind, base.version, base.element],
  );

  const onYamlChange = useCallback(
    (text: string, document: Fragment | null) => {
      changed();
      setYamlText(text);
      setAiDrafted(false);
      setYamlInvalid(document === null);
      if (document) {
        setFragment(document);
        setYamlPending(true);
      }
    },
    [changed],
  );

  /** The schema and rule check of typed YAML, without a warehouse statement. */
  const validateYaml = useCallback(
    async (document: Fragment) => {
      const mine = revision.current;
      try {
        const r = await runCheck(prepare ? prepare(document) : document, false);
        // A full check of the same draft says more: keep it
        if (mine === revision.current) setResult((cur) => cur ?? r);
        return { valid: r.valid, problems: yamlProblems(r, opts.current.fallbackName) };
      } catch (err) {
        if (isStaleVersion(err)) {
          // A late answer for the version before a reload says nothing about this one
          if (mine === revision.current) setStale(true);
          return { valid: true, problems: [] };
        }
        throw new Error(checkErrorMessage(err));
      } finally {
        if (mine === revision.current) setYamlPending(false);
      }
    },
    [runCheck, prepare],
  );

  const switchTab = async (next: EditorTab) => {
    if (next === tab) return;
    if (tab === 'yaml' && yamlInvalid) {
      const ok = await confirm({
        title: 'Discard the YAML that cannot be read?',
        body: 'The form shows the last version that could be read. What you typed since then is lost.',
        confirmLabel: 'Discard',
        destructive: true,
      });
      if (!ok) return;
      changed();
      setYamlText(null);
      setYamlInvalid(false);
    }
    // The YAML editor unmounts, and with it a check it had not sent yet
    setYamlPending(false);
    setTab(next);
  };

  const checkFailed = (err: unknown) => {
    if (isStaleVersion(err)) setStale(true);
    else setError(checkErrorMessage(err));
  };

  const blocked = stale || gone !== null || rebase !== null;
  const canCheck = canWrite && textsOnly === null && busy === null && !blocked && !yamlInvalid;
  const check = async () => {
    if (!canCheck) return;
    const mine = revision.current;
    setBusy('check');
    setError(null);
    try {
      const r = await runCheck(prepared, true);
      if (mine !== revision.current) return;
      setResult(r);
      setCheckedAt(new Date());
      setYamlPending(false);
    } catch (err) {
      if (mine === revision.current) checkFailed(err);
    } finally {
      if (mine === revision.current) setBusy(null);
    }
  };

  const invalid = result !== null && !result.valid;
  const ready = canWrite && busy === null && !blocked && !yamlInvalid && !yamlPending && missing === null && !invalid;
  const canSave = ready && (isNew || dirty);
  const canAccept = ready && textsOnly === null && result?.check?.status === 'passed' && (dirty || element?.reviewStatus !== 'accepted');

  const save = async (accept: boolean) => {
    if (accept ? !canAccept : !canSave) return;
    const o = opts.current;
    setBusy(accept ? 'accept' : 'save');
    setError(null);
    const write = async (version: number): Promise<WrittenElements> => {
      if (o.write) return o.write(prepared, version);
      if (element) return replaceElement(modelId, element.id, { fragment: prepared }, version);
      return createElement(modelId, { kind, fragment: prepared, ...(o.dataset ? { dataset: o.dataset } : {}) }, version);
    };
    const writes = isNew || dirty;
    let outcome: SaveOutcome;
    try {
      if (writes && o.beforeSave && !(await o.beforeSave(prepared, base.version, stored))) {
        setBusy(null);
        return;
      }
      outcome = await runSaveSequence({
        modelId,
        modelVersion: base.version,
        ...(writes ? { write } : {}),
        ...(element ? { element } : {}),
        accept,
        skipCheck: textsOnly !== null,
        ...(o.acceptIds ? { acceptIds: o.acceptIds } : {}),
        onStep: setStep,
      });
    } catch (err) {
      const refused = refusedResult(err);
      if (isStaleVersion(err)) setStale(true);
      else if (refused) {
        setResult(refused);
        setCheckedAt(null);
      } else setError(saveErrorMessage(err));
      setBusy(null);
      setStep(null);
      return;
    }
    setBusy(null);
    setStep(null);
    o.onSaved(outcome);
  };

  const requestClose = async () => {
    // A save under way is not interrupted: its outcome has to be reported
    if (busy === 'save' || busy === 'accept') return;
    if (canWrite && (dirty || opts.current.unsavedWork)) {
      const ok = await confirm({
        title: 'Discard your changes?',
        body: `Your unsaved changes to ${name} are lost when you close the editor.`,
        confirmLabel: 'Discard',
        destructive: true,
      });
      if (!ok) return;
    }
    opts.current.onClose();
  };

  const problems = useMemo(() => result?.problems ?? [], [result]);
  const fieldProps = (pointer: string, helperText?: React.ReactNode, deep = false) => {
    const found = problemsAt(problems, pointer, deep);
    return found.length > 0 ? { error: true, helperText: found.map((p) => p.message).join(' ') } : { error: false, helperText };
  };
  const shownYamlProblems = useMemo(() => (result ? yamlProblems(result, name) : []), [result, name]);
  const renamed = renamedElsewhere
    ? `This ${kindWord(kind)} was renamed from ${renamedElsewhere.from} to ${renamedElsewhere.to} in the meantime. ${
        fragment.name === renamedElsewhere.to ? 'Your draft uses the new name.' : `Your draft names it ${name}, so saving renames it again.`
      }`
    : null;
  const text = useMemo(() => yamlText ?? dumpFragment(fragment), [yamlText, fragment]);

  return {
    kind,
    element,
    stored,
    isNew,
    name,
    canWrite,
    readOnly: !canWrite || busy === 'save' || busy === 'accept' || rebase === 'discard' || gone !== null,
    textsOnly,
    fragment,
    update,
    applyAiDraft,
    touch,
    aiDrafted,
    dirty,
    tab,
    switchTab,
    yaml: { key: yamlKey, text, problems: shownYamlProblems, onChange: onYamlChange, validate: validateYaml },
    yamlInvalid,
    yamlPending,
    result,
    checkedAt,
    checkStatus: result?.check?.status ?? (dirty || result ? 'not_checked' : element?.checkStatus ?? 'not_checked'),
    problems,
    fieldProps,
    missing,
    busy,
    step,
    canCheck,
    canSave,
    canAccept,
    check,
    save,
    applyLabel: options.apply?.label ?? null,
    apply: () => {
      if (ready) opts.current.apply?.onApply(prepared, checkedAt ? (result as R) : null);
    },
    error,
    clearError: () => setError(null),
    stale,
    reloading: rebase !== null,
    gone,
    renamed,
    reload,
    requestClose,
  };
}
