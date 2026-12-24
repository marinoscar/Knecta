/**
 * "Keep the model up to date" on the Overview tab (SMQ.16): the tables no
 * run could generate yet, with "Retry failed tables", and "Check for schema
 * changes", which opens the drift dialog. Needs `semantic_models:generate`
 * for the retry; reading the drift needs only read access.
 */
import { Box, Button, Card, CardContent, Typography } from '@mui/material';
import { Replay as RetryIcon, Sync as DriftIcon } from '@mui/icons-material';
import type { OutstandingFailedTable } from '../../../services/semanticModelRegeneration';
import type { SemanticModelSource } from '../../../types';
import { scopeLabel, tableId } from '../modelSources';
import { EntryName, queryDatasetOf } from '../queryEntries';
import { queryReasonSentence, reasonSentence } from '../review/reasonSentences';
import type { RegenerationTarget } from './RegenerateDialog';

export interface KeepUpToDateCardProps {
  failedTables: OutstandingFailedTable[];
  /** The sources of the model: with several, each table says which connection it is on. */
  sources?: readonly SemanticModelSource[];
  canGenerate: boolean;
  onRegenerate: (target: RegenerationTarget) => void;
  onCheckDrift: () => void;
}

/** "2 tables could not be generated", "1 dataset from a query could not be generated", or both. */
export function failedHeading(failed: OutstandingFailedTable[]): string {
  const queries = failed.filter((t) => queryDatasetOf(t) !== null).length;
  const tables = failed.length - queries;
  const said = [
    tables > 0 ? `${tables.toLocaleString('en-US')} ${tables === 1 ? 'table' : 'tables'}` : null,
    queries > 0 ? `${queries.toLocaleString('en-US')} ${queries === 1 ? 'dataset' : 'datasets'} from a query` : null,
  ].filter(Boolean);
  return `${said.join(' and ')} could not be generated`;
}

export function KeepUpToDateCard({ failedTables, sources, canGenerate, onRegenerate, onCheckDrift }: KeepUpToDateCardProps) {
  return (
    <Card variant="outlined" component="section" aria-labelledby="keep-up-to-date-title">
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Typography id="keep-up-to-date-title" variant="subtitle1" component="h2">
          Keep the model up to date
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Regenerate part of the model without losing your review: accepted and edited elements are kept, and new versions wait for you to compare.
        </Typography>
        {failedTables.length > 0 ? (
          <Box>
            <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>
              {failedHeading(failedTables)}
            </Typography>
            <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
              {failedTables.map((t) => {
                const where = scopeLabel(t, sources);
                return (
                  <Typography component="li" variant="body2" key={tableId(t)}>
                    <EntryName entry={t} />
                    <Box component="span" sx={{ color: 'text.secondary' }}>
                      {where && ` · ${where}`}
                      {' · '}
                      {queryDatasetOf(t) === null ? reasonSentence(t.reasonCode) : queryReasonSentence(t.reasonCode)}
                    </Box>
                  </Typography>
                );
              })}
            </Box>
          </Box>
        ) : (
          <Typography variant="body2">Every table of the model was generated.</Typography>
        )}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          {canGenerate && failedTables.length > 0 && (
            <Button variant="contained" startIcon={<RetryIcon aria-hidden />} onClick={() => onRegenerate({ scope: 'failed_tables' })} sx={{ minHeight: 44 }}>
              {failedTables.every((t) => queryDatasetOf(t) !== null) ? 'Retry failed datasets' : 'Retry failed tables'}
            </Button>
          )}
          <Button variant="outlined" startIcon={<DriftIcon aria-hidden />} onClick={onCheckDrift} sx={{ minHeight: 44 }}>
            Check for schema changes
          </Button>
        </Box>
      </CardContent>
    </Card>
  );
}
