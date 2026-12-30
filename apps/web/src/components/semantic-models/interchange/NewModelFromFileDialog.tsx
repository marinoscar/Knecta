/**
 * "From a file" of the Semantic Models page (#958): a new semantic model from
 * an Ossie document, without a generation run.
 *
 * The person chooses a file (or drops one, or pastes the text) and a name.
 * "Dry run" stores nothing. When the API cannot tell which connection a source
 * of the document is, the dialog asks, and the answers go with the next dry
 * run. "Create model" is enabled only after a valid dry run of the same input,
 * and any change of it asks for a new dry run. A request that got no answer
 * leaves everything as it is.
 *
 * Rendered only while it is open, so that each opening starts empty.
 */
import { useEffect, useRef, useState } from 'react';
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
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { ApiError } from '../../../services/api';
import { hasErrorCode } from '../../../services/errorCodes';
import { isTemporaryFailure } from '../../../services/http';
import { ELEMENT_KINDS, importNewSemanticModel, type LocatedProblem, type NewModelImportResult } from '../../../services/semanticModelInterchange';
import type { ElementKind } from '../../../services/semanticModelElements';
import type { SemanticModelSource } from '../../../types';
import { useCatalogTree } from '../wizard/useCatalogTree';
import { DocumentFormat, DocumentInput, MAX_IMPORT_CHARS, useImportDocument } from './DocumentInput';
import { DatasetsPerConnection, FixedIssues, ImportProblems, ImportWarnings, lineInDocument, plural, SourceCheckAlert } from './ImportResultParts';
import { datasetsPerSource } from './importSources';
import { answersForRequest, askedSources, isAnswered, MAX_MODEL_NAME, mergeAsked, modelNameFrom, resolveAnswers, severalDatabases, withDatabases, type SourceName } from './newModelSources';
import { NewModelSourceStep } from './NewModelSourceStep';
import { Ossie03Notice } from './Ossie03Notice';
import { kindWord } from '../../shell/flowText';

export interface NewModelFromFileDialogProps {
  onClose: () => void;
  onCreated: (model: { id: string; name: string }) => void;
}

const NAME_TAKEN = 'A semantic model already has this name. Choose another one.';

