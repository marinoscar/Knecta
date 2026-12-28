/**
 * "Import business model" (BO.11): whole-document changes to the business
 * ontology. The user picks an Ossie ontology file (and optionally a mapping
 * file) and a mode; "Check" runs the import as a dry run and shows the
 * concepts it would add, change and remove, and every problem, before
 * anything is written. "Import" is enabled only after a dry run without
 * errors for the same files and mode.
 */
import { useEffect, useState, type ChangeEvent } from 'react';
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
  FormControlLabel,
  Radio,
  RadioGroup,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { UploadFileOutlined as FileIcon } from '@mui/icons-material';
import { ApiError } from '../../../services/api';
import { importBusiness, type BusinessProblem, type ImportResult } from '../../../services/businessOntology';
import { MAX_IMPORT_BYTES, tooLargeText } from '../fileRules';

export interface ImportBusinessDialogProps {
  open: boolean;
  ontologyId: string;
  onClose: () => void;
  onImported: (result: ImportResult) => void;
  /** A file chosen elsewhere ("New ontology"): read, then checked in Merge by itself. */
  initialFile?: File | null;
}

interface PickedFile {
  name: string;
  text: string;
}

/** Biggest document accepted (the API's body limit is larger; this keeps the page responsive). */
export { MAX_IMPORT_BYTES };

