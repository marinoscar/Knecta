/**
 * The one editor of a generation context (#643): the wizard's step 2, the
 * model's Context dialog and the context of one request use it.
 *
 * The box is a plain, uncontrolled text area over a `ContextDraft`: a key
 * stroke renders nothing, so it stays usable with a megabyte of text.
 */
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { flushSync } from 'react-dom';
import { Alert, Box, Button, Chip, IconButton, Tooltip, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Add as AddIcon, Close as CloseIcon } from '@mui/icons-material';
import { useAddedParts, type AddedPart, type ContextDraft } from './contextDraft';
import { CONTEXT_FILE_EXTENSIONS, readContextFile } from './contextFiles';
import { ContextPreview } from './ContextPreview';

export const CONTEXT_OUTLINE = ['Business', 'How the connections relate', 'Rules', 'Ignore'];

/** The headings the text does not have yet, ready to go at its end; empty when it has them all. */
export function missingOutline(text: string): string {
  const missing = CONTEXT_OUTLINE.filter((title) => !new RegExp(`^#{1,6}[ \\t]+${title}[ \\t]*$`, 'im').test(text));
  if (missing.length === 0) return '';
  const gap = !/\S/.test(text) || text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  return `${gap}${missing.map((title) => `# ${title}\n`).join('\n')}`;
}

/** Inserts at the end as typing does, so that undo takes it back; browsers without the command set the text. */
function appendText(box: HTMLTextAreaElement, text: string) {
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return;
  box.setRangeText(text, box.value.length, box.value.length, 'end');
}

export interface GenerationContextEditorProps {
  draft: ContextDraft;
  /** Accessible name of the text box. */
  label: string;
  autoFocus?: boolean;
  disabled?: boolean;
  /** Tallest the box grows before it scrolls (CSS length). */
  maxHeight?: string;
}

