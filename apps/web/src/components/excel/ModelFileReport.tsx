/**
 * What only a YAML or JSON semantic model says in its check (OSL.14): the
 * problems by their place in the document, the Ossie version and what of it is
 * left out, the tables per connection, the source check and what was fixed.
 */
import { useEffect, useState } from 'react';
import { Box, Typography } from '@mui/material';
import type { ExcelReport, ExcelRowProblem } from '../../services/excelWorkbooks';
import { elementLink, type LocatedProblem } from '../../services/semanticModelInterchange';
import type { SemanticModelSource } from '../../types';
import { DatasetsPerConnection, FixedIssues, ImportWarnings, lineInDocument, SourceCheckAlert } from '../semantic-models/interchange/ImportResultParts';
import { datasetsPerSource, type UnmappedSources } from '../semantic-models/interchange/importSources';
import { Ossie03Notice } from '../semantic-models/interchange/Ossie03Notice';
import { ProblemList } from '../semantic-models/interchange/ProblemList';
import { severalSources } from '../semantic-models/modelSources';
import { n } from './excelText';

/** The report's sources the model does not have, as the source question asks them. */
export function unmappedOfReport(unmapped: NonNullable<ExcelReport['unmapped']>): UnmappedSources {
  return {
    sources: unmapped.filter((u) => u.key).map((u) => ({ name: u.key, datasets: u.datasets })),
    nameless: unmapped.filter((u) => !u.key).flatMap((u) => u.datasets),
  };
}

const located = (p: ExcelRowProblem): LocatedProblem => ({
  severity: p.severity,
  code: p.code,
  message: p.message,
  source: p.source ?? 'knecta',
  pointer: p.pointer ?? '',
  element: p.element,
  document: p.document,
});

interface Shared {
  report: ExcelReport;
  /** The file checked, while the page still holds it: its lines are named. */
  file: File | null;
  onNavigate: () => void;
}

/** Where a problem is in the text, and the link to its element on the model page. */
function usePlaces({ report, file }: Pick<Shared, 'report' | 'file'>, modelId: string | undefined) {
  const [text, setText] = useState('');
  const own = file && file.name === report.file.name ? file : null;
  useEffect(() => {
    let current = true;
    setText('');
    void own?.text().then((t) => current && setText(t), () => undefined);
    return () => {
      current = false;
    };
  }, [own]);
  const format = /\.json$/i.test(report.file.name) ? 'json' : 'yaml';
  const added = new Set((report.changes ?? []).filter((c) => c.change === 'added').map((c) => `${c.kind} ${c.key}`));
  return {
    lineFor: (p: LocatedProblem) => lineInDocument(text, format, p),
    // Not to an element the import would add: the model does not have it yet
    linkFor: (p: LocatedProblem) => (modelId && p.element && !added.has(`${p.element.kind} ${p.element.key}`) ? elementLink(modelId, p.element) : null),
  };
}

export function ModelFileProblems({ problems, total, modelId, onNavigate, ...rest }: Shared & { problems: ExcelRowProblem[]; total: number; modelId?: string }) {
  const places = usePlaces(rest, modelId);
  return (
    <Box component="section" aria-label="Problems to fix">
      <ProblemList problems={problems.map(located)} {...places} onNavigate={onNavigate} aria-label="Problems of the file" />
      {total > problems.length && <Typography variant="body2" color="text.secondary">{`Only the first ${n(problems.length)} of ${n(total)} are listed.`}</Typography>}
    </Box>
  );
}

export function ModelFileNotes({ report, file, model, onNavigate }: Shared & { model?: { id: string; sources: readonly SemanticModelSource[] } }) {
  const places = usePlaces({ report, file }, model?.id);
  const sources = model?.sources ?? report.modelSources ?? [];
  const perSource = report.sourceMapping && severalSources(sources) ? datasetsPerSource(report.sourceMapping, sources) : [];
  const warnings = (report.problems ?? []).filter((p) => p.severity === 'warning').map(located);
  return (
    <>
      {report.specVersion && <Ossie03Notice specVersion={report.specVersion} lossy={report.lossy} when="import" />}
      <DatasetsPerConnection items={perSource} />
      {/* A file that was refused looked nothing up */}
      {report.sources && report.valid && <SourceCheckAlert check={report.sources} mapping={report.sourceMapping} sources={sources} />}
      <ImportWarnings problems={warnings} {...places} onNavigate={onNavigate} />
      <FixedIssues issues={report.fixedIssues ?? []} />
    </>
  );
}
