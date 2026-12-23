/**
 * The YAML editor of a concept or a concept mapping (BO.11), checked as the
 * user types.
 *
 * On change (debounced 400 ms) the text is parsed with js-yaml: a syntax error
 * is flagged on its line. A valid document goes to `POST /business/validate`;
 * each problem that falls in this document is flagged on the line of its
 * `conceptPath`, and every problem is listed below with its message (and the
 * name the validator suggests). Save is disabled while there is an error;
 * warnings do not block. A stale version (409) offers Reload and "Keep my
 * text".
 *
 * `embedded` (#618) leaves the buttons and the problem list's source to the
 * owner: an editor whose Form and YAML tabs share one draft and one footer.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { load } from 'js-yaml';
import { Alert, AlertTitle, Box, Button, CircularProgress, Typography } from '@mui/material';
import { ApiError } from '../../../services/api';
import type { BusinessProblem, ValidateResult } from '../../../services/businessOntology';
import { StatusChip, YamlCodeEditor, type YamlLineMark } from '../../../ui';
import { lineOfPointer, syntaxErrorLine, syntaxErrorMessage } from './yamlPointer';

/** Delay between the last keystroke and the check. */
export const CHECK_DEBOUNCE_MS = 400;

/** A problem as the editor shows it: the line it is on in this text, if any. */
export interface ShownProblem {
  severity: 'error' | 'warning';
  message: string;
  line: number | null;
  /** The concept it falls in, when that is not the one being edited. */
  elsewhere?: string;
}

interface YamlEditorBaseProps {
  /** The text to start from (the stored document). */
  initialText: string;
  /** Validate the parsed document without saving. */
  validate: (document: Record<string, unknown>) => Promise<ValidateResult>;
  /** Whether a problem falls in this document (so its `conceptPath` is a path in this text). */
  isOwnProblem: (problem: BusinessProblem, document: Record<string, unknown> | null) => boolean;
  onDirtyChange?: (dirty: boolean) => void;
  'aria-label'?: string;
}

/** The editor with its own Save, Cancel and stale-version handling. */
export interface YamlDocumentEditorProps extends YamlEditorBaseProps {
  embedded?: false;
  /** "Editing YAML" or "Editing the mapping". */
  title: string;
  /** Line under the buttons ("Saving changes the business model only..."). */
  footnote: string;
  /** Save the parsed document; resolves with the success message. Throws ApiError (409 stale, 422 problems). */
  save: (document: Record<string, unknown>) => Promise<string>;
  /** Fetch the stored document again (409 Reload or "Keep my text"); resolves with its text. */
  reload: () => Promise<string>;
  onCancel: () => void;
  onSaved: (message: string) => void;
  /** What the text is checked against (default: the ontology spec). */
  checkNote?: string;
  /** Title of the stale-version alert (default: "Someone else changed this concept"). */
  staleTitle?: string;
}

/** The editor as one view of a draft another component owns and saves. */
export interface EmbeddedYamlEditorProps extends YamlEditorBaseProps {
  embedded: true;
  /** Every change of the text; `document` is null while it is not a YAML mapping. */
  onChange: (text: string, document: Record<string, unknown> | null) => void;
  /** The owner's problems for the current draft (the result of `validate` included). */
  problems: BusinessProblem[];
  readOnly?: boolean;
  /** Line above the text ("One relationship in Ossie 0.1.1. ..."). */
  note: string;
  /** Delay between the last keystroke and `validate` (default `CHECK_DEBOUNCE_MS`). */
  debounceMs?: number;
}

function withSuggestion(p: BusinessProblem): string {
  if (!p.suggestion || p.message.includes(p.suggestion)) return p.message;
  return `${p.message} Did you mean ${p.suggestion}?`;
}

/** Map validator problems onto this text. */
export function showProblems(
  problems: BusinessProblem[],
  text: string,
  document: Record<string, unknown> | null,
  isOwn: (p: BusinessProblem, d: Record<string, unknown> | null) => boolean,
): ShownProblem[] {
  return problems
    .map((p): ShownProblem | null => {
      const own = isOwn(p, document);
      // Warnings elsewhere in the model are not this edit's business.
      if (!own && p.severity === 'warning') return null;
      const line = own && p.conceptPath !== undefined ? lineOfPointer(text, p.conceptPath) : null;
      return { severity: p.severity, message: withSuggestion(p), line, ...(own ? {} : { elsewhere: p.concept }) };
    })
    .filter((p): p is ShownProblem => p !== null)
    .sort((a, b) => (a.severity === b.severity ? (a.line ?? Infinity) - (b.line ?? Infinity) : a.severity === 'error' ? -1 : 1));
}

