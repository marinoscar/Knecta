/** What a dry run says, in the parts that the import dialogs share (#958). */
import { Alert, AlertTitle, Box, Typography } from '@mui/material';
import { sourceCheckSentence, type ImportResult, type InterchangeFormat, type LocatedProblem, type SourceCheck } from '../../../services/semanticModelInterchange';
import type { SemanticModelSource } from '../../../types';
import { lineOfPointer } from '../../ontologies/business/yamlPointer';
import { severalSources } from '../modelSources';
import { sourceCheckLines } from './importSources';
import { ProblemList, type ProblemListProps } from './ProblemList';

export function plural(n: number, word: string): string {
  return `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
}

/** The line of a problem in the text of the document; YAML only. */
export function lineInDocument(text: string, format: InterchangeFormat, p: LocatedProblem): number | null {
  return format === 'yaml' && p.document !== 'result' && text ? lineOfPointer(text, p.pointer) : null;
}

export function DatasetsPerConnection({ items }: { items: { key: string; label: string; count: number }[] }) {
  if (items.length === 0) return null;
  return (
    <Box component="section" aria-label="Datasets per connection">
      <Typography variant="subtitle2" component="h4">
        Datasets per connection
      </Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
        {items.map((s) => (
          <Typography key={s.key} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {s.label}: {plural(s.count, 'dataset')}
          </Typography>
        ))}
      </Box>
    </Box>
  );
}

export interface SourceCheckAlertProps {
  check: SourceCheck;
  mapping: ImportResult['sourceMapping'];
  /** The sources of the model: with several, the check is told per connection. */
  sources: readonly SemanticModelSource[];
}

export function SourceCheckAlert({ check, mapping, sources }: SourceCheckAlertProps) {
  const several = severalSources(sources);
  const { severity, text } = sourceCheckSentence(check, several);
  const lines = several ? sourceCheckLines(check, mapping, sources) : [];
  return (
    <Alert severity={severity} data-testid="import-source-check">
      {text}
      {lines.length > 0 && (
        <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2 }}>
          {lines.map((line) => (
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
  );
}

type Located = Pick<ProblemListProps, 'problems' | 'lineFor' | 'linkFor' | 'onNavigate'>;

export function ImportWarnings(props: Located) {
  if (props.problems.length === 0) return null;
  return (
    <Alert severity="warning">
      <AlertTitle>{plural(props.problems.length, 'warning')}</AlertTitle>
      <ProblemList {...props} aria-label="Import warnings" />
    </Alert>
  );
}

export function ImportProblems(props: Located) {
  if (props.problems.length === 0) return null;
  return (
    <Alert severity="error">
      <AlertTitle>{plural(props.problems.length, 'problem')}</AlertTitle>
      <ProblemList {...props} aria-label="Import problems" />
    </Alert>
  );
}

export function FixedIssues({ issues }: { issues: string[] }) {
  if (issues.length === 0) return null;
  return (
    <Alert severity="info">
      <AlertTitle>Fixed automatically on import</AlertTitle>
      <Box component="ul" sx={{ m: 0, pl: 2 }}>
        {issues.map((f, i) => (
          <Typography key={i} component="li" variant="body2">
            {f}
          </Typography>
        ))}
      </Box>
    </Alert>
  );
}
