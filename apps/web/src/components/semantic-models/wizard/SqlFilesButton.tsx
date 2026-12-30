/** "Add SQL files" on a connection's card (#1349): they join the context of the draft, as in the step "Context". */
import { useRef, useState, type ChangeEvent } from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
import { useAddedParts } from '../context/contextDraft';
import { fileState, partName, uploadRefusal } from '../context/contextFileText';
import { removePart, retryUpload, uploadFiles } from '../context/contextUploads';
import { plural } from '../runs/runReport';
import type { DraftSession } from './draftSession';

const isSqlName = (name: string) => name.toLowerCase().endsWith('.sql');

export function SqlFilesButton({ session, connectionName }: { session: DraftSession; connectionName: string }) {
  const { context, files, limits } = session;
  const parts = useAddedParts(context);
  const input = useRef<HTMLInputElement>(null);
  const [refused, setRefused] = useState<string[]>([]);
  /** Files added from this card; the others are only counted. */
  const [keys, setKeys] = useState<ReadonlySet<string>>(new Set());

  const sql = parts.filter((p) => p.kind === 'sql' || (p.kind === 'file' && isSqlName(partName(p))));
  const here = sql.filter((p) => keys.has(p.key));
  const others = sql.length - here.length;

  const add = (picked: File[]) => {
    const said: string[] = [];
    const names = new Set(parts.map(partName));
    const accepted = picked.filter((file) => {
      const reason = isSqlName(file.name)
        ? (uploadRefusal(file, limits) ?? (names.has(file.name) ? `${file.name} was not added: a file with this name is already there.` : null))
        : `${file.name} was not added: choose a .sql file.`;
      if (reason) said.push(reason);
      names.add(file.name);
      return !reason;
    });
    setRefused(said);
    if (accepted.length === 0) return;
    const before = new Set(context.added().map((p) => p.key));
    uploadFiles(context, files, accepted);
    setKeys((known) => new Set([...known, ...context.added().map((p) => p.key).filter((key) => !before.has(key))]));
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }}>
      <input
        ref={input}
        hidden
        multiple
        type="file"
        accept=".sql"
        aria-label={`SQL files to add: ${connectionName}`}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const picked = [...(e.target.files ?? [])];
          // The same file can be picked again
          e.target.value = '';
          add(picked);
        }}
      />
      <Button variant="outlined" startIcon={<AddIcon />} aria-label={`Add SQL files: ${connectionName}`} onClick={() => input.current?.click()} sx={{ minHeight: 44, my: 0.5, alignSelf: { xs: 'stretch', sm: 'flex-start' } }}>
        Add SQL files
      </Button>
      {refused.length > 0 && (
        <Alert severity="error" role="alert" onClose={() => setRefused([])} sx={{ overflowWrap: 'anywhere' }}>
          {refused.map((text) => (
            <Box key={text}>{text}</Box>
          ))}
        </Alert>
      )}
      {here.length > 0 && (
        <Box component="ul" aria-label={`SQL files added: ${connectionName}`} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {here.map((part) => {
            const name = partName(part);
            const state = fileState(part);
            const failed = !state.live && state.status === 'failed';
            return (
              <Box component="li" key={part.key} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minHeight: 44 }}>
                <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Box component="span" sx={{ fontWeight: 600 }}>
                    {name}
                  </Box>
                  <Box component="span" sx={{ color: failed ? 'error.main' : 'text.secondary' }}>
                    {` · ${state.text}`}
                    {!state.live && state.reason ? `. ${state.reason}` : ''}
                  </Box>
                </Typography>
                {part.upload?.phase === 'failed' && part.upload.canRetry && (
                  <Button size="small" aria-label={`Upload ${name} again`} onClick={() => retryUpload(context, files, part)} sx={{ minHeight: 44 }}>
                    Try again
                  </Button>
                )}
                <Button size="small" aria-label={`Remove ${name}`} onClick={() => removePart(context, files, part)} sx={{ minHeight: 44 }}>
                  Remove
                </Button>
              </Box>
            );
          })}
        </Box>
      )}
      {others > 0 && (
        <Typography variant="body2" color="text.secondary">
          {`${plural(others, 'SQL file is', 'SQL files are')} in the context already.`}
        </Typography>
      )}
    </Box>
  );
}
