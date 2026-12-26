import { useCallback, useEffect, useState } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Box, Button, Card, Typography } from '@mui/material';
import { ExpandMore as ExpandIcon, FileDownloadOutlined as ExportIcon } from '@mui/icons-material';
import { getDoctorRun, type DoctorRunSummary } from '../../../services/ontologyDoctor';
import { CardSkeleton, EmptyState, ErrorBanner } from '../../../ui';
import { lastCheckupText } from './DoctorVerdictCard';
import { useDoctorExport, type DoctorNotify } from './useDoctorExport';
import { useDisplayTimeZone } from '../../../ui';
import { useMinuteTick } from '../../../ui/useMinuteTick';

/** The shape of `knecta.doctor.report/v1`, shortened, with invented names. */
const SAMPLE = `{
  "schema": "knecta.doctor.report/v1",
  "ontology": { "id": "…", "name": "Commercial operations" },
  "run": { "id": "…", "tier": "quick", "checkedAt": "2026-12-23T06:12:00.000Z", … },
  "verdict": "needs_treatment",
  "counts": { "breaking": 1, "degraded": 0, "inconclusive": 0, "info": 0 },
  "layers": [ … ],
  "findings": [
    {
      "code": "column_removed",
      "severity": "breaking",
      "layer": "warehouse",
      "subject": { "kind": "column", "key": "customers.region_code", … },
      "concepts": ["Customer"],
      "affects": { "fields": [ … ], "metrics": [ … ], "verifiedQueries": [ … ], … },
      "treatment": { "action": "remap_field", "params": { … }, "alternatives": [ … ] },
      …
    }
  ]
}`;

function ExportCard({ ontologyId, run, isLatest, onNotify }: { ontologyId: string; run: DoctorRunSummary; isLatest: boolean; onNotify: DoctorNotify }) {
  const { busy, download, copyJson } = useDoctorExport(ontologyId, run.id, onNotify);
  const completed = run.status === 'completed';
  const disabled = busy || !completed;
  useDisplayTimeZone();
  useMinuteTick();
  const checkup = lastCheckupText(run);
  return (
    <Card variant="outlined" component="section" aria-labelledby="doctor-export" sx={{ p: { xs: 2, sm: 3 } }}>
      <Typography id="doctor-export" variant="h6" component="h2">
        Export a diagnosis
      </Typography>
      <Typography sx={{ mt: 1 }}>{isLatest ? checkup : checkup.replace(/^Last check-up/, 'Check-up')}</Typography>
      <Typography color="text.secondary" sx={{ mt: 1, maxWidth: '80ch' }}>
        JSON is for AI agents and pipelines: every finding has a stable code, what it affects and the recommended treatment as an action. Markdown is for people and tickets.
      </Typography>
      {!completed && (
        <Typography sx={{ mt: 2 }}>This check-up has no result to export. Only a completed check-up can be exported.</Typography>
      )}
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, flexWrap: 'wrap', gap: 1, my: 2 }}>
        <Button variant="contained" disabled={disabled} onClick={() => void download('json')} sx={{ minHeight: 44 }}>
          Download JSON
        </Button>
        <Button variant="outlined" disabled={disabled} onClick={() => void copyJson()} sx={{ minHeight: 44 }}>
          Copy JSON
        </Button>
        <Button variant="outlined" disabled={disabled} onClick={() => void download('md')} sx={{ minHeight: 44 }}>
          Download Markdown
        </Button>
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: '80ch' }}>
        Safe to share: names, codes and counts only. Never a data value, a question or SQL. The format has a version, so an agent can rely on it.
      </Typography>
      <Accordion variant="outlined" disableGutters sx={{ mt: 2, '&::before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<ExpandIcon />} aria-controls="doctor-export-sample" id="doctor-export-sample-header" sx={{ minHeight: 44 }}>
          Sample of the JSON
        </AccordionSummary>
        <AccordionDetails id="doctor-export-sample">
          <Box component="pre" sx={{ m: 0, fontFamily: 'monospace', fontSize: '0.8125rem', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {SAMPLE}
          </Box>
        </AccordionDetails>
      </Accordion>
    </Card>
  );
}

export interface DoctorExportSectionProps {
  ontologyId: string;
  latest: DoctorRunSummary | null;
  /** `?run=`: another check-up than the latest. */
  runId: string | null;
  onNotify: DoctorNotify;
}

/** The Export section of the Doctor tab (`?view=export`, OD.12): the report of one check-up as a file or on the clipboard. */
export function DoctorExportSection({ ontologyId, latest, runId, onNotify }: DoctorExportSectionProps) {
  const other = runId !== null && runId !== latest?.id ? runId : null;
  const [loaded, setLoaded] = useState<DoctorRunSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!other) return;
    let current = true;
    setError(null);
    getDoctorRun(ontologyId, other).then(
      (run) => current && setLoaded(run),
      (err: unknown) => current && setError(err instanceof Error ? err.message : 'The check-up could not be read.'),
    );
    return () => {
      current = false;
    };
  }, [ontologyId, other, attempt]);

  const run = other ? (loaded?.id === other ? loaded : null) : latest;
  if (run) return <ExportCard key={run.id} ontologyId={ontologyId} run={run} isLatest={!other} onNotify={onNotify} />;
  if (other) return error ? <ErrorBanner error={error} onRetry={retry} /> : <CardSkeleton rows={2} />;
  return <EmptyState Icon={ExportIcon} title="Nothing to export yet" body="A report can be exported when the first check-up of this ontology has completed." />;
}