function countsText(counts: Record<ElementKind, number>): string {
  const parts = ELEMENT_KINDS.map((k) => plural(counts[k], kindWord(k)));
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const sourceWithDatabase = (s: SemanticModelSource) => `${s.connectionName} · ${s.databaseName ?? 'the databases of the document'}`;

export function NewModelFromFileDialog({ onClose, onCreated }: NewModelFromFileDialogProps) {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const tree = useCatalogTree();

  const [name, setName] = useState('');
  /** The person wrote the name: a document no longer changes it. */
  const [ownName, setOwnName] = useState(false);
  const [refusedName, setRefusedName] = useState<string | null>(null);
  const [asked, setAsked] = useState<SourceName[]>([]);
  /** What the person chose, by source name. What is only likely is worked out below. */
  const [connectionOf, setConnectionOf] = useState<ReadonlyMap<string, string>>(new Map());
  const [databaseOf, setDatabaseOf] = useState<ReadonlyMap<string, string>>(new Map());
  const [preview, setPreview] = useState<NewModelImportResult | null>(null);
  const [refused, setRefused] = useState<LocatedProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'dry' | 'create' | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const questionsRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  /** Requests that were answered without creating the model. */
  const [answered, setAnswered] = useState(0);

  const invalidate = () => {
    setPreview(null);
    setRefused([]);
    setError(null);
  };
  const document = useImportDocument({
    // Another document: its sources are other ones
    onDocument: () => {
      invalidate();
      setAsked([]);
      setConnectionOf(new Map());
      setDatabaseOf(new Map());
    },
    onFormat: invalidate,
    onError: setError,
    onText: (text, fileName) => {
      if (!ownName) setName(modelNameFrom(text, fileName));
    },
  });
  const { text, format } = document;

  const usable = tree.connections.filter((c) => c.capabilities.discovery);
  const answers = resolveAnswers(asked, { connections: connectionOf, databases: databaseOf }, usable, tree.databases);

  const chooseConnection = (source: SourceName, connectionId: string) => {
    const next = new Map(connectionOf);
    // The first answer is the likely one for every source that has none
    if (connectionOf.size === 0) for (const a of answers) if (!a.connectionId) next.set(a.source.name, connectionId);
    setConnectionOf(next.set(source.name, connectionId));
    const databases = new Map(databaseOf);
    databases.delete(source.name);
    setDatabaseOf(databases);
    invalidate();
  };

  const close = () => {
    if (!busy) onClose();
  };

  const refusal = (err: unknown) => {
    if (hasErrorCode(err, 'SEMANTIC_MODEL_NAME_TAKEN')) {
      setPreview(null);
      setRefusedName(name.trim());
      return;
    }
    const questions = askedSources(err);
    if (questions) {
      setPreview(null);
      setAsked((before) => mergeAsked(before, questions));
      return;
    }
    const several = severalDatabases(err);
    if (several) {
      setPreview(null);
      // The connections stay as they were sent: a likely one was found by the single database
      setConnectionOf(new Map(answers.flatMap((a) => (a.connectionId ? [[a.source.name, a.connectionId] as const] : []))));
      setAsked((before) => withDatabases(before, several));
      setError(`${several.name} covers ${several.databases.length} databases (${several.databases.join(', ')}), so one database cannot stand for it. It now keeps its databases: run the dry run again.`);
      return;
    }
    const message = err instanceof Error && err.message ? err.message : 'The file could not be read';
    // It says nothing about the input: a dry run that passed still stands
    if (isTemporaryFailure(err) || (err instanceof ApiError && err.status === 429)) {
      setError(message);
      return;
    }
    const details = (err instanceof ApiError ? err.details : null) as { problems?: LocatedProblem[]; connectionId?: string; reason?: string } | null | undefined;
    setPreview(null);
    if (Array.isArray(details?.problems)) setRefused(details.problems);
    if (hasErrorCode(err, 'SOURCE_NOT_DISCOVERABLE') && details?.reason === 'not_tested') {
      const connection = tree.connections.find((c) => c.id === details.connectionId)?.name ?? 'A connection';
      setError(`${connection} was never tested successfully. Test it on the Connections page, or choose another one.`);
      return;
    }
    if (err instanceof ApiError && err.status === 404) void tree.reload();
    setError(message);
  };

  const run = async (dryRun: boolean) => {
    if (text.length > MAX_IMPORT_CHARS) {
      setError('The document is longer than 1,000,000 characters, the most an import reads.');
      return;
    }
    setBusy(dryRun ? 'dry' : 'create');
    setError(null);
    setRefused([]);
    setRefusedName(null);
    try {
      const result = await importNewSemanticModel({ name: name.trim(), document: text, format, dryRun, ...document.fileNameForRequest, ...answersForRequest(answers) });
      if (result.semanticModel) {
        onCreated(result.semanticModel);
        return;
      }
      setPreview(result);
    } catch (err) {
      refusal(err);
    }
    setBusy(null);
    setAnswered((n) => n + 1);
  };

  const nameTaken = refusedName !== null && refusedName === name.trim();
  useEffect(() => {
    if (nameTaken) nameRef.current?.focus();
  }, [nameTaken]);

  const problems = preview ? preview.problems : refused;
  const hasResult = error !== null || preview !== null || problems.length > 0;
  // The answer is below what was typed: on a phone it would be out of sight
  useEffect(() => {
    if (answered === 0 || nameTaken) return;
    (hasResult ? resultRef : questionsRef).current?.scrollIntoView?.({ block: 'start' });
    // Only when an answer arrives, not when the person changes something after it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered]);

  const lineFor = (p: LocatedProblem) => lineInDocument(text, format, p);
  const canDryRun = !!text.trim() && !!name.trim() && !busy && !nameTaken && answers.every(isAnswered);
  const canCreate = !!preview?.valid && !busy;

  return (
    <Dialog open onClose={close} fullScreen={fullScreen} maxWidth="md" fullWidth aria-labelledby="new-model-from-file-title">
      <DialogTitle id="new-model-from-file-title">New semantic model from a file</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Typography variant="body2" color="text.secondary">
          An Ossie 0.1.1 or 0.3 (development version) semantic model, as YAML or JSON. A dry run checks it against your connections; nothing is saved until you create the
          model.
        </Typography>

        <DocumentInput document={document} disabled={!!busy} />
        <DocumentFormat document={document} disabled={!!busy} />

        <TextField
          label="Name of the model"
          required
          fullWidth
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setOwnName(e.target.value !== '');
            invalidate();
          }}
          disabled={!!busy}
          inputRef={nameRef}
          inputProps={{ maxLength: MAX_MODEL_NAME }}
          error={nameTaken}
          helperText={nameTaken ? NAME_TAKEN : undefined}
        />

        {asked.length > 0 && (
          <Box ref={questionsRef} sx={{ scrollMarginTop: 16 }}>
            <NewModelSourceStep
              answers={answers}
              tree={tree}
              usable={usable}
              onConnection={chooseConnection}
              onDatabase={(source, database) => {
                setDatabaseOf(new Map(databaseOf).set(source.name, database));
                invalidate();
              }}
              disabled={!!busy}
            />
          </Box>
        )}

        <Box ref={resultRef} sx={{ display: hasResult ? 'flex' : 'none', flexDirection: 'column', gap: 1.5, scrollMarginTop: 16 }}>
          {error && <Alert severity="error">{error}</Alert>}
          {preview && (
            <Box data-testid="new-model-preview" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
              {preview.valid ? (
                <Alert severity="info">
                  <AlertTitle>Dry run · nothing is saved yet</AlertTitle>
                  {preview.counts && `The model will have ${countsText(preview.counts)}. `}
                  You review them after the model is created.
                </Alert>
              ) : (
                <Alert severity="error">The document has errors: fix them and run the dry run again. Nothing was saved.</Alert>
              )}
              <Ossie03Notice specVersion={preview.specVersion} lossy={preview.lossy} when="import" />
              <DatasetsPerConnection items={datasetsPerSource(preview.sourceMapping, preview.modelSources, sourceWithDatabase)} />
              {preview.databasesChanged.length > 0 && (
                <Box component="section" aria-label="Databases that change">
                  <Typography variant="subtitle2" component="h4">
                    Databases that change
                  </Typography>
                  <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                    {preview.databasesChanged.map((d) => (
                      <Typography key={`${d.from} ${d.to}`} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                        {`${d.from} in the document becomes ${d.to} in ${plural(d.datasets, 'table')}`}
                      </Typography>
                    ))}
                  </Box>
                </Box>
              )}
              <SourceCheckAlert check={preview.sources} mapping={preview.sourceMapping} sources={preview.modelSources} />
              <ImportWarnings problems={preview.warnings} lineFor={lineFor} />
              <FixedIssues issues={preview.fixedIssues} />
            </Box>
          )}
          <ImportProblems problems={problems} lineFor={lineFor} />
        </Box>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Button onClick={close} disabled={!!busy} sx={{ minHeight: 44 }}>
          Cancel
        </Button>
        <Button variant="outlined" onClick={() => void run(true)} disabled={!canDryRun} startIcon={busy === 'dry' ? <CircularProgress size={16} /> : undefined} sx={{ minHeight: 44 }}>
          Dry run
        </Button>
        <Button
          variant="contained"
          onClick={() => void run(false)}
          disabled={!canCreate}
          startIcon={busy === 'create' ? <CircularProgress size={16} color="inherit" /> : undefined}
          sx={{ minHeight: 44 }}
        >
          Create model
        </Button>
      </DialogActions>
    </Dialog>
  );
}
