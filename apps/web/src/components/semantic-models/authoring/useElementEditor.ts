/**
 * The state of one authoring editor (#618): a single fragment draft that the
 * Form and the YAML tab both edit, its last check, and the save.
 *
 * - Every change of the draft clears the check result, so "Save and accept"
 *   can only follow a check of what is on the screen.
 * - The draft is based on the model version of the moment it was opened; a
 *   newer version in the props does not slip into `If-Match`. After a 409 the
 *   person reloads, and then keeps the draft or takes the stored element.
 * - Mount it when the editor opens and unmount it when it closes (give it a
 *   `key` per element): the state starts at mount.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as jsYaml from 'js-yaml';
import { ApiError } from '../../../services/api';
import type { BusinessProblem } from '../../../services/businessOntology';
import { isStaleVersion, writeErrorMessage, type CheckStatus, type ElementKind, type ModelElement } from '../../../services/semanticModelElements';
import { checkElement, checkErrorMessage, createElement, replaceElement, type CheckElementResult, type Fragment, type FragmentProblem } from '../../../services/semanticModelAuthoring';
import { useConfirm } from '../../../ui';
import { problemsAt, refusedResult, yamlProblems } from './draftProblems';
import { runSaveSequence, type SaveOutcome, type SaveStep, type WrittenElements } from './saveSequence';

export type EditorTab = 'form' | 'yaml';
export type EditorBusy = 'check' | 'save' | 'accept' | null;

export interface ElementEditorOptions<R extends CheckElementResult = CheckElementResult> {
  modelId: string;
  /** The version of the loaded model. */
  modelVersion: number;
  kind: ElementKind;
  /** The stored element being edited; null for a new one. */
  element: ModelElement | null;
  /** What the draft starts from: the stored fragment, or a prefilled new one. */
  initialFragment: Fragment;
  canWrite: boolean;
  /** Names the draft in messages while it has no name ("the new relationship"). */
  fallbackName: string;
  /** What is still missing before the draft can be saved, in a sentence; null when nothing. */
  missing?: (fragment: Fragment) => string | null;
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
  /**
   * Replaces the default `POST elements/check` (a dataset with its
   * relationships). `run: false` asks for schema and rules only. Give
   * `check.status` `passed` only when everything passed: it turns on "Save
   * and accept".
   */
  runCheck?: (fragment: Fragment, options: { run: boolean; modelVersion: number }) => Promise<R>;
  /** Replaces the default create or replace (a dataset sent with its relationships). */
  write?: (fragment: Fragment, modelVersion: number) => Promise<WrittenElements>;
  /** Runs before the write (a rename's dry run and confirmation); false stops the save. A thrown error is shown. */
  beforeSave?: (fragment: Fragment, modelVersion: number) => Promise<boolean>;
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
  /** Load the latest model; the new `modelVersion` and `initialFragment` arrive as props. */
  onReload: () => void;
}

export interface ElementEditor<R extends CheckElementResult = CheckElementResult> {
  kind: ElementKind;
  element: ModelElement | null;
  isNew: boolean;
  /** The name in the draft, or the fallback. */
  name: string;
  canWrite: boolean;
  /** The form takes no input: no permission, or a save is under way. */
  readOnly: boolean;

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
  /** After a stale version: load the latest model, then keep this draft or start from what is stored. */
  reload: (keepDraft: boolean) => void;
  /** Close, asking first when there are unsaved changes. */
  requestClose: () => Promise<void>;
}

export const dumpFragment = (fragment: Fragment): string => jsYaml.dump(fragment, { indent: 2, lineWidth: 120, noRefs: true });

/** Words for a write that threw: nothing was stored, or the answer never came and nobody can tell. */
function saveErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return writeErrorMessage(err);
  return 'The server did not answer, so Knecta cannot tell whether the change was saved. Reload the model and look before you try again.';
}

export function useElementEditor<R extends CheckElementResult = CheckElementResult>(options: ElementEditorOptions<R>): ElementEditor<R> {
  const { element, canWrite, kind, modelId, modelVersion, initialFragment, prepare } = options;
  const confirm = useConfirm();
  const opts = useRef(options);
  opts.current = options;

  const [base, setBase] = useState({ version: modelVersion, fragment: initialFragment });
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
  const stored = useMemo(() => JSON.stringify(prepare ? prepare(base.fragment) : base.fragment), [prepare, base.fragment]);
  const dirty = useMemo(() => touched || yamlInvalid || JSON.stringify(prepared) !== stored, [touched, yamlInvalid, prepared, stored]);
  const missing = options.missing?.(fragment) ?? null;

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

  // The latest model arrived after a stale answer
  useEffect(() => {
    if (!rebase || modelVersion === base.version) return;
    setBase((b) => ({ version: modelVersion, fragment: opts.current.element ? opts.current.initialFragment : b.fragment }));
    if (rebase === 'discard') {
      replaceDraft(opts.current.initialFragment);
      setAiDrafted(false);
      setTouched(false);
    } else changed();
    setStale(false);
    setRebase(null);
  }, [rebase, modelVersion, base.version, replaceDraft, changed]);

  const reload = useCallback((keepDraft: boolean) => {
    setRebase(keepDraft ? 'keep' : 'discard');
    opts.current.onReload();
  }, []);

  // Reloading or leaving the site would lose the draft too
  useEffect(() => {
    if (!dirty || !canWrite) return undefined;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty, canWrite]);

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
          ...(o.element ? { elementId: o.element.id } : {}),
          ...(o.dataset ? { dataset: o.dataset } : {}),
          ...(o.datasetFragment ? { datasetFragment: o.datasetFragment } : {}),
        },
        base.version,
      );
    },
    [modelId, kind, base.version],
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
          setStale(true);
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

  const canCheck = canWrite && busy === null && !stale && !yamlInvalid;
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
  const ready = canWrite && busy === null && !stale && !yamlInvalid && !yamlPending && missing === null && !invalid;
  const canSave = ready && (isNew || dirty);
  const canAccept = ready && result?.check?.status === 'passed' && (dirty || element?.reviewStatus !== 'accepted');

  const save = async (accept: boolean) => {
    if (accept ? !canAccept : !canSave) return;
    const o = opts.current;
    setBusy(accept ? 'accept' : 'save');
    setError(null);
    const write = async (version: number): Promise<WrittenElements> => {
      if (o.write) return o.write(prepared, version);
      if (o.element) return replaceElement(modelId, o.element.id, { fragment: prepared }, version);
      return createElement(modelId, { kind, fragment: prepared, ...(o.dataset ? { dataset: o.dataset } : {}) }, version);
    };
    const writes = isNew || dirty;
    let outcome: SaveOutcome;
    try {
      if (writes && o.beforeSave && !(await o.beforeSave(prepared, base.version))) {
        setBusy(null);
        return;
      }
      outcome = await runSaveSequence({
        modelId,
        modelVersion: base.version,
        ...(writes ? { write } : {}),
        ...(o.element ? { element: o.element } : {}),
        accept,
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
    if (canWrite && dirty) {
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
  const text = useMemo(() => yamlText ?? dumpFragment(fragment), [yamlText, fragment]);

  return {
    kind,
    element,
    isNew,
    name,
    canWrite,
    readOnly: !canWrite || busy === 'save' || busy === 'accept',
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
    reload,
    requestClose,
  };
}
