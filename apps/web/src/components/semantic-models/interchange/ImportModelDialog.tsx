/**
 * "Import" of the semantic model page (SMQ.15, #323): bring in an Ossie
 * 0.1.1 document, safely.
 *
 * The user chooses a file (or drops one, or pastes the text), its format and
 * a mode. "Dry run" sends it with `dryRun: true`: nothing is saved, and the
 * dialog shows what would be added, changed and removed per kind, the
 * warnings (a dataset source not found, a source check that could not run:
 * shown as such, never as passed) and every problem with its pointer. "Apply
 * import" is enabled only after a valid dry run of the same text, format and
 * mode; it sends `If-Match` with the model version the page loaded, so a
 * stale page is refused (409) and offered a reload.
 *
 * #647: when the document names a database or source key the model does not
 * have, the dialog asks which connection of the model each one is. The
 * answers go with the next dry run and with the apply of the same document.
 */
import { useState, type ChangeEvent, type DragEvent } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { UploadFileOutlined as FileIcon } from '@mui/icons-material';
import { ApiError } from '../../../services/api';
import { STALE_VERSION_MESSAGE, isStaleVersion, type ElementKind } from '../../../services/semanticModelElements';
import {
  ELEMENT_KINDS,
  elementLink,
  importSemanticModel,
  sourceCheckSentence,
  type ImportMode,
  type ImportResult,
  type InterchangeFormat,
  type LocatedProblem,
} from '../../../services/semanticModelInterchange';
import { lineOfPointer } from '../../ontologies/business/yamlPointer';
import type { SemanticModelSource } from '../../../types';
import { severalSources } from '../modelSources';
import { ImportSourceStep } from './ImportSourceStep';
import { datasetsPerSource, mergeSources, sourceCheckLines, unmappedSources, type UnmappedSources } from './importSources';
import { ProblemList } from './ProblemList';

export interface ImportModelDialogProps {
  open: boolean;
  modelId: string;
  /** The version the page loaded: sent as `If-Match` when the import is applied. */
  modelVersion: number;
  /** The sources of the model. */
  sources?: readonly SemanticModelSource[];
  onClose: () => void;
  /** After an applied import: reload the model. */
  onImported: (result: ImportResult) => void;
  /** "Reload" of the stale-version message. */
  onReload: () => void;
}

/** The API reads at most 1,000,000 characters (and a 1 MiB body). */
export const MAX_IMPORT_CHARS = 1_000_000;

const KIND_LABEL: Record<ElementKind, string> = {
  dataset: 'Datasets',
  field: 'Fields',
  relationship: 'Relationships',
  metric: 'Metrics',
};

const MAX_KEYS = 50;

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