function problemsOf(error: unknown): BusinessProblem[] | null {
  if (!(error instanceof ApiError) || error.status !== 422) return null;
  const details = error.details as { problems?: BusinessProblem[] } | undefined;
  return Array.isArray(details?.problems) ? details!.problems : null;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function YamlDocumentEditor(props: YamlDocumentEditorProps | EmbeddedYamlEditorProps) {
  const { initialText, validate, isOwnProblem, onDirtyChange, 'aria-label': ariaLabel } = props;
  const embedded = props.embedded === true;
  const debounceMs = (props.embedded ? props.debounceMs : undefined) ?? CHECK_DEBOUNCE_MS;
  const [text, setText] = useState(initialText);
  const [baseline, setBaseline] = useState(initialText);
  const [syntax, setSyntax] = useState<ShownProblem | null>(null);
  const [problems, setProblems] = useState<ShownProblem[]>([]);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [reloading, setReloading] = useState(false);
  const checkId = useRef(0);
  // Embedded: the draft was edited here, so a text typed back to the start is checked too (its owner waits for the result)
  const touched = useRef(false);

  const dirty = text !== baseline;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // Leaving the editor (Cancel, Save, unmount) clears the flag.
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const check = useCallback(
    async (value: string) => {
      const id = ++checkId.current;
      setCheckError(null);
      let parsed: unknown;
      try {
        parsed = load(value);
      } catch (error) {
        setSyntax({ severity: 'error', message: `YAML syntax error: ${syntaxErrorMessage(error)}`, line: syntaxErrorLine(error) });
        setProblems([]);
        setChecking(false);
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setSyntax({ severity: 'error', message: 'The document must be a YAML mapping (key: value lines).', line: 1 });
        setProblems([]);
        setChecking(false);
        return;
      }
      setSyntax(null);
      const doc = parsed as Record<string, unknown>;
      setChecking(true);
      try {
        const result = await validate(doc);
        if (id !== checkId.current) return;
        setProblems(showProblems(result.problems, value, doc, isOwnProblem));
      } catch (error) {
        if (id !== checkId.current) return;
        setCheckError(error instanceof Error ? error.message : 'The check failed');
      } finally {
        if (id === checkId.current) setChecking(false);
      }
    },
    [validate, isOwnProblem],
  );

  // Check 400 ms after the last change (not the untouched text).
  useEffect(() => {
    if (embedded ? !touched.current : text === baseline) {
      checkId.current += 1;
      setSyntax(null);
      setProblems([]);
      setChecking(false);
      return undefined;
    }
    const timer = setTimeout(() => void check(text), debounceMs);
    return () => clearTimeout(timer);
  }, [text, baseline, check, embedded, debounceMs]);

  const ownerProblems = props.embedded ? props.problems : null;
  const shown = useMemo(() => {
    if (syntax) return [syntax];
    if (!ownerProblems) return problems;
    let doc: unknown = null;
    try {
      doc = load(text);
    } catch {
      return []; // flagged as a syntax error after the pause
    }
    return showProblems(ownerProblems, text, doc && typeof doc === 'object' ? (doc as Record<string, unknown>) : null, isOwnProblem);
  }, [syntax, problems, ownerProblems, text, isOwnProblem]);
  const errors = shown.filter((p) => p.severity === 'error').length;
  const warnings = shown.length - errors;
  const marks: YamlLineMark[] = shown.filter((p) => p.line !== null).map((p) => ({ line: p.line!, severity: p.severity, message: p.message }));

  const handleChange = (value: string) => {
    setText(value);
    if (!props.embedded) return;
    touched.current = true;
    let parsed: unknown = null;
    try {
      parsed = load(value);
    } catch {
      // Flagged on its line after the pause
    }
    props.onChange(value, parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null);
  };

  const handleSave = async () => {
    if (props.embedded) return;
    let parsed: unknown;
    try {
      parsed = load(text);
    } catch (error) {
      setSyntax({ severity: 'error', message: `YAML syntax error: ${syntaxErrorMessage(error)}`, line: syntaxErrorLine(error) });
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const doc = parsed as Record<string, unknown>;
    setSaving(true);
    setSaveError(null);
    setStale(false);
    try {
      const message = await props.save(doc);
      setBaseline(text);
      onDirtyChange?.(false);
      props.onSaved(message);
    } catch (error) {
      const fromServer = problemsOf(error);
      if (fromServer) setProblems(showProblems(fromServer, text, doc, isOwnProblem));
      else if (error instanceof ApiError && error.status === 409 && (error.details as { reason?: string } | undefined)?.reason !== 'exists') setStale(true);
      else setSaveError(error instanceof Error ? error.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const handleReload = async (keepText: boolean) => {
    if (props.embedded) return;
    setReloading(true);
    try {
      const fresh = await props.reload();
      setBaseline(fresh);
      if (!keepText) setText(fresh);
      setStale(false);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Failed to reload');
    } finally {
      setReloading(false);
    }
  };

  return (
    <Box>
      {props.embedded ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5, minHeight: 24 }}>
          <Typography variant="body2" color="text.secondary" sx={{ flex: '1 1 auto', minWidth: 0 }}>
            {props.note}
          </Typography>
          {errors > 0 && <StatusChip status="failed" label={plural(errors, 'problem')} />}
        </Box>
      ) : (
        <Alert severity="warning" icon={false} sx={{ mb: 1.5, py: 0.5 }} role="status">
          <Typography component="span" variant="body2" sx={{ fontWeight: 600, mr: 1 }}>
            {props.title}
          </Typography>
          <Typography component="span" variant="body2" color="text.secondary">
            {dirty ? 'Unsaved changes · ' : ''}{props.checkNote ?? 'checked against the ontology spec as you type'}
          </Typography>
        </Alert>
      )}

      <YamlCodeEditor value={text} onChange={handleChange} readOnly={props.embedded ? props.readOnly === true : false} marks={marks} markGutter minHeight="240px" maxHeight="56vh" aria-label={ariaLabel} data-testid="yaml-document-editor" />

      <Box aria-live="polite" sx={{ mt: 1.5 }}>
        {checking && (
          <Typography variant="body2" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <CircularProgress size={14} /> Checking...
          </Typography>
        )}
        {checkError && <Alert severity="info">The check could not run ({checkError}). Saving still checks the document.</Alert>}
        {shown.length > 0 && (
          <Alert severity={errors > 0 ? 'error' : 'warning'} data-testid="yaml-problems">
            <AlertTitle sx={{ mb: 0.5 }}>
              {errors > 0 ? plural(errors, 'problem') : plural(warnings, 'warning')}
              {errors > 0 && warnings > 0 ? ` · ${plural(warnings, 'warning')}` : ''}
              {shown.length === 1 && shown[0].line !== null ? ` · line ${shown[0].line}` : ''}
            </AlertTitle>
            <Box component="ul" sx={{ m: 0, pl: shown.length === 1 ? 0 : 2, listStyle: shown.length === 1 ? 'none' : undefined }}>
              {shown.map((p, i) => (
                <Typography key={i} component="li" variant="body2" data-line={p.line ?? undefined} sx={{ overflowWrap: 'anywhere' }}>
                  {shown.length > 1 && p.line !== null ? <strong>Line {p.line}: </strong> : null}
                  {p.severity === 'warning' && errors > 0 ? 'Warning: ' : ''}
                  {p.message}
                  {p.elsewhere ? ` (in ${p.elsewhere})` : ''}
                </Typography>
              ))}
            </Box>
          </Alert>
        )}
        {stale && (
          <Alert
            severity="warning"
            sx={{ mt: 1 }}
            action={
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                <Button color="inherit" size="small" onClick={() => void handleReload(false)} disabled={reloading}>
                  Reload
                </Button>
                <Button color="inherit" size="small" onClick={() => void handleReload(true)} disabled={reloading}>
                  Keep my text
                </Button>
              </Box>
            }
          >
            <AlertTitle>{props.embedded ? null : props.staleTitle ?? 'Someone else changed this concept'}</AlertTitle>
            Reload to see their version, or keep your text and save it over theirs.
          </Alert>
        )}
        {saveError && (
          <Alert severity="error" sx={{ mt: 1 }} onClose={() => setSaveError(null)}>
            {saveError}
          </Alert>
        )}
      </Box>

      {!props.embedded && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mt: 2, flexWrap: { xs: 'wrap', sm: 'nowrap' } }}>
          <Typography variant="body2" color="text.secondary" sx={{ flex: '1 1 auto', minWidth: 0 }}>
            {props.footnote}
          </Typography>
          <Box sx={{ display: 'flex', gap: 1, flex: 'none', ml: 'auto' }}>
            <Button variant="outlined" onClick={props.onCancel} disabled={saving}>
              Cancel
            </Button>
            <Button
              variant="contained"
              onClick={() => void handleSave()}
              disabled={!dirty || errors > 0 || saving || stale}
              startIcon={saving ? <CircularProgress size={16} color="inherit" /> : undefined}
            >
              Save
            </Button>
          </Box>
        </Box>
      )}
    </Box>
  );
}

export default YamlDocumentEditor;
