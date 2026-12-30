/**
 * The files of a generation context (#1337, mocks 02 and 09): the button that
 * adds them, on the heading line, and one row per file with its size, its state
 * and Remove; files can also be dropped on the section. With an `owner`
 * they are uploaded and read by the API; without one (the text of one
 * request) the browser reads them.
 */
import { useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, Typography } from '@mui/material';
import { InsertDriveFileOutlined as FileIcon } from '@mui/icons-material';
import { usePolling } from '../../../hooks/usePolling';
import type { ContextFileOwner } from '../../../services/semanticModelContextFiles';
import type { ContextLimits } from '../../../services/semanticModelSuggestions';
import { CATCHES_UP, ConnectionNotice, StatusChip, useBreakpoint } from '../../../ui';
import { FileDropArea } from '../../common/FileDropArea';
import type { AddedPart, ContextDraft } from './contextDraft';
import { CONTEXT_FILE_EXTENSIONS, readContextFile } from './contextFiles';
import { BROWSER_HINT, UPLOAD_EXTENSIONS, fileSize, fileState, partName, uploadHint, uploadRefusal } from './contextFileText';
import { FOLLOW_MS, followReading, isBeingRead, removePart, retryUpload, uploadFiles } from './contextUploads';
import { RemovePartButton } from './RemovePartButton';

export interface ContextFilesProps {
  draft: ContextDraft;
  owner?: ContextFileOwner;
  /** What the owner takes, when it said so. */
  limits?: ContextLimits;
  /** The context is a saved one: a file added since then says "New" once it is read (mock 09). */
  marksNew?: boolean;
  files: readonly AddedPart[];
  disabled?: boolean;
  /** Files picked before the editor opened; answers each of them once. */
  takePicked?: () => File[];
}

interface Note {
  severity: 'info' | 'error';
  text: string;
  /** Files of which one is too many: the note goes when one of them is removed. */
  names?: string[];
}

