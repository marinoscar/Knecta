import { useState, type ReactNode } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Box, Typography, useMediaQuery, useTheme } from '@mui/material';
import { ExpandMore as ExpandMoreIcon, TravelExploreOutlined as ReadIcon } from '@mui/icons-material';
import type { StepCombineOutcome } from '../../types';
import { EvidenceReceipt, type ReceiptEvidence } from './EvidenceReceipt';
import { evidenceSourceKeys } from './answerSources';
import { useConnectionName } from './ConnectionNames';

interface HowIReadQuestionProps {
  evidence?: ReceiptEvidence | null;
  /** How the answer's steps joined several connections in memory (#649). */
  combines?: readonly StepCombineOutcome[];
  /** The message's executed queries: they say which query datasets a statement of the details reads (#674). */
  executedQueries?: ReadonlyArray<{ id?: string; sql?: string; queryDatasets?: string[] }> | null;
}

const FILTER_ORIGIN: Record<string, string> = {
  value_index: 'matched from stored values',
  empty_result_repair: 'corrected after an empty result',
};

/** `overdue_work_orders` or `work_orders.due_date` → `Overdue work orders` / `Due date`. */
export function businessName(name: string): string {
  const bare = name.replace(/^.*\./, '');
  const text = bare
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[_\s-]+/)
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : name;
}

/** A filter as a sentence: `Status is not "completed"`. Declared filters keep the plan's text. */
export function filterSentence(f: ReceiptEvidence['filters'][number]): string {
  if (f.operator === 'declared' || !f.column) return f.value;
  const ops: Record<string, string> = {
    '=': 'is',
    '<>': 'is not',
    '!=': 'is not',
    '>': 'is after or above',
    '>=': 'is from',
    '<': 'is before or below',
    '<=': 'is up to',
    in: 'is one of',
    'not in': 'is not one of',
    like: 'matches',
    ilike: 'matches',
    'is null': 'is empty',
    'is not null': 'is not empty',
    between: 'is between',
  };
  const op = ops[f.operator.toLowerCase()] ?? f.operator;
  const value = f.value.replace(/^DATE\s+/i, '').replace(/'([^']*)'/g, '"$1"');
  return [businessName(f.column), op, value].filter(Boolean).join(' ');
}

interface Row {
  label: string;
  content: ReactNode;
}

