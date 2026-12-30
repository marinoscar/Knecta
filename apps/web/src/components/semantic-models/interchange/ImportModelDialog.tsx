/**
 * "Import" of the semantic model page (SMQ.15, #323): bring in an Ossie
 * 0.1.1 document, or one of the 0.3 development version (#768), safely.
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
 *
 * #768: the dry run of a 0.3 document says which version was read, that the
 * model is stored as 0.1.1, and what of the document will be left out.
 */
import { useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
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
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { ApiError } from '../../../services/api';
import { STALE_VERSION_MESSAGE, isStaleVersion, type ElementKind } from '../../../services/semanticModelElements';
import {
  ELEMENT_KINDS,
  elementLink,
  importSemanticModel,
  type ImportMode,
  type ImportResult,
  type LocatedProblem,
} from '../../../services/semanticModelInterchange';
import type { SemanticModelSource } from '../../../types';
import { severalSources } from '../modelSources';
import { DocumentFormat, DocumentInput, MAX_IMPORT_CHARS, useImportDocument } from './DocumentInput';
import { affectLabel, ImportImpactNotice } from './ImportImpact';
import { DatasetsPerConnection, FixedIssues, ImportProblems, ImportWarnings, lineInDocument, plural, SourceCheckAlert } from './ImportResultParts';
import { ImportSourceStep } from './ImportSourceStep';
import { datasetsPerSource, mergeSources, unmappedSources, type UnmappedSources } from './importSources';
import { KeyList } from './KeyList';
import { Ossie03Notice } from './Ossie03Notice';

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

const KIND_LABEL: Record<ElementKind, string> = {
  dataset: 'Datasets',
  field: 'Fields',
  relationship: 'Relationships',
  metric: 'Metrics',
};

function DiffTitle({ word, n }: { word: string; n: number }) {
  return (
    <Typography variant="caption" color="text.secondary" component="p">
      {`${word} · ${n.toLocaleString('en-US')}`}
    </Typography>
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
          <KeyList title={<DiffTitle word="Added" n={diff[k].added.length} />} keys={diff[k].added} color="success" />
          <KeyList title={<DiffTitle word="Changed" n={diff[k].changed.length} />} keys={diff[k].changed} color="info" />
          <KeyList title={<DiffTitle word="Removed" n={diff[k].removed.length} />} keys={diff[k].removed} color="error" />
        </Box>
      ))}
    </Box>
  );
}

export function ImportModelDialog({ open, modelId, modelVersion, sources: modelSources = [], onClose, onImported, onReload }: ImportModelDialogProps) {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const [mode, setMode] = useState<ImportMode>('merge');
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [refused, setRefused] = useState<LocatedProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState<'dry' | 'apply' | null>(null);
  /** #647: sources of this document the model does not have, and the connection chosen for each. */
  const [unmapped, setUnmapped] = useState<UnmappedSources | null>(null);
  const [sourceMap, setSourceMap] = useState<Record<string, string>>({});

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

  const document = useImportDocument({ onDocument: changeDocument, onFormat: invalidate, onError: setError });
  const { text, format } = document;

  /** Clear everything and close. */
  const finish = () => {
    document.reset();
    setMode('merge');
    changeDocument();
    onClose();
  };

  const close = () => {
    if (!busy) finish();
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
      const result = await importSemanticModel(modelId, { document: text, format, mode, dryRun, ...document.fileNameForRequest, ...(Object.keys(sourceMap).length > 0 ? { sourceMap } : {}) }, dryRun ? undefined : modelVersion);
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

  const lineFor = (p: LocatedProblem) => lineInDocument(text, format, p);
  // Jump only to elements the model has now: not to one the import would add.
  const linkFor = (p: LocatedProblem): string | null => {
    if (!p.element || !preview?.diff) return null;
    return preview.diff[p.element.kind].added.includes(p.element.key) ? null : elementLink(modelId, p.element);
  };

  const problems = preview ? preview.problems : refused;
  const removals = preview?.counts?.total.removed ?? 0;
  const canApply = !!preview && preview.valid && preview.documentChanged && !busy;
  const impact = preview?.valid && preview.documentChanged ? preview.impact : undefined;
  const affects = affectLabel(impact);
  const several = severalSources(modelSources);
  const perSource = preview?.sourceMapping && several ? datasetsPerSource(preview.sourceMapping, modelSources) : [];
  /** A source of the document still without a connection. */
  const toChoose = unmapped?.sources.some((s) => !sourceMap[s.name]) ?? false;

  return (
    <Dialog open={open} onClose={close} fullScreen={fullScreen} maxWidth="md" fullWidth aria-labelledby="import-model-title">
      <DialogTitle id="import-model-title">Import an Ossie document</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Typography variant="body2" color="text.secondary">
          An Ossie 0.1.1 or 0.3 (development version) semantic model, as YAML or JSON. A dry run shows what would change; nothing is saved until you apply it. Imported
          elements need review again.
        </Typography>

        <DocumentInput document={document} />

        <Box sx={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>
          <DocumentFormat document={document} />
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
            <ImportImpactNotice impact={impact} onNavigate={close} />
            <Ossie03Notice specVersion={preview.specVersion} lossy={preview.lossy} when="import" />
            <DatasetsPerConnection items={perSource} />
            <DiffSummary result={preview} />
            <SourceCheckAlert check={preview.sources} mapping={preview.sourceMapping} sources={modelSources} />
            <ImportWarnings problems={preview.warnings} lineFor={lineFor} linkFor={linkFor} onNavigate={close} />
            <FixedIssues issues={preview.fixedIssues} />
          </Box>
        )}
        <ImportProblems problems={problems} lineFor={lineFor} linkFor={linkFor} onNavigate={close} />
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
          color={affects || (mode === 'replace' && removals > 0) ? 'warning' : 'primary'}
          onClick={() => void run(false)}
          disabled={!canApply}
          startIcon={busy === 'apply' ? <CircularProgress size={16} color="inherit" /> : undefined}
          sx={{ minHeight: 44 }}
        >
          {affects ?? 'Apply import'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
