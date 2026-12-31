/**
 * "Export" of an ontology (OSL.10, #1513, mock 13): the complete package, an
 * Excel workbook, separate YAML or JSON files, or RDF. The package and the
 * workbook are made in the background and their cards show on the page.
 */
import { useEffect, useId, useState } from 'react';
import { Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Radio, RadioGroup, Stack, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { getOntologyDataLink, getSemanticModelOntologies } from '../../../services/api';
import { getBusinessModel } from '../../../services/businessOntology';
import type { OntologyDataLink, SemanticModelOntologies } from '../../../types';
import type { BusinessCounts } from '../../../hooks/useBusinessCounts';
import { useBreakpoint } from '../../../ui/useBreakpoint';
import { errorText, isExcelLive, plural } from '../../excel/excelText';
import type { ExcelJob } from '../../../services/excelWorkbooks';
import { PackageFacts } from './PackageFacts';
import { HIDDEN_MODEL_REASON, NOT_INCLUDED, PACKAGE_EXPORT_CODES, ROLE_REASON } from './packageText';

type Choice = 'package' | 'excel' | 'files' | 'rdf';
export type ExportScope = 'ontology' | 'mapping' | 'semantic_model';

/** A job that ends within this time goes straight to its result: the button is busy until then. */
const QUICK_MS = 1000;

export interface ExportOntologyDialogProps {
  ontologyId: string;
  name: string;
  /** The semantic model: its id when the person may use it, `hidden` when there is one they may not. */
  model: { id: string; name: string } | 'hidden' | null;
  /** The role may open semantic models. */
  canReadModels: boolean;
  /** RDF holds the graph of the data: offered when there is one. */
  rdfOffered: boolean;
  /** An RDF export is running: it cannot be started twice. */
  rdfBusy: boolean;
  counts: BusinessCounts | null;
  /** This person's package job, to close the window when a quick one has ended. */
  job: ExcelJob | null;
  onPrepare: () => Promise<string>;
  onWorkbook: () => void;
  onRdf: () => void;
  onFile: (scope: ExportScope, format: 'yaml' | 'json') => void;
  onClose: () => void;
}

interface Facts {
  version: number | null;
  link: OntologyDataLink | null;
  linked: SemanticModelOntologies | null;
}

export function ExportOntologyDialog({ ontologyId, name, model, canReadModels, rdfOffered, rdfBusy, counts, job, onPrepare, onWorkbook, onRdf, onFile, onClose }: ExportOntologyDialogProps) {
  const titleId = useId();
  const factsId = useId();
  const { isPhone } = useBreakpoint();
  const packageReason = model === 'hidden' ? HIDDEN_MODEL_REASON : canReadModels ? null : ROLE_REASON;
  const [choice, setChoice] = useState<Choice>(packageReason ? 'excel' : 'package');
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [facts, setFacts] = useState<Facts>({ version: null, link: null, linked: null });
  const usable = model && model !== 'hidden' && canReadModels ? model : null;
  const modelId = usable?.id ?? null;

  useEffect(() => {
    let current = true;
    const read = <T,>(request: Promise<T>, key: keyof Facts, value: (body: T) => unknown) =>
      request.then(
        (body) => current && setFacts((f) => ({ ...f, [key]: value(body) ?? null })),
        // A count that cannot be read is left out: the export does not need it
        () => undefined,
      );
    void read(getBusinessModel(ontologyId), 'version', (m) => m.version);
    if (modelId) {
      void read(getOntologyDataLink(ontologyId), 'link', (l) => (l.semanticModel && !l.semanticModel.hidden ? l : null));
      void read(getSemanticModelOntologies(modelId), 'linked', (l) => (l.tables ? l : null));
    }
    return () => {
      current = false;
    };
  }, [ontologyId, modelId]);

  useEffect(() => {
    if (!pending) return undefined;
    const timer = window.setTimeout(onClose, QUICK_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);
  useEffect(() => {
    if (pending && job?.jobId === pending && !isExcelLive(job)) onClose();
  }, [pending, job, onClose]);

  const prepare = async () => {
    setBusy(true);
    setError(null);
    try {
      setPending(await onPrepare());
    } catch (err) {
      setError(errorText(err, PACKAGE_EXPORT_CODES));
      setBusy(false);
    }
  };

  const concepts = counts ? plural(counts.concepts, 'concept') : null;
  const tables = facts.linked?.tables.filter((t) => t.concepts.some((c) => c.ontologyId === ontologyId)) ?? null;
  const linkedConcepts = tables ? new Set(tables.flatMap((t) => t.concepts.filter((c) => c.ontologyId === ontologyId).map((c) => c.name))).size : 0;
  const semantic = facts.link?.semanticModel && !facts.link.semanticModel.hidden ? facts.link.semanticModel : null;

  const rows = [
    { label: 'Ontology', value: [facts.version === null ? name : `${name}, version ${facts.version}`, concepts].filter(Boolean).join(' · ') },
    {
      label: 'Data links',
      value: !model
        ? 'None: this ontology has no semantic model'
        : tables
          ? linkedConcepts > 0
            ? `${plural(linkedConcepts, 'concept')} linked to ${plural(tables.length, 'table')}`
            : 'None: no concept has data yet'
          : counts
            ? `${plural(counts.withData, 'concept')} with data`
            : 'The links of your concepts to data',
    },
    {
      label: 'Semantic model',
      value: !usable
        ? 'None'
        : semantic && facts.link
          ? `${semantic.name}, version ${semantic.version} · ${plural(facts.link.tables.length, 'table')} from ${plural(facts.link.sources.length, 'connection')}`
          : usable.name,
    },
    { label: 'Not included', value: NOT_INCLUDED },
  ];

  const choices: { value: Choice; title: string; detail: string; reason?: string | null }[] = [
    {
      value: 'package',
      title: 'Complete package',
      detail: 'Concepts, data links and the semantic model in one file. Use it to move or back up everything.',
      reason: packageReason,
    },
    { value: 'excel', title: 'Excel workbook', detail: 'Concepts, attributes and relationships to edit. It shows the data links.' },
    { value: 'files', title: 'Separate files', detail: usable ? 'Ontology, data links and semantic model as YAML or JSON.' : 'Ontology and data links as YAML or JSON.' },
    ...(rdfOffered ? [{ value: 'rdf' as const, title: 'RDF', detail: 'The data graph, for other tools.' }] : []),
  ];

  const files: { scope: ExportScope; title: string }[] = [
    { scope: 'ontology', title: 'Ontology' },
    { scope: 'mapping', title: 'Data links' },
    ...(usable ? [{ scope: 'semantic_model' as const, title: 'Semantic model' }] : []),
  ];

  return (
    <Dialog open onClose={onClose} fullScreen={isPhone} fullWidth maxWidth="sm" aria-labelledby={titleId}>
      <DialogTitle component="div" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Typography id={titleId} component="h2" variant="h6" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', pt: 0.75 }}>
          Export {name}
        </Typography>
        <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44 }}>
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent>
        <RadioGroup aria-labelledby={titleId} value={choice} onChange={(e) => setChoice(e.target.value as Choice)} sx={{ gap: 1.5 }}>
          {choices.map((c) => (
            <Box
              key={c.value}
              component="label"
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                minHeight: 44,
                p: 1.5,
                border: 1,
                borderRadius: 1,
                cursor: c.reason ? 'default' : 'pointer',
                borderColor: choice === c.value ? 'primary.main' : 'divider',
                bgcolor: choice === c.value ? 'action.selected' : 'transparent',
              }}
            >
              <Radio
                value={c.value}
                disabled={!!c.reason || busy}
                inputProps={{ 'aria-labelledby': `${titleId}-${c.value}`, 'aria-describedby': `${titleId}-${c.value}-detail` }}
              />
              <Box sx={{ minWidth: 0 }}>
                <Typography id={`${titleId}-${c.value}`} sx={{ fontWeight: 600 }} color={c.reason ? 'text.disabled' : 'text.primary'}>
                  {c.title}
                </Typography>
                <Typography id={`${titleId}-${c.value}-detail`} variant="body2" color="text.secondary">
                  {c.reason ?? c.detail}
                </Typography>
              </Box>
            </Box>
          ))}
        </RadioGroup>

        {choice === 'package' && (
          <Box component="section" aria-labelledby={factsId} sx={{ mt: 2.5 }}>
            <Typography id={factsId} component="h3" sx={{ fontWeight: 600 }}>
              In the package
            </Typography>
            <PackageFacts rows={rows} />
          </Box>
        )}

        {choice === 'files' && (
          <Box component="ul" aria-label="Files" sx={{ listStyle: 'none', m: 0, mt: 2.5, p: 0 }}>
            {files.map((file) => (
              <Box component="li" key={file.scope} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, py: 1, borderBottom: 1, borderColor: 'divider' }}>
                <Typography sx={{ flex: 1, minWidth: 120 }}>{file.title}</Typography>
                <Stack direction="row" spacing={1}>
                  {(['yaml', 'json'] as const).map((format) => (
                    <Button
                      key={format}
                      variant="outlined"
                      sx={{ minHeight: 44 }}
                      aria-label={`Download ${file.title.toLowerCase()} as ${format.toUpperCase()}`}
                      onClick={() => onFile(file.scope, format)}
                    >
                      {format.toUpperCase()}
                    </Button>
                  ))}
                </Stack>
              </Box>
            ))}
          </Box>
        )}

        {error && (
          <Typography role="alert" color="error" variant="body2" sx={{ mt: 2 }}>
            {error}
          </Typography>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose} color="inherit">
          {choice === 'files' ? 'Done' : 'Cancel'}
        </Button>
        {choice === 'package' && (
          <Button variant="contained" onClick={() => void prepare()} disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>
            Prepare package
          </Button>
        )}
        {choice === 'excel' && (
          <Button variant="contained" onClick={onWorkbook}>
            Export workbook
          </Button>
        )}
        {choice === 'rdf' && (
          <Button variant="contained" onClick={onRdf} disabled={rdfBusy}>
            {rdfBusy ? 'Exporting...' : 'Export to RDF'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