/** The rows of "How I read your question", read from the evidence receipt; empty ones are left out. `connections`: the names of the ones read, when several (#649). */
export function readingRows(evidence: ReceiptEvidence, connections: readonly string[] = []): Row[] {
  const rows: Row[] = [];
  const metrics = evidence.metrics ?? [];
  const concepts = (evidence.concepts ?? []).filter((c) => c.definition);
  if (metrics.length > 0) {
    rows.push({
      label: metrics.length === 1 ? 'Measure' : 'Measures',
      content: (
        <Box component="span" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
          {metrics.map((m) => (
            <span key={m.name}>
              {businessName(m.name)}
              <Typography component="span" variant="body2" color="text.secondary" sx={{ fontFamily: 'monospace', fontSize: '0.8125rem', ml: 1, overflowWrap: 'anywhere' }}>
                {m.expression}
              </Typography>
              {m.usage === 'adapted' && (
                <Typography component="span" variant="caption" color="warning.main" sx={{ ml: 1 }}>
                  adapted from its definition
                </Typography>
              )}
            </span>
          ))}
        </Box>
      ),
    });
  }
  if (concepts.length > 0) {
    rows.push({
      label: 'Meaning',
      content: (
        <Box component="span" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
          {concepts.map((c) => (
            <span key={c.name}>
              {c.name}
              <Typography component="span" variant="body2" color="text.secondary">
                {' '}({c.definition})
              </Typography>
            </span>
          ))}
        </Box>
      ),
    });
  }
  if (evidence.grain) {
    rows.push({
      label: 'Grouped by',
      content: evidence.grain === 'single total' ? 'A single total' : evidence.grain.split(/,\s*/).map(businessName).join(', '),
    });
  }
  if (evidence.timeWindow) rows.push({ label: 'Period', content: evidence.timeWindow });
  const filters = evidence.filters ?? [];
  if (filters.length > 0) {
    rows.push({
      label: 'Filters',
      content: (
        <Box component="span" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
          {filters.map((f, i) => (
            <span key={i}>
              {filterSentence(f)}
              {f.resolvedFrom && FILTER_ORIGIN[f.resolvedFrom] && (
                <Typography component="span" variant="caption" color="text.secondary">
                  {' '}({FILTER_ORIGIN[f.resolvedFrom]})
                </Typography>
              )}
            </span>
          ))}
        </Box>
      ),
    });
  }
  // Data as business names: the concepts the query read, else the datasets
  const conceptNames = [...new Set((evidence.mappings ?? []).map((m) => m.concept))];
  const mapped = new Set((evidence.mappings ?? []).map((m) => m.dataset));
  const others = (evidence.datasets ?? []).filter((d) => !mapped.has(d)).map(businessName);
  const data = [...conceptNames, ...others];
  if (data.length > 0) rows.push({ label: 'Data', content: data.join(', ') });
  if (connections.length > 1) {
    // Two steps may each read their own connection, with no join between them
    const joined = (evidence.queries ?? []).some((q) => !q.sourceKey && q.engine === 'duckdb');
    rows.push({ label: 'Connections', content: `${connections.join(', ')}${joined ? ', joined in Knecta' : ''}` });
  }
  return rows;
}

/**
 * "How I read your question" (DA4.21, #355): the measure, grouping, period,
 * filters and data of a data answer, read from the evidence receipt (#337),
 * never from the answer text. Open from `sm`, collapsed on a phone. The full
 * receipt stays behind "Details". Renders nothing without evidence.
 */
export function HowIReadQuestion({ evidence, combines, executedQueries }: HowIReadQuestionProps) {
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const [open, setOpen] = useState(!isPhone);
  const connectionName = useConnectionName();
  if (!evidence) return null;
  const rows = readingRows(evidence, evidenceSourceKeys(evidence).map(connectionName));

  return (
    <Accordion
      expanded={open}
      onChange={(_, next) => setOpen(next)}
      disableGutters
      elevation={0}
      data-testid="how-i-read"
      onClick={(e) => e.stopPropagation()}
      sx={{
        mt: 1.5,
        borderRadius: 1,
        bgcolor: 'action.hover',
        '&::before': { display: 'none' },
      }}
    >
      <AccordionSummary
        expandIcon={<ExpandMoreIcon />}
        sx={{ minHeight: 44, '& .MuiAccordionSummary-content': { my: 1, alignItems: 'center', gap: 1 } }}
      >
        <ReadIcon fontSize="small" color="action" aria-hidden />
        <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 600 }}>
          How I read your question
        </Typography>
      </AccordionSummary>
      <AccordionDetails sx={{ pt: 0 }}>
        {rows.length > 0 && (
          <Box
            component="dl"
            sx={{
              m: 0,
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', sm: 'minmax(96px, max-content) 1fr' },
              columnGap: 3,
              rowGap: { xs: 0.25, sm: 0.75 },
            }}
          >
            {rows.map((row) => (
              <Box key={row.label} sx={{ display: 'contents' }}>
                <Typography component="dt" variant="body2" color="text.secondary" sx={{ mt: { xs: 1, sm: 0 } }}>
                  {row.label}
                </Typography>
                <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: 'anywhere' }}>
                  {row.content}
                </Typography>
              </Box>
            ))}
          </Box>
        )}
        <EvidenceReceipt evidence={evidence} title="Details" combines={combines} executedQueries={executedQueries} />
      </AccordionDetails>
    </Accordion>
  );
}