export function GenerationContextEditor({ draft, label, autoFocus, disabled, maxHeight = '70vh' }: GenerationContextEditorProps) {
  const added = useAddedParts(draft);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [initialText] = useState(draft.text);
  /** The text shown by Preview, taken when it is opened; null while writing. */
  const [preview, setPreview] = useState<string | null>(null);
  const [notes, setNotes] = useState<{ severity: 'info' | 'error'; text: string }[]>([]);
  const [reading, setReading] = useState(false);

  // Another draft (a reset) brings another text
  useEffect(() => {
    if (box.current && box.current.value !== draft.text()) box.current.value = draft.text();
    setPreview((p) => (p === null ? null : draft.text()));
  }, [draft]);

  const insertOutline = () => {
    const outline = missingOutline(draft.text());
    if (!outline) {
      setNotes([{ severity: 'info', text: 'The text already has the headings of the outline.' }]);
      return;
    }
    // The box must be on the page to take the text
    flushSync(() => {
      setPreview(null);
      setNotes([]);
    });
    if (!box.current) return;
    appendText(box.current, outline);
    draft.setText(box.current.value);
  };

  const addFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    // The same file can be picked again after it was removed
    e.target.value = '';
    if (files.length === 0) return;
    setReading(true);
    setNotes([]);
    const said: typeof notes = [];
    for (const file of files) {
      const read = await readContextFile(file);
      if ('refused' in read) {
        said.push({ severity: 'error', text: read.refused });
        continue;
      }
      const name = draft.addFile(file.name, read.text);
      if (name === null) said.push({ severity: 'info', text: `${file.name} is already added, with the same text.` });
      else if (name !== file.name) said.push({ severity: 'info', text: `A file named ${file.name} is already added, so this one is ${name}. Remove the one you do not need.` });
    }
    setNotes(said);
    setReading(false);
  };

  const mode = (name: 'Write' | 'Preview', on: boolean, open: () => void) => (
    <Chip
      component="button"
      type="button"
      clickable
      label={name}
      aria-pressed={on}
      onClick={open}
      color={on ? 'primary' : 'default'}
      variant="outlined"
      sx={{ height: 44, borderRadius: 22, px: 0.5, typography: 'body2', color: 'text.primary', bgcolor: (t) => (on ? alpha(t.palette.primary.main, 0.16) : 'transparent') }}
    />
  );
  const errors = notes.filter((note) => note.severity === 'error');
  const infos = notes.filter((note) => note.severity === 'info');

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <Box role="group" aria-label="Write or preview" sx={{ display: 'flex', gap: 1, mr: 'auto' }}>
          {mode('Write', preview === null, () => setPreview(null))}
          {mode('Preview', preview !== null, () => setPreview(draft.text()))}
        </Box>
        <Box sx={{ display: 'flex', gap: 1, width: { xs: '100%', sm: 'auto' }, '& > button': { flex: { xs: '1 1 0', sm: 'none' }, whiteSpace: 'nowrap' } }}>
          <Button variant="outlined" startIcon={<AddIcon />} disabled={disabled || reading} onClick={() => picker.current?.click()} sx={{ minHeight: 44 }}>
            {reading ? 'Reading...' : 'Add text file'}
          </Button>
          <input ref={picker} type="file" multiple hidden accept={CONTEXT_FILE_EXTENSIONS.join(',')} aria-label="Text files to add" onChange={(e) => void addFiles(e)} />
          <Button variant="outlined" disabled={disabled} onClick={insertOutline} sx={{ minHeight: 44 }}>
            Insert outline
          </Button>
        </Box>
      </Box>

      {/* Kept while previewing, with its undo history and its place */}
      <Box
        component="textarea"
        ref={box}
        aria-label={label}
        defaultValue={initialText}
        onChange={(e: ChangeEvent<HTMLTextAreaElement>) => draft.setText(e.target.value)}
        autoFocus={autoFocus}
        disabled={disabled}
        spellCheck={false}
        placeholder="Write in plain text or Markdown: what the business calls things, how the connections relate, what to ignore."
        sx={{
          display: preview === null ? 'block' : 'none',
          boxSizing: 'border-box',
          width: '100%',
          minHeight: 280,
          maxHeight,
          // Grows with the text where the browser can; elsewhere the corner is dragged
          'field-sizing': 'content',
          resize: 'vertical',
          p: 2,
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          bgcolor: 'background.default',
          color: 'text.primary',
          fontFamily: 'monospace',
          // Under 16 px a phone zooms into the box
          fontSize: { xs: 16, sm: 14 },
          lineHeight: 1.6,
          '&::placeholder': { color: 'text.secondary', opacity: 1 },
          '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: -1 },
        }}
      />
      {preview !== null && (
        <Box
          role="region"
          aria-label="Preview of the context"
          tabIndex={0}
          sx={{ minHeight: 280, maxHeight, overflowY: 'auto', p: 2, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.default' }}
        >
          <ContextPreview key={draft.id} text={preview} />
        </Box>
      )}

      {errors.length > 0 && (
        <Alert severity="error" role="alert" onClose={() => setNotes(infos)} sx={{ overflowWrap: 'anywhere' }}>
          {errors.map((note) => (
            <Box key={note.text}>{note.text}</Box>
          ))}
        </Alert>
      )}
      {infos.length > 0 && (
        <Alert severity="info" role="status" onClose={() => setNotes(errors)} sx={{ overflowWrap: 'anywhere' }}>
          {infos.map((note) => (
            <Box key={note.text}>{note.text}</Box>
          ))}
        </Alert>
      )}

      {added.length > 0 && (
        <Box>
          <Typography component="h3" variant="overline" color="text.secondary">
            {added.every((p) => p.kind === 'file') ? 'Added files' : 'Added files and texts'}
          </Typography>
          <Box component="ul" aria-label="Added to the context" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
            {added.map((part) => (
              <AddedRow key={part.key} part={part} disabled={disabled} onRemove={() => draft.remove(part.key)} />
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
}

function AddedRow({ part, disabled, onRemove }: { part: AddedPart; disabled?: boolean; onRemove: () => void }) {
  // A text another client added may have no name
  const name = part.title || (part.kind === 'file' ? 'File without a name' : 'Another text');
  return (
    <Box component="li" sx={{ display: 'flex', alignItems: 'center', border: 1, borderColor: 'divider', borderRadius: 1, pl: 2, py: 0.5 }}>
      <Typography variant="body2" sx={{ flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' }}>
        {name}
        <Box component="span" sx={{ color: 'text.secondary' }}>
          {` · ${part.words.toLocaleString('en-US')} ${part.words === 1 ? 'word' : 'words'}`}
          {part.addedBy ? ` · added by ${part.addedBy}` : ''}
        </Box>
      </Typography>
      <Tooltip title="Remove">
        <span>
          <IconButton aria-label={`Remove ${name}`} disabled={disabled} onClick={onRemove} sx={{ width: 44, height: 44 }}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
    </Box>
  );
}
