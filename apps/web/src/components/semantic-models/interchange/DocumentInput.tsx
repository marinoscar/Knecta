/**
 * The document of an import: a file that is chosen or dropped, or pasted
 * text, and its format. Used by the import into a model (`ImportModelDialog`)
 * and by the new model from a file (`NewModelFromFileDialog`, #958).
 */
import { useState, type ChangeEvent, type DragEvent } from 'react';
import { Box, Button, FormControl, FormControlLabel, FormLabel, Radio, RadioGroup, TextField, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { UploadFileOutlined as FileIcon } from '@mui/icons-material';
import type { InterchangeFormat } from '../../../services/semanticModelInterchange';

/** The API reads at most 1,000,000 characters (and a 1 MiB body). */
export const MAX_IMPORT_CHARS = 1_000_000;
/** The longest file name the API takes. */
const MAX_FILE_NAME_CHARS = 200;

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}`));
    reader.readAsText(file);
  });
}

function formatOf(fileName: string): InterchangeFormat {
  return /\.json$/i.test(fileName) ? 'json' : 'yaml';
}

export interface ImportDocumentEvents {
  /** The document changes: nothing said about the one before is true any more. */
  onDocument: () => void;
  onFormat: () => void;
  /** Why a file was not taken. */
  onError: (message: string) => void;
  /** The text that is there now, and the name of its file. */
  onText?: (text: string, fileName: string | null) => void;
}

/** The state of `DocumentInput` and `DocumentFormat`. */
export function useImportDocument({ onDocument, onFormat, onError, onText }: ImportDocumentEvents) {
  const [source, setSource] = useState<'file' | 'paste'>('file');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [pasted, setPasted] = useState('');
  const [format, setFormat] = useState<InterchangeFormat>('yaml');

  const pick = async (f: File | undefined) => {
    if (!f) return;
    onDocument();
    const refuse = (message: string) => {
      setFile(null);
      onText?.('', null);
      onError(message);
    };
    if (f.size > MAX_IMPORT_CHARS) {
      refuse(`${f.name} is larger than 1 MB, the most an import reads.`);
      return;
    }
    try {
      const text = await readText(f);
      setFile({ name: f.name, text });
      setFormat(formatOf(f.name));
      onText?.(text, f.name);
    } catch (err) {
      refuse(err instanceof Error ? err.message : `Could not read ${f.name}`);
    }
  };

  return {
    source,
    file,
    pasted,
    format,
    text: source === 'file' ? (file?.text ?? '') : pasted,
    /** For the request: the history of the model names the file (#1164). Empty for pasted text. */
    fileNameForRequest: source === 'file' && file ? { fileName: file.name.slice(0, MAX_FILE_NAME_CHARS) } : {},
    pick,
    changeSource: (next: 'file' | 'paste') => {
      setSource(next);
      onDocument();
      if (next === 'file') onText?.(file?.text ?? '', file?.name ?? null);
      else onText?.(pasted, null);
    },
    paste: (text: string) => {
      setPasted(text);
      onDocument();
      onText?.(text, null);
    },
    changeFormat: (next: InterchangeFormat) => {
      setFormat(next);
      onFormat();
    },
    reset: () => {
      setFile(null);
      setPasted('');
      setSource('file');
      setFormat('yaml');
    },
  };
}

export type ImportDocument = ReturnType<typeof useImportDocument>;

export function DocumentInput({ document: d, disabled = false }: { document: ImportDocument; disabled?: boolean }) {
  const [dragging, setDragging] = useState(false);

  const onFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    void d.pick(f);
  };

  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragging(false);
    if (!disabled) void d.pick(e.dataTransfer.files?.[0]);
  };

  return (
    <>
      <ToggleButtonGroup
        exclusive
        value={d.source}
        onChange={(_e, v: 'file' | 'paste' | null) => {
          if (v) d.changeSource(v);
        }}
        disabled={disabled}
        aria-label="Where the document comes from"
        sx={{ '& .MuiToggleButton-root': { minHeight: 44, px: 2 } }}
      >
        <ToggleButton value="file">Choose a file</ToggleButton>
        <ToggleButton value="paste">Paste text</ToggleButton>
      </ToggleButtonGroup>

      {d.source === 'file' ? (
        <Box
          data-testid="import-drop-zone"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(!disabled);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          sx={{
            border: 1,
            borderStyle: 'dashed',
            borderColor: dragging ? 'primary.main' : 'divider',
            bgcolor: dragging ? 'action.hover' : 'transparent',
            borderRadius: 1,
            p: 2,
            display: 'flex',
            alignItems: 'center',
            gap: 1.5,
            flexWrap: 'wrap',
          }}
        >
          <Button component="label" variant="outlined" startIcon={<FileIcon />} disabled={disabled} sx={{ minHeight: 44 }}>
            Choose file
            <input hidden type="file" accept=".yaml,.yml,.json" onChange={onFileInput} disabled={disabled} aria-label="Ossie document file" />
          </Button>
          <Typography variant="body2" color={d.file ? 'text.primary' : 'text.secondary'} sx={{ overflowWrap: 'anywhere', flex: 1, minWidth: 0 }}>
            {d.file ? d.file.name : 'or drop a .yaml, .yml or .json file here'}
          </Typography>
        </Box>
      ) : (
        <TextField
          label="Ossie document"
          multiline
          minRows={8}
          maxRows={16}
          value={d.pasted}
          onChange={(e) => d.paste(e.target.value)}
          disabled={disabled}
          inputProps={{ spellCheck: false, 'aria-label': 'Ossie document text' }}
          InputProps={{ sx: { fontFamily: 'monospace', fontSize: '0.8125rem' } }}
        />
      )}
    </>
  );
}

export function DocumentFormat({ document: d, disabled = false }: { document: ImportDocument; disabled?: boolean }) {
  return (
    <FormControl disabled={disabled}>
      <FormLabel id="import-format-label">Format</FormLabel>
      <RadioGroup row aria-labelledby="import-format-label" value={d.format} onChange={(e) => d.changeFormat(e.target.value as InterchangeFormat)}>
        <FormControlLabel value="yaml" control={<Radio />} label="YAML" sx={{ minHeight: 44 }} />
        <FormControlLabel value="json" control={<Radio />} label="JSON" sx={{ minHeight: 44 }} />
      </RadioGroup>
    </FormControl>
  );
}