export function ContextFiles({ draft, owner, limits, marksNew, files, disabled, takePicked }: ContextFilesProps) {
  const { isPhone } = useBreakpoint();
  const [notes, setNotes] = useState<Note[]>([]);
  const [busy, setBusy] = useState(false);
  const { failing } = usePolling(() => owner && followReading(draft, owner), { active: owner !== undefined && files.some(isBeingRead), intervalMs: FOLLOW_MS });

  const upload = (to: ContextFileOwner, picked: File[]) => {
    const names = new Set(files.map(partName));
    const said: Note[] = [];
    const accepted = picked.filter((file) => {
      const refused = uploadRefusal(file, limits);
      if (refused) said.push({ severity: 'error', text: refused });
      else if (names.has(file.name)) said.push({ severity: 'info', text: `A file named ${file.name} was already added. Remove the one you do not need.`, names: [file.name] });
      names.add(file.name);
      return !refused;
    });
    setNotes(said);
    uploadFiles(draft, to, accepted);
  };

  useEffect(() => {
    const picked = takePicked?.() ?? [];
    if (owner && picked.length > 0) upload(owner, picked);
    // Only when the editor opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const readHere = async (picked: File[]) => {
    setBusy(true);
    setNotes([]);
    const said: Note[] = [];
    for (const file of picked) {
      const read = await readContextFile(file);
      if ('refused' in read) {
        said.push({ severity: 'error', text: read.refused });
        continue;
      }
      const name = draft.addFile(file.name, read.text);
      if (name === null) said.push({ severity: 'info', text: `${file.name} is already added, with the same text.` });
      else if (name !== file.name) said.push({ severity: 'info', text: `A file named ${file.name} is already added, so this one is ${name}. Remove the one you do not need.`, names: [file.name, name] });
    }
    setNotes(said);
    setBusy(false);
  };

  const remove = (part: AddedPart) => {
    setNotes((all) => all.filter((note) => !note.names?.includes(partName(part))));
    return removePart(draft, owner, part);
  };

  return (
    <FileDropArea
      layout="list"
      tapOnly={isPhone}
      title="Your files"
      hint={`${isPhone ? '' : 'You can drop files here. '}${owner ? uploadHint(limits) : BROWSER_HINT}`}
      accept={(owner ? UPLOAD_EXTENSIONS : CONTEXT_FILE_EXTENSIONS).join(',')}
      inputLabel={owner ? 'Files to add' : 'Text files to add'}
      buttonLabel={busy ? 'Reading...' : 'Add files'}
      disabled={disabled || busy}
      onFiles={(picked) => (owner ? upload(owner, picked) : void readHere(picked))}
    >
      {(['error', 'info'] as const).map((severity) => {
        const said = notes.filter((note) => note.severity === severity);
        if (said.length === 0) return null;
        return (
          <Alert key={severity} severity={severity} role={severity === 'error' ? 'alert' : 'status'} onClose={() => setNotes(notes.filter((note) => note.severity !== severity))} sx={{ overflowWrap: 'anywhere', '& .MuiAlert-action': { pt: 0 }, '& .MuiAlert-action .MuiIconButton-root': { width: 44, height: 44 } }}>
            {said.map((note, i) => (
              <Box key={i}>{note.text}</Box>
            ))}
          </Alert>
        );
      })}
      {failing && <ConnectionNotice sx={{ mb: 0 }}>The files are still being read. {CATCHES_UP}</ConnectionNotice>}

      {files.length > 0 && (
        <Box component="ul" aria-label="Added to the context" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          {files.map((part) => (
            <FileRow key={part.key} part={part} marksNew={marksNew} disabled={disabled} onRetry={owner && (() => retryUpload(draft, owner, part))} onRemove={() => remove(part)} />
          ))}
        </Box>
      )}
    </FileDropArea>
  );
}

interface FileRowProps {
  part: AddedPart;
  marksNew?: boolean;
  disabled?: boolean;
  onRetry?: () => void;
  /** Without it the row only shows the file. */
  onRemove?: () => void;
}

/** One file: its size, its state and why it could not be read. */
export function FileRow({ part, marksNew, disabled, onRetry, onRemove }: FileRowProps) {
  const { isPhone } = useBreakpoint();
  const name = partName(part);
  const state = fileState(part);
  const isNew = marksNew && part.isNew && !state.live && state.status === 'completed';
  const canRetry = part.upload?.phase === 'failed' && part.upload.canRetry && onRetry;
  return (
    <Box component="li" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, pl: 2, pr: onRemove ? 0 : 2, py: 0.5 }}>
      <FileIcon aria-hidden sx={{ fontSize: 20, my: 1.5, color: 'text.secondary', flex: 'none' }} />
      <Box sx={{ flex: '1 1 0', minWidth: 0, py: 1.25 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 2, rowGap: 0.5 }}>
          <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <Box component="span" sx={{ fontWeight: 600 }}>
              {name}
            </Box>
            <Box component="span" sx={{ color: 'text.secondary' }}>
              {` · ${fileSize(part)}`}
              {part.addedBy && !part.isNew && !isPhone ? ` · added by ${part.addedBy}` : ''}
            </Box>
          </Typography>
          {state.live ? (
            <Typography variant="body2" color="primary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {state.text}
            </Typography>
          ) : isNew ? (
            <Chip size="small" color="secondary" label="New" />
          ) : (
            <StatusChip status={state.status} label={state.text} />
          )}
        </Box>
        {!state.live && state.reason && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
            {state.reason}
          </Typography>
        )}
        {canRetry && (
          <Button size="small" onClick={onRetry} disabled={disabled} aria-label={`Upload ${name} again`} sx={{ minHeight: 44, ml: -0.5 }}>
            Try again
          </Button>
        )}
      </Box>
      {onRemove && <RemovePartButton name={name} disabled={disabled} onRemove={onRemove} />}
    </Box>
  );
}
