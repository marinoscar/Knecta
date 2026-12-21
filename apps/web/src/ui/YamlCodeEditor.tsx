/**
 * The app's YAML editor: CodeMirror with YAML highlighting, the theme's light
 * or dark mode, and optional line marks (an error or warning in the gutter,
 * the line tinted, the message on hover). Used by the semantic model editor,
 * the concept YAML view and editor and the concept mapping (BO.11).
 *
 * One editor library in the app: add features here, not a second editor.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Box, alpha, useTheme } from '@mui/material';
import CodeMirror, { type ReactCodeMirrorProps } from '@uiw/react-codemirror';
import { yaml } from '@codemirror/lang-yaml';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';

export interface YamlLineMark {
  /** 1-based line. */
  line: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface YamlCodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  /** Read-only (default) or editable. */
  readOnly?: boolean;
  height?: string;
  maxHeight?: string;
  minHeight?: string;
  /** Lines to flag in the gutter. */
  marks?: YamlLineMark[];
  /** Accessible name of the editor. */
  'aria-label'?: string;
  'data-testid'?: string;
  /** Show the gutter of line marks even with no marks (an editor that is being checked). */
  markGutter?: boolean;
}

function toDiagnostics(view: EditorView, marks: YamlLineMark[]): Diagnostic[] {
  const doc = view.state.doc;
  return marks
    .filter((m) => m.line >= 1 && m.line <= doc.lines)
    .map((m) => {
      const line = doc.line(m.line);
      return { from: line.from, to: Math.max(line.from, line.to), severity: m.severity, message: m.message };
    });
}

export function YamlCodeEditor({
  value,
  onChange,
  readOnly = true,
  height,
  maxHeight,
  minHeight,
  marks,
  markGutter = false,
  'aria-label': ariaLabel,
  'data-testid': testId,
}: YamlCodeEditorProps) {
  const theme = useTheme();
  const viewRef = useRef<EditorView | null>(null);
  const marksRef = useRef<YamlLineMark[]>(marks ?? []);
  marksRef.current = marks ?? [];

  const extensions = useMemo(() => {
    const list: NonNullable<ReactCodeMirrorProps['extensions']> = [yaml(), EditorView.lineWrapping];
    if (markGutter || marks !== undefined) list.push(lintGutter());
    if (ariaLabel) list.push(EditorView.contentAttributes.of({ 'aria-label': ariaLabel }));
    // A flagged line is tinted, as in the design (the gutter alone is easy to miss).
    list.push(
      EditorView.theme({
        '.cm-lintRange-error': { backgroundImage: 'none', backgroundColor: alpha(theme.palette.error.main, 0.18) },
        '.cm-lintRange-warning': { backgroundImage: 'none', backgroundColor: alpha(theme.palette.warning.main, 0.16) },
      }),
    );
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markGutter, marks !== undefined, ariaLabel, theme.palette.error.main, theme.palette.warning.main]);

  const apply = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch(setDiagnostics(view.state, toDiagnostics(view, marksRef.current)));
  }, []);

  useEffect(() => {
    apply();
  }, [marks, value, apply]);

  return (
    <Box
      data-testid={testId}
      sx={{
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        overflow: 'hidden',
        bgcolor: theme.palette.mode === 'dark' ? 'grey.900' : 'grey.50',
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
        theme={theme.palette.mode === 'dark' ? 'dark' : 'light'}
        readOnly={readOnly}
        editable={!readOnly}
        onChange={onChange}
        onCreateEditor={(view) => {
          viewRef.current = view;
          apply();
        }}
        basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: !readOnly, highlightActiveLineGutter: !readOnly }}
      />
    </Box>
  );
}

export default YamlCodeEditor;
