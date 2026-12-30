/**
 * The one editor of a generation context (#643): the wizard's step 2, the
 * model's Context dialog and the context of one request use it. It has the
 * notes a person writes and the files (`ContextFiles`), which are uploaded to
 * the `owner` or, without one, read in the browser (#1337).
 *
 * A box is a plain, uncontrolled text area over a `ContextDraft`: a key
 * stroke renders nothing, so it stays usable with a megabyte of text.
 */
import { forwardRef, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { flushSync } from 'react-dom';
import { Alert, Box, Button, Chip, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { ContextFileOwner } from '../../../services/semanticModelContextFiles';
import type { ContextLimits } from '../../../services/semanticModelSuggestions';
import { useAddedParts, type AddedPart, type ContextDraft } from './contextDraft';
import { ContextFiles } from './ContextFiles';
import { partName } from './contextFileText';
import { ContextPreview } from './ContextPreview';
import { RemovePartButton } from './RemovePartButton';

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
  /** Keeps and reads the files. Without one the browser reads them, text files only. */
  owner?: ContextFileOwner;
  /** What the owner takes, when it said so. */
  limits?: ContextLimits;
  /** The context is a saved one that is edited: files added to it are marked as new. */
  marksNew?: boolean;
  /** Accessible name of the text box. */
  label: string;
  autoFocus?: boolean;
  disabled?: boolean;
  /** Tallest the box grows before it scrolls (CSS length). */
  maxHeight?: string;
  /** Files picked before the editor opened (`ContextFiles`). */
  takePicked?: () => File[];
}

export function GenerationContextEditor({ draft, owner, limits, marksNew, label, autoFocus, disabled, maxHeight = '70vh', takePicked }: GenerationContextEditorProps) {
  const added = useAddedParts(draft);
  const box = useRef<HTMLTextAreaElement>(null);
  const [initialText] = useState(draft.text);
  /** The text shown by Preview, taken when it is opened; null while writing. */
  const [preview, setPreview] = useState<string | null>(null);
  const [outlineThere, setOutlineThere] = useState(false);
  const texts = added.filter((p) => p.kind === 'text');
  const files = added.filter((p) => p.kind !== 'text');

  // Another draft (a reset) brings another text
  useEffect(() => {
    if (box.current && box.current.value !== draft.text()) box.current.value = draft.text();
    setPreview((p) => (p === null ? null : draft.text()));
  }, [draft]);

  const insertOutline = () => {
    const outline = missingOutline(draft.text());
    if (!outline) {
      setOutlineThere(true);
      return;
    }
    // The box must be on the page to take the text
    flushSync(() => {
      setPreview(null);
      setOutlineThere(false);
    });
    if (!box.current) return;
    appendText(box.current, outline);
    draft.setText(box.current.value);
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

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5, minWidth: 0 }}>
      <Box component="section" aria-label="Your notes" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
        <Typography component="h3" variant="overline" color="text.secondary" sx={{ mb: -1 }}>
          Your notes
        </Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Box role="group" aria-label="Write or preview" sx={{ display: 'flex', gap: 1, mr: 'auto' }}>
            {mode('Write', preview === null, () => setPreview(null))}
            {mode('Preview', preview !== null, () => setPreview(draft.text()))}
          </Box>
          <Button variant="outlined" disabled={disabled} onClick={insertOutline} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
            Insert outline
          </Button>
        </Box>

        {/* Kept while previewing, with its undo history and its place */}
        <NoteBox
          ref={box}
          label={label}
          initial={initialText}
          onText={draft.setText}
          autoFocus={autoFocus}
          disabled={disabled}
          hidden={preview !== null}
          placeholder="Write in plain text or Markdown: what the business calls things, how the connections relate, what to ignore."
          minHeight={280}
          maxHeight={maxHeight}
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
        {outlineThere && (
          <Alert severity="info" role="status" onClose={() => setOutlineThere(false)}>
            The text already has the headings of the outline.
          </Alert>
        )}
        {texts.map((part) => (
          <OtherText key={`${draft.id}-${part.key}`} part={part} disabled={disabled} maxHeight={maxHeight} onText={(text) => draft.setPartText(part.key, text)} onRemove={() => draft.remove(part.key)} />
        ))}
      </Box>

      <ContextFiles key={draft.id} draft={draft} owner={owner} limits={limits} marksNew={marksNew} files={files} disabled={disabled} takePicked={takePicked} />
    </Box>
  );
}

interface NoteBoxProps {
  label: string;
  initial: string;
  onText: (text: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  placeholder?: string;
  minHeight: number;
  maxHeight: string;
}

const NoteBox = forwardRef<HTMLTextAreaElement, NoteBoxProps>(function NoteBox({ label, initial, onText, autoFocus, disabled, hidden, placeholder, minHeight, maxHeight }, ref) {
  return (
    <Box
      component="textarea"
      ref={ref}
      aria-label={label}
      defaultValue={initial}
      onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onText(e.target.value)}
      autoFocus={autoFocus}
      disabled={disabled}
      spellCheck={false}
      placeholder={placeholder}
      sx={{
        display: hidden ? 'none' : 'block',
        boxSizing: 'border-box',
        width: '100%',
        minHeight,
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
  );
});

/** A further typed text of the context, such as one that another client added. */
function OtherText({ part, disabled, maxHeight, onText, onRemove }: { part: AddedPart; disabled?: boolean; maxHeight: string; onText: (text: string) => void; onRemove: () => void }) {
  const name = partName(part);
  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography variant="body2" sx={{ flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' }}>
          <Box component="span" sx={{ fontWeight: 600 }}>
            {name}
          </Box>
          {part.addedBy && (
            <Box component="span" sx={{ color: 'text.secondary' }}>
              {` · added by ${part.addedBy}`}
            </Box>
          )}
        </Typography>
        <RemovePartButton name={name} disabled={disabled} onRemove={onRemove} />
      </Box>
      <NoteBox label={name} initial={part.text} onText={onText} disabled={disabled} minHeight={96} maxHeight={maxHeight} />
    </Box>
  );
}
