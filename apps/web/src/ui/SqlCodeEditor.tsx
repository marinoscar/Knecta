/**
 * The app's SQL editor (#672): the same CodeMirror as the YAML editor, with
 * line numbers, the theme's colours for keywords, strings, numbers and
 * comments, and optional marks (the line tinted, the token underlined, the
 * message on hover and in the gutter).
 *
 * The colours come from a small tokenizer (`sql/sqlTokens.ts`), so no SQL
 * language package is needed. One editor library in the app: add features
 * here, not a second editor.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Box, alpha, useTheme } from '@mui/material';
import CodeMirror, { type ReactCodeMirrorProps } from '@uiw/react-codemirror';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { sqlTokens } from './sql/sqlTokens';

export interface SqlLineMark {
  /** 1-based line. */
  line: number;
  /** 1-based column of the token to underline; the whole line without it. */
  column?: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface SqlCodeEditorHandle {
  /** Put text at the cursor. False when the editor is not ready: the caller adds it to the value. */
  insert: (text: string) => boolean;
}

export interface SqlCodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  height?: string;
  maxHeight?: string;
  minHeight?: string;
  marks?: SqlLineMark[];
  /** Lines to tint as changed (1-based), for a draft that came from the AI. */
  changedLines?: number[];
  placeholder?: string;
  'aria-label'?: string;
  'data-testid'?: string;
}

const COLOURED = { keyword: 'cm-sql-keyword', string: 'cm-sql-string', number: 'cm-sql-number', comment: 'cm-sql-comment' } as const;
const tokenMarks = Object.fromEntries(Object.entries(COLOURED).map(([kind, cls]) => [kind, Decoration.mark({ class: cls })])) as Record<keyof typeof COLOURED, Decoration>;

function colour(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  // A string or comment can start far above what is shown, so the whole text is read: a query is short
  for (const t of sqlTokens(view.state.doc.toString())) {
    if (t.kind in tokenMarks && t.to > t.from) builder.add(t.from, t.to, tokenMarks[t.kind as keyof typeof COLOURED]);
  }
  return builder.finish();
}

const highlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = colour(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = colour(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const errorLine = Decoration.line({ class: 'cm-sql-line-error' });
const warningLine = Decoration.line({ class: 'cm-sql-line-warning' });
const changedLine = Decoration.line({ class: 'cm-sql-line-changed' });

function lineTints(view: EditorView, marks: SqlLineMark[], changed: number[]): DecorationSet {
  const doc = view.state.doc;
  const byLine = new Map<number, Decoration>();
  for (const line of changed) byLine.set(line, changedLine);
  for (const m of marks) if (m.severity === 'warning' && byLine.get(m.line) !== errorLine) byLine.set(m.line, warningLine);
  for (const m of marks) if (m.severity === 'error') byLine.set(m.line, errorLine);
  const builder = new RangeSetBuilder<Decoration>();
  for (const line of [...byLine.keys()].sort((a, b) => a - b)) {
    if (line >= 1 && line <= doc.lines) builder.add(doc.line(line).from, doc.line(line).from, byLine.get(line)!);
  }
  return builder.finish();
}

function toDiagnostics(view: EditorView, marks: SqlLineMark[]): Diagnostic[] {
  const doc = view.state.doc;
  return marks
    .filter((m) => m.line >= 1 && m.line <= doc.lines)
    .map((m) => {
      const line = doc.line(m.line);
      let from = line.from;
      let to = line.to;
      if (m.column !== undefined && m.column >= 1 && m.column <= line.length) {
        from = line.from + m.column - 1;
        const rest = line.text.slice(m.column - 1);
        to = from + Math.max(1, (/^[\w$."]+/.exec(rest)?.[0] ?? rest.slice(0, 1)).length);
      }
      return { from, to: Math.max(from, to), severity: m.severity, message: m.message };
    });
}

export const SqlCodeEditor = forwardRef<SqlCodeEditorHandle, SqlCodeEditorProps>(function SqlCodeEditor(
  { value, onChange, readOnly = false, height, maxHeight, minHeight, marks, changedLines, placeholder, 'aria-label': ariaLabel, 'data-testid': testId },
  ref,
) {
  const theme = useTheme();
  const viewRef = useRef<EditorView | null>(null);
  const marksRef = useRef<SqlLineMark[]>(marks ?? []);
  marksRef.current = marks ?? [];
  const changedRef = useRef<number[]>(changedLines ?? []);
  changedRef.current = changedLines ?? [];
  const light = theme.palette.mode === 'light';

  useImperativeHandle(
    ref,
    () => ({
      insert: (text: string) => {
        const view = viewRef.current;
        if (!view) return false;
        view.dispatch(view.state.replaceSelection(text));
        view.focus();
        return true;
      },
    }),
    [],
  );

  const extensions = useMemo(() => {
    const list: NonNullable<ReactCodeMirrorProps['extensions']> = [
      highlight,
      EditorView.lineWrapping,
      lintGutter(),
      // Read when the view draws: the marks of the moment, not those of the first render
      EditorView.decorations.of((view) => lineTints(view, marksRef.current, changedRef.current)),
      EditorView.theme({
        // Petrol for keywords, copper for strings, green for numbers, muted for comments; never colour alone
        '.cm-sql-keyword': { color: light ? theme.palette.primary.dark : theme.palette.primary.main, fontWeight: 600 },
        '.cm-sql-string': { color: light ? theme.palette.secondary.dark : theme.palette.secondary.main },
        '.cm-sql-number': { color: theme.palette.success.main },
        '.cm-sql-comment': { color: theme.palette.text.secondary, fontStyle: 'italic' },
        '.cm-sql-line-error': { backgroundColor: alpha(theme.palette.error.main, 0.14), boxShadow: `inset 3px 0 0 ${theme.palette.error.main}` },
        '.cm-sql-line-warning': { backgroundColor: alpha(theme.palette.warning.main, 0.12), boxShadow: `inset 3px 0 0 ${theme.palette.warning.main}` },
        '.cm-sql-line-changed': { backgroundColor: alpha(theme.palette.secondary.main, 0.1), boxShadow: `inset 3px 0 0 ${theme.palette.secondary.main}` },
      }),
    ];
    if (ariaLabel) list.push(EditorView.contentAttributes.of({ 'aria-label': ariaLabel }));
    return list;
  }, [ariaLabel, light, theme.palette]);

  const marksKey = JSON.stringify([marks ?? [], changedLines ?? []]);
  const apply = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    // The dispatch also draws the line tints again
    view.dispatch(setDiagnostics(view.state, toDiagnostics(view, marksRef.current)));
  }, []);
  useEffect(() => {
    apply();
  }, [marksKey, value, apply]);

  return (
    <Box
      data-testid={testId}
      sx={{
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        overflow: 'hidden',
        bgcolor: light ? 'grey.50' : 'grey.900',
        '& .cm-editor': { fontSize: 13 },
        '& .cm-editor.cm-focused': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
      }}
    >
      <CodeMirror
        value={value}
        height={height}
        maxHeight={maxHeight}
        minHeight={minHeight}
        extensions={extensions}
        theme={light ? 'light' : 'dark'}
        readOnly={readOnly}
        editable={!readOnly}
        placeholder={placeholder}
        onChange={onChange}
        // Tab moves on to the next control, as in every other field: a keyboard user is never held in the editor
        indentWithTab={false}
        onCreateEditor={(view) => {
          viewRef.current = view;
          apply();
        }}
        basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: !readOnly, highlightActiveLineGutter: !readOnly }}
      />
    </Box>
  );
});

export default SqlCodeEditor;