/** A file's text (FileReader: works where `Blob.text` does not). */
function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}`));
    reader.readAsText(file);
  });
}

function NameList({ title, names, color }: { title: string; names: string[]; color: 'success' | 'info' | 'error' }) {
  return (
    <Box sx={{ mt: 1.5 }}>
      <Typography variant="subtitle2" component="h3">
        {title} · {names.length}
      </Typography>
      {names.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          None
        </Typography>
      ) : (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5, maxHeight: 140, overflowY: 'auto' }}>
          {names.map((n) => (
            <Chip key={n} label={n} size="small" color={color} variant="outlined" />
          ))}
        </Box>
      )}
    </Box>
  );
}

function FilePicker({ label, file, onPick, accept }: { label: string; file: PickedFile | null; onPick: (f: PickedFile | null, error?: string) => void; accept: string }) {
  const handle = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > MAX_IMPORT_BYTES) {
      onPick(null, tooLargeText(f.name));
      return;
    }
    try {
      onPick({ name: f.name, text: await readText(f) });
    } catch (err) {
      onPick(null, err instanceof Error ? err.message : `Could not read ${f.name}`);
    }
  };
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
      <Button component="label" variant="outlined" startIcon={<FileIcon />}>
        {label}
        <input hidden type="file" accept={accept} onChange={(e) => void handle(e)} aria-label={label} />
      </Button>
      <Typography variant="body2" color={file ? 'text.primary' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
        {file ? file.name : 'No file chosen'}
      </Typography>
      {file && (
        <Button size="small" onClick={() => onPick(null)}>
          Remove
        </Button>
      )}
    </Box>
  );
}

export function ImportBusinessDialog({ open, ontologyId, onClose, onImported, initialFile }: ImportBusinessDialogProps) {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const [ontologyFile, setOntologyFile] = useState<PickedFile | null>(null);
  const [mappingFile, setMappingFile] = useState<PickedFile | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [problems, setProblems] = useState<BusinessProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'check' | 'import' | null>(null);

  const reset = () => {
    setPreview(null);
    setProblems([]);
    setError(null);
  };

  const handleClose = () => {
    if (busy) return;
    setOntologyFile(null);
    setMappingFile(null);
    setMode('merge');
    reset();
    onClose();
  };

  const run = async (dryRun: boolean, picked = ontologyFile, usedMode = mode) => {
    if (!picked) return;
    setBusy(dryRun ? 'check' : 'import');
    setError(null);
    try {
      const result = await importBusiness(ontologyId, { mode: usedMode, dryRun, ontology: picked.text, mapping: mappingFile?.text ?? null });
      setProblems(result.problems);
      if (dryRun) setPreview(result);
      else {
        onImported(result);
        handleCloseAfterImport();
      }
    } catch (err) {
      const details = err instanceof ApiError ? (err.details as { problems?: BusinessProblem[] } | undefined) : undefined;
      if (Array.isArray(details?.problems)) {
        setProblems(details!.problems);
        setPreview(null);
      }
      setError(err instanceof Error ? err.message : 'The import failed');
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (!open || !initialFile) return;
    let cancelled = false;
    void readText(initialFile).then(
      (text) => {
        if (cancelled) return;
        const picked = { name: initialFile.name, text };
        setMode('merge');
        setOntologyFile(picked);
        void run(true, picked, 'merge');
      },
      (err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : `Could not read ${initialFile.name}`);
      },
    );
    return () => {
      cancelled = true;
    };
    // Only another file starts another check
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialFile]);

  const handleCloseAfterImport = () => {
    setOntologyFile(null);
    setMappingFile(null);
    reset();
    onClose();
  };

  const errors = problems.filter((p) => p.severity === 'error');
  const warnings = problems.filter((p) => p.severity === 'warning');
  const canImport = !!preview && preview.valid && errors.length === 0 && !busy;

  return (
    <Dialog open={open} onClose={handleClose} fullScreen={fullScreen} maxWidth="sm" fullWidth aria-labelledby="import-business-title">
      <DialogTitle id="import-business-title">Import business model</DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          An Ossie ontology document (YAML or JSON), and optionally its mapping. Check shows what would change; nothing is written until you import.
        </Typography>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <FilePicker
            label="Ontology file"
            accept=".yaml,.yml,.json"
            file={ontologyFile}
            onPick={(f, err) => {
              setOntologyFile(f);
              reset();
              if (err) setError(err);
            }}
          />
          <FilePicker
            label="Mapping file (optional)"
            accept=".yaml,.yml,.json"
            file={mappingFile}
            onPick={(f, err) => {
              setMappingFile(f);
              reset();
              if (err) setError(err);
            }}
          />
        </Box>
        <RadioGroup
          value={mode}
          onChange={(e) => {
            setMode(e.target.value as 'merge' | 'replace');
            reset();
          }}
          aria-label="Import mode"
          sx={{ mt: 2 }}
        >
          <FormControlLabel value="merge" control={<Radio />} label="Merge: add or replace concepts by name, keep the rest" />
          <FormControlLabel value="replace" control={<Radio />} label="Replace: the document becomes the business model" />
        </RadioGroup>

        {error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {error}
          </Alert>
        )}
        {preview && (
          <Box data-testid="import-preview" sx={{ mt: 2 }}>
            <Alert severity={errors.length > 0 ? 'error' : 'info'}>
              {errors.length > 0
                ? 'The import has errors: fix the file and check again.'
                : `Dry run: ${preview.added.length} added, ${preview.changed.length} changed, ${preview.removed.length} removed. Nothing is written yet.`}
            </Alert>
            <NameList title="Added" names={preview.added} color="success" />
            <NameList title="Changed" names={preview.changed} color="info" />
            <NameList title="Removed" names={preview.removed} color="error" />
            {preview.domains && preview.domains.added.length + preview.domains.changed.length + preview.domains.removed.length > 0 && (
              <>
                <NameList title="Domains added" names={preview.domains.added} color="success" />
                <NameList title="Domains changed" names={preview.domains.changed} color="info" />
                <NameList title="Domains removed" names={preview.domains.removed} color="error" />
              </>
            )}
          </Box>
        )}
        {problems.length > 0 && (
          <Alert severity={errors.length > 0 ? 'error' : 'warning'} sx={{ mt: 2 }}>
            <AlertTitle>
              {errors.length > 0 ? `${errors.length} error${errors.length === 1 ? '' : 's'}` : `${warnings.length} warning${warnings.length === 1 ? '' : 's'}`}
            </AlertTitle>
            <Box component="ul" sx={{ m: 0, pl: 2, maxHeight: 200, overflowY: 'auto' }}>
              {[...errors, ...warnings].slice(0, 50).map((p, i) => (
                <Typography key={i} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  {p.concept ? <strong>{p.concept}: </strong> : null}
                  {p.message}
                </Typography>
              ))}
            </Box>
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose} disabled={!!busy}>
          Cancel
        </Button>
        <Button
          variant="outlined"
          onClick={() => void run(true)}
          disabled={!ontologyFile || !!busy}
          startIcon={busy === 'check' ? <CircularProgress size={16} /> : undefined}
        >
          Check
        </Button>
        <Button
          variant="contained"
          color={mode === 'replace' ? 'warning' : 'primary'}
          onClick={() => void run(false)}
          disabled={!canImport}
          startIcon={busy === 'import' ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          Import
        </Button>
      </DialogActions>
    </Dialog>
  );
}