function plural(n: number, word: string): string {
  return `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
}

function KeyList({ title, keys, color }: { title: string; keys: string[]; color: 'success' | 'info' | 'error' }) {
  if (keys.length === 0) return null;
  return (
    <Box sx={{ mt: 1 }}>
      <Typography variant="caption" color="text.secondary" component="p">
        {`${title} · ${keys.length.toLocaleString('en-US')}`}
      </Typography>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
        {keys.slice(0, MAX_KEYS).map((k) => (
          <Chip key={k} label={k} size="small" color={color} variant="outlined" sx={{ maxWidth: '100%' }} />
        ))}
        {keys.length > MAX_KEYS && <Chip size="small" label={`and ${(keys.length - MAX_KEYS).toLocaleString('en-US')} more`} />}
      </Box>
    </Box>
  );
}

function DiffSummary({ result }: { result: ImportResult }) {
  const { counts, diff } = result;
  if (!counts || !diff) return null;
  return (
    <Box data-testid="import-diff">
      <Table size="small" aria-label="Changes per kind" sx={{ '& th, & td': { px: { xs: 0.75, sm: 2 } } }}>
        <TableHead>
          <TableRow>
            <TableCell>Kind</TableCell>
            <TableCell align="right">Added</TableCell>
            <TableCell align="right">Changed</TableCell>
            <TableCell align="right">Removed</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {ELEMENT_KINDS.map((k) => (
            <TableRow key={k}>
              <TableCell component="th" scope="row">
                {KIND_LABEL[k]}
              </TableCell>
              <TableCell align="right">{counts[k].added.toLocaleString('en-US')}</TableCell>
              <TableCell align="right">{counts[k].changed.toLocaleString('en-US')}</TableCell>
              <TableCell align="right">{counts[k].removed.toLocaleString('en-US')}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {ELEMENT_KINDS.filter((k) => diff[k].added.length + diff[k].changed.length + diff[k].removed.length > 0).map((k) => (
        <Box key={k} sx={{ mt: 1.5 }}>
          <Typography variant="subtitle2" component="h4">
            {KIND_LABEL[k]}
          </Typography>
          <KeyList title="Added" keys={diff[k].added} color="success" />
          <KeyList title="Changed" keys={diff[k].changed} color="info" />
          <KeyList title="Removed" keys={diff[k].removed} color="error" />
        </Box>
      ))}
    </Box>
  );
}

export function ImportModelDialog({ open, modelId, modelVersion, sources: modelSources = [], onClose, onImported, onReload }: ImportModelDialogProps) {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const [source, setSource] = useState<'file' | 'paste'>('file');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [pasted, setPasted] = useState('');
  const [format, setFormat] = useState<InterchangeFormat>('yaml');
  const [mode, setMode] = useState<ImportMode>('merge');
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [refused, setRefused] = useState<LocatedProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState<'dry' | 'apply' | null>(null);
  const [dragging, setDragging] = useState(false);
  /** #647: sources of this document the model does not have, and the connection chosen for each. */
  const [unmapped, setUnmapped] = useState<UnmappedSources | null>(null);
  const [sourceMap, setSourceMap] = useState<Record<string, string>>({});

  const text = source === 'file' ? (file?.text ?? '') : pasted;

  /** Any change of input: the dry run no longer describes it. */
  const invalidate = () => {
    setPreview(null);
    setRefused([]);
    setError(null);
    setStale(false);
  };

  /** Another document: its sources are other ones. */
  const changeDocument = () => {
    invalidate();
    setUnmapped(null);
    setSourceMap({});
  };

  /** Clear everything and close. */
  const finish = () => {
    setFile(null);
    setPasted('');
    setSource('file');
    setFormat('yaml');
    setMode('merge');
    setDragging(false);
    changeDocument();
    onClose();
  };

  const close = () => {
    if (!busy) finish();
  };

  const pick = async (f: File | undefined) => {
    if (!f) return;
    changeDocument();
    if (f.size > MAX_IMPORT_CHARS) {
      setFile(null);
      setError(`${f.name} is larger than 1 MB, the most an import reads.`);
      return;
    }
    try {
      setFile({ name: f.name, text: await readText(f) });
      setFormat(formatOf(f.name));
    } catch (err) {
      setFile(null);
      setError(err instanceof Error ? err.message : `Could not read ${f.name}`);
    }
  };

  const onFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    void pick(f);
  };

  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragging(false);
    void pick(e.dataTransfer.files?.[0]);
  };

  const run = async (dryRun: boolean) => {
    if (!text.trim()) return;
    if (text.length > MAX_IMPORT_CHARS) {
      setError('The document is longer than 1,000,000 characters, the most an import reads.');
      return;
    }
    setBusy(dryRun ? 'dry' : 'apply');
    setError(null);
    setRefused([]);
    setStale(false);
    try {
      const result = await importSemanticModel(modelId, { document: text, format, mode, dryRun, ...(Object.keys(sourceMap).length > 0 ? { sourceMap } : {}) }, dryRun ? undefined : modelVersion);
      if (dryRun) {
        setPreview(result);
      } else {
        setBusy(null);
        finish();
        onImported(result);
        return;
      }
    } catch (err) {
      const asked = modelSources.length > 0 ? unmappedSources(err, text, format) : null;
      if (isStaleVersion(err)) {
        setStale(true);
      } else if (asked) {
        setPreview(null);
        setUnmapped((before) => mergeSources(before, asked));
        // An answer that did not place them is asked for again: the model may have lost that connection
        const again = new Set(asked.sources.map((s) => s.name));
        setSourceMap((map) => Object.fromEntries(Object.entries(map).filter(([name]) => !again.has(name))));
      } else {
        const details = err instanceof ApiError ? (err.details as { problems?: LocatedProblem[] } | undefined) : undefined;
        if (Array.isArray(details?.problems)) setRefused(details!.problems);
        setPreview(null);
        setError(err instanceof Error ? err.message : 'The import failed');
      }
    }
    setBusy(null);
  };

  const lineFor = (p: LocatedProblem): number | null =>
    format === 'yaml' && p.document !== 'result' && text ? lineOfPointer(text, p.pointer) : null;
  // Jump only to elements the model has now: not to one the import would add.
  const linkFor = (p: LocatedProblem): string | null => {
    if (!p.element || !preview?.diff) return null;
    return preview.diff[p.element.kind].added.includes(p.element.key) ? null : elementLink(modelId, p.element);
  };

  const problems = preview ? preview.problems : refused;
  const removals = preview?.counts?.total.removed ?? 0;
  const canApply = !!preview && preview.valid && preview.documentChanged && !busy;
  const several = severalSources(modelSources);
  const sources = preview ? sourceCheckSentence(preview.sources, several) : null;
  const checkLines = preview && several ? sourceCheckLines(preview.sources, preview.sourceMapping, modelSources) : [];
  const perSource = preview?.sourceMapping && several ? datasetsPerSource(preview.sourceMapping, modelSources) : [];
  /** A source of the document still without a connection. */
  const toChoose = unmapped?.sources.some((s) => !sourceMap[s.name]) ?? false;

  return (
    <Dialog open={open} onClose={close} fullScreen={fullScreen} maxWidth="md" fullWidth aria-labelledby="import-model-title">
      <DialogTitle id="import-model-title">Import an Ossie document</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Typography variant="body2" color="text.secondary">
          An Ossie 0.1.1 semantic model, as YAML or JSON. A dry run shows what would change; nothing is saved until you apply it. Imported
          elements need review again.
        </Typography>

        <ToggleButtonGroup
          exclusive
          value={source}
          onChange={(_e, v: 'file' | 'paste' | null) => {
            if (!v) return;
            setSource(v);
            changeDocument();
          }}
          aria-label="Where the document comes from"
          sx={{ '& .MuiToggleButton-root': { minHeight: 44, px: 2 } }}
        >
          <ToggleButton value="file">Choose a file</ToggleButton>
          <ToggleButton value="paste">Paste text</ToggleButton>
        </ToggleButtonGroup>

        {source === 'file' ? (
          <Box
            data-testid="import-drop-zone"
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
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
            <Button component="label" variant="outlined" startIcon={<FileIcon />} sx={{ minHeight: 44 }}>
              Choose file
              <input hidden type="file" accept=".yaml,.yml,.json" onChange={onFileInput} aria-label="Ossie document file" />
            </Button>
            <Typography variant="body2" color={file ? 'text.primary' : 'text.secondary'} sx={{ overflowWrap: 'anywhere', flex: 1, minWidth: 0 }}>
              {file ? file.name : 'or drop a .yaml, .yml or .json file here'}
            </Typography>
          </Box>
        ) : (
          <TextField
            label="Ossie document"
            multiline
            minRows={8}
            maxRows={16}
            value={pasted}
            onChange={(e) => {
              setPasted(e.target.value);
              changeDocument();
            }}
            inputProps={{ spellCheck: false, 'aria-label': 'Ossie document text' }}
            InputProps={{ sx: { fontFamily: 'monospace', fontSize: '0.8125rem' } }}
          />
        )}

        <Box sx={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>
          <FormControl>
            <FormLabel id="import-format-label">Format</FormLabel>
            <RadioGroup
              row
              aria-labelledby="import-format-label"
              value={format}
              onChange={(e) => {
                setFormat(e.target.value as InterchangeFormat);
                invalidate();
              }}
            >
              <FormControlLabel value="yaml" control={<Radio />} label="YAML" sx={{ minHeight: 44 }} />
              <FormControlLabel value="json" control={<Radio />} label="JSON" sx={{ minHeight: 44 }} />
            </RadioGroup>
          </FormControl>
          <FormControl>
            <FormLabel id="import-mode-label">Mode</FormLabel>
            <RadioGroup
              aria-labelledby="import-mode-label"
              value={mode}
              onChange={(e) => {
                setMode(e.target.value as ImportMode);
                invalidate();
              }}
            >
              <FormControlLabel
                value="merge"
                control={<Radio />}
                sx={{ minHeight: 44 }}
                label="Merge: add and update elements by name. Merge never removes an element."
              />
              <FormControlLabel
                value="replace"
                control={<Radio />}
                sx={{ minHeight: 44 }}
                label="Replace: the document becomes the model. Elements it does not have are removed."
              />
            </RadioGroup>
          </FormControl>
        </Box>

        {stale && (
          <Alert
            severity="warning"
            action={
              <Button
                color="inherit"
                size="small"
                sx={{ minHeight: 44 }}
                onClick={() => {
                  setStale(false);
                  onReload();
                  close();
                }}
              >
                Reload
              </Button>
            }
          >
            {STALE_VERSION_MESSAGE}
          </Alert>
        )}
        {error && <Alert severity="error">{error}</Alert>}

        {unmapped && (
          <ImportSourceStep
            unmapped={unmapped}
            sources={modelSources}
            chosen={sourceMap}
            onChoose={(name, key) => {
              setSourceMap((map) => ({ ...map, [name]: key }));
              invalidate();
            }}
            disabled={!!busy}
          />
        )}

        {preview && (
          <Box data-testid="import-preview" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            {!preview.valid ? (
              <Alert severity="error">The document has errors: fix them and run the dry run again. Nothing was saved.</Alert>
            ) : !preview.documentChanged ? (
              <Alert severity="info">The document matches the model: importing it would change nothing.</Alert>
            ) : (
              <Alert severity={removals > 0 ? 'warning' : 'info'}>
                <AlertTitle>Dry run · nothing is saved yet</AlertTitle>
                {`${plural(preview.counts?.total.added ?? 0, 'element')} added, ${(preview.counts?.total.changed ?? 0).toLocaleString('en-US')} changed, ${removals.toLocaleString('en-US')} removed`}
                {preview.modelChanged ? '; model properties change too.' : '.'}
              </Alert>
            )}
            {perSource.length > 0 && (
              <Box component="section" aria-label="Datasets per connection">
                <Typography variant="subtitle2" component="h4">
                  Datasets per connection
                </Typography>
                <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                  {perSource.map((s) => (
                    <Typography key={s.key} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                      {s.label}: {plural(s.count, 'dataset')}
                    </Typography>
                  ))}
                </Box>
              </Box>
            )}
            <DiffSummary result={preview} />
            {sources && (
              <Alert severity={sources.severity} data-testid="import-source-check">
                {sources.text}
                {checkLines.length > 0 && (
                  <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2 }}>
                    {checkLines.map((line) => (
                      <Box component="li" key={line.key} sx={{ overflowWrap: 'anywhere' }}>
                        <strong>{line.label}</strong>
                        {line.notes.map((note) => (
                          <Box key={note}>{note}</Box>
                        ))}
                      </Box>
                    ))}
                  </Box>
                )}
              </Alert>
            )}
            {preview.warnings.length > 0 && (
              <Alert severity="warning">
                <AlertTitle>{plural(preview.warnings.length, 'warning')}</AlertTitle>
                <ProblemList problems={preview.warnings} lineFor={lineFor} linkFor={linkFor} onNavigate={close} aria-label="Import warnings" />
              </Alert>
            )}
            {preview.fixedIssues.length > 0 && (
              <Alert severity="info">
                <AlertTitle>Fixed automatically on import</AlertTitle>
                <Box component="ul" sx={{ m: 0, pl: 2 }}>
                  {preview.fixedIssues.map((f, i) => (
                    <Typography key={i} component="li" variant="body2">
                      {f}
                    </Typography>
                  ))}
                </Box>
              </Alert>
            )}
          </Box>
        )}
        {problems.length > 0 && (
          <Alert severity="error">
            <AlertTitle>{plural(problems.length, 'problem')}</AlertTitle>
            <ProblemList problems={problems} lineFor={lineFor} linkFor={linkFor} onNavigate={close} aria-label="Import problems" />
          </Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Button onClick={close} disabled={!!busy} sx={{ minHeight: 44 }}>
          Cancel
        </Button>
        <Button
          variant="outlined"
          onClick={() => void run(true)}
          disabled={!text.trim() || !!busy || toChoose}
          startIcon={busy === 'dry' ? <CircularProgress size={16} /> : undefined}
          sx={{ minHeight: 44 }}
        >
          Dry run
        </Button>
        <Button
          variant="contained"
          color={mode === 'replace' && removals > 0 ? 'warning' : 'primary'}
          onClick={() => void run(false)}
          disabled={!canApply}
          startIcon={busy === 'apply' ? <CircularProgress size={16} color="inherit" /> : undefined}
          sx={{ minHeight: 44 }}
        >
          Apply import
        </Button>
      </DialogActions>
    </Dialog>
  );
}
