import { useState, type ReactNode } from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Chip,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  ContentCopy as CopyIcon,
  ExpandMore as ExpandMoreIcon,
  InfoOutlined as InfoIcon,
  ReceiptLongOutlined as ReceiptIcon,
} from '@mui/icons-material';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import type { Evidence, EvidenceCheckOutcome, SharedEvidence, StepCombineOutcome } from '../../types';
import { VERIFICATION_STATUS_DISPLAY } from './verificationStatus';
import { JOINED_IN_KNECTA, evidenceSourceKeys, matchText } from './answerSources';
import { useConnectionName } from './ConnectionNames';
import { queryDatasetsNote, queryDatasetsOfStatement } from './executedQueries';

/** The evidence of a message: the owner's (`Evidence`) or the share view's (`SharedEvidence`, no ids, timings or names). */
export type ReceiptEvidence = Evidence | SharedEvidence;

/** Label and colour of a check outcome, with the verification status colours of `verificationStatus.ts`. */
export const EVIDENCE_CHECK_DISPLAY: Record<EvidenceCheckOutcome, { label: string; color: (typeof VERIFICATION_STATUS_DISPLAY)['passed']['color'] }> = {
  ok: { label: 'Passed', color: VERIFICATION_STATUS_DISPLAY.passed.color },
  passed: { label: 'Passed', color: VERIFICATION_STATUS_DISPLAY.passed.color },
  failed: { label: 'Failed', color: VERIFICATION_STATUS_DISPLAY.failed.color },
  inconclusive: { label: 'Inconclusive', color: VERIFICATION_STATUS_DISPLAY.inconclusive.color },
  finding: { label: 'Finding', color: VERIFICATION_STATUS_DISPLAY.inconclusive.color },
  not_checked: { label: 'Could not check', color: VERIFICATION_STATUS_DISPLAY.skipped.color },
  not_applicable: { label: 'Not applicable', color: VERIFICATION_STATUS_DISPLAY.skipped.color },
};

const FILTER_ORIGIN: Record<string, string> = {
  value_index: 'matched from stored values',
  empty_result_repair: 'corrected after an empty result',
};

/** `join_check (step 1)` → `Join check (step 1)`. */
function checkName(name: string): string {
  const text = name.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function filterText(f: ReceiptEvidence['filters'][number]): string {
  // A declared filter (the plan's text) carries no column or operator of its own.
  if (f.operator === 'declared' || !f.column) return f.value;
  return [f.column, f.operator, f.value].filter(Boolean).join(' ');
}

/**
 * One line of facts for the chip row of a message (datasets, rows, grain),
 * read from the evidence when the message has one, else from `dataLineage`.
 * Null when neither is there.
 */
export function answerFacts(metadata: {
  evidence?: ReceiptEvidence;
  dataLineage?: { datasets: string[]; rowCount?: number | null; grain: string };
} | undefined): string | null {
  const evidence = metadata?.evidence;
  if (evidence) {
    const queries = evidence.queries ?? [];
    const last = queries.length > 0 ? queries[queries.length - 1] : null;
    const parts = [`${evidence.datasets.length} dataset(s)`];
    if (last) parts.push(`${last.rowCount} rows`);
    if (evidence.grain) parts.push(evidence.grain);
    return parts.join(' · ');
  }
  const lineage = metadata?.dataLineage;
  if (!lineage) return null;
  const parts = [`${lineage.datasets.length} dataset(s)`];
  if (lineage.rowCount != null) parts.push(`${lineage.rowCount} rows`);
  if (lineage.grain) parts.push(lineage.grain);
  return parts.join(' · ');
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box component="section" aria-label={title} sx={{ '& + &': { mt: 2 } }}>
      <Typography variant="overline" component="h4" color="text.secondary" sx={{ display: 'block', lineHeight: 1.8 }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}

const mono = { fontFamily: 'monospace', fontSize: '0.8125rem', overflowWrap: 'anywhere' } as const;

/** A statement with its Copy button; `name` tells several Copy buttons of one list apart. */
export function SqlBlock({ sql, caption, note, name }: { sql: string; caption: string; note?: string | null; name?: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    void navigator.clipboard?.writeText(sql);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <Box sx={{ mt: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Typography variant="caption" color="text.secondary">
          {caption}
        </Typography>
        <Tooltip title={copied ? 'Copied' : 'Copy SQL'}>
          <IconButton aria-label={name ? `Copy SQL: ${name}` : 'Copy SQL'} onClick={handleCopy} sx={{ width: 44, height: 44 }}>
            <CopyIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
      <Box sx={{ borderRadius: 1, overflow: 'hidden', maxWidth: '100%' }}>
        <SyntaxHighlighter
          language="sql"
          style={oneDark}
          wrapLongLines
          customStyle={{ margin: 0, fontSize: '0.8125rem', borderRadius: 4 }}
        >
          {sql}
        </SyntaxHighlighter>
      </Box>
      {note && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5, overflowWrap: 'anywhere' }} data-testid="query-datasets-note">
          {note}
        </Typography>
      )}
    </Box>
  );
}

interface EvidenceReceiptProps {
  evidence?: ReceiptEvidence | null;
  /** Header text; the answer card (DA4.21) shows the receipt as "Details" under "How I read your question". */
  title?: string;
  /** How the answer's steps joined several connections in memory (#649). */
  combines?: readonly StepCombineOutcome[];
  /** The message's executed queries: they say which query datasets a statement reads (#674). */
  executedQueries?: ReadonlyArray<{ id?: string; sql?: string; queryDatasets?: string[] }> | null;
}

/**
 * "How this was answered" (DA4.5, #338): the evidence receipt of a data answer,
 * built in code by the API (`metadata.evidence`, DA4.4). Closed by default;
 * every part with nothing to show is left out. Renders nothing without evidence.
 */
export function EvidenceReceipt({ evidence, title = 'How this was answered', combines = [], executedQueries }: EvidenceReceiptProps) {
  const [open, setOpen] = useState(false);
  const connectionName = useConnectionName();
  if (!evidence) return null;

  const concepts = (evidence.concepts ?? []).filter((c) => c.definition || (c.rulesApplied ?? []).length > 0);
  const metrics = evidence.metrics ?? [];
  const datasets = evidence.datasets ?? [];
  const columns = evidence.columns ?? [];
  const path = evidence.path ?? [];
  const joins = evidence.joins ?? [];
  const filters = evidence.filters ?? [];
  const checks = evidence.checks ?? [];
  const queries = (evidence.queries ?? []).filter((q) => q.sql);
  const verified = evidence.verifiedQuery;
  const namesSources = evidenceSourceKeys(evidence).length > 0;
  const links = combines.flatMap((c) => c.links);
  const matchOf = (j: { relationship?: string; from: string; to: string }) =>
    links.find((l) => l.relationship === j.relationship && l.from === j.from && l.to === j.to);
  /** Where a statement ran, when the model has several connections: its connection, or Knecta for the join of their results. */
  const ranOn = (q: (typeof queries)[number]) =>
    q.sourceKey ? `${connectionName(q.sourceKey)} · ` : namesSources && q.engine === 'duckdb' ? `${JOINED_IN_KNECTA} · ` : '';
  const declared = evidence.source === 'declared';

  const verifiedBy = verified && 'verifiedBy' in verified ? verified.verifiedBy : null;
  const verifiedAt = formatDate(verified?.verifiedAt);
  const verifiedLine = [verifiedBy ? `Verified by ${verifiedBy}` : 'Verified', verifiedAt ? `on ${verifiedAt}` : null]
    .filter(Boolean)
    .join(' ');

  return (
    <Accordion
      expanded={open}
      onChange={(_, next) => setOpen(next)}
      disableGutters
      elevation={0}
      TransitionProps={{ unmountOnExit: true }}
      data-testid="evidence-receipt"
      // A click inside must not select the message in the list around it.
      onClick={(e) => e.stopPropagation()}
      sx={{
        mt: 1.5,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        bgcolor: 'transparent',
        '&::before': { display: 'none' },
      }}
    >
      <AccordionSummary
        expandIcon={<ExpandMoreIcon />}
        sx={{ minHeight: 44, '& .MuiAccordionSummary-content': { my: 1, alignItems: 'center', gap: 1 } }}
      >
        <ReceiptIcon fontSize="small" color="action" aria-hidden />
        <Typography variant="subtitle2" component="span">
          {title}
        </Typography>
      </AccordionSummary>
      <AccordionDetails sx={{ pt: 0 }}>
        {declared && (
          <Box
            role="note"
            data-testid="evidence-declared"
            sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', mb: 2, color: 'text.secondary' }}
          >
            <InfoIcon fontSize="small" sx={{ mt: 0.25 }} aria-hidden />
            <Typography variant="body2">
              <strong>From the model's declaration.</strong> A statement could not be analysed, so this receipt comes
              from the plan, not from the SQL that ran.
            </Typography>
          </Box>
        )}

        {(metrics.length > 0 || concepts.length > 0) && (
          <Part title="Definitions">
            <Stack spacing={1}>
              {concepts.map((c) => (
                <Box key={`concept-${c.name}`}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {c.name}
                  </Typography>
                  {c.definition && (
                    <Typography variant="body2" color="text.secondary">
                      {c.definition}
                    </Typography>
                  )}
                  {(c.rulesApplied ?? []).map((rule, i) => (
                    <Typography key={i} variant="caption" color="text.secondary" component="p">
                      Rule: {rule}
                    </Typography>
                  ))}
                </Box>
              ))}
              {metrics.map((m) => (
                <Box key={`metric-${m.name}`}>
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {m.name}
                    </Typography>
                    <Chip
                      size="small"
                      variant="outlined"
                      color={m.usage === 'verbatim' ? 'success' : 'warning'}
                      label={m.usage === 'verbatim' ? 'used as defined' : 'adapted'}
                    />
                  </Box>
                  <Typography variant="body2" color="text.secondary" sx={mono}>
                    {m.expression}
                  </Typography>
                </Box>
              ))}
            </Stack>
          </Part>
        )}

        {(datasets.length > 0 || columns.length > 0) && (
          <Part title="Data">
            {datasets.length > 0 && (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                {datasets.map((d) => (
                  <Chip key={d} size="small" variant="outlined" label={d} />
                ))}
              </Box>
            )}
            {columns.length > 0 && (
              <Typography variant="body2" color="text.secondary" sx={{ ...mono, mt: datasets.length > 0 ? 1 : 0 }}>
                {columns.join(', ')}
              </Typography>
            )}
          </Part>
        )}

        {(path.length > 0 || joins.length > 0) && (
          <Part title="Joins">
            <Stack spacing={0.5} component="ul" sx={{ m: 0, pl: 2.5 }}>
              {path.map((sentence, i) => (
                <Typography key={`path-${i}`} component="li" variant="body2">
                  {sentence}
                </Typography>
              ))}
              {joins.map((j, i) => (
                <Typography key={`join-${i}`} component="li" variant="body2" sx={path.length > 0 ? { color: 'text.secondary' } : undefined}>
                  {j.from} → {j.to}
                  {j.on && (
                    <>
                      {' '}on <Box component="span" sx={mono}>{j.on}</Box>
                    </>
                  )}
                  {matchOf(j) && (
                    <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                      {JOINED_IN_KNECTA}: {matchText(matchOf(j)!)}
                    </Typography>
                  )}
                </Typography>
              ))}
            </Stack>
          </Part>
        )}

        {(filters.length > 0 || evidence.timeWindow) && (
          <Part title="Filters and time window">
            <Stack spacing={0.5} component="ul" sx={{ m: 0, pl: 2.5 }}>
              {filters.map((f, i) => (
                <Typography key={i} component="li" variant="body2">
                  <Box component="span" sx={mono}>{filterText(f)}</Box>
                  {f.resolvedFrom && FILTER_ORIGIN[f.resolvedFrom] && (
                    <Typography component="span" variant="caption" color="text.secondary">
                      {' '}({FILTER_ORIGIN[f.resolvedFrom]})
                    </Typography>
                  )}
                </Typography>
              ))}
              {evidence.timeWindow && (
                <Typography component="li" variant="body2">
                  Time window: {evidence.timeWindow}
                </Typography>
              )}
            </Stack>
          </Part>
        )}

        {verified && verified.question && (
          <Part title="Verified query">
            <Typography variant="body2">“{verified.question}”</Typography>
            <Typography variant="caption" color="text.secondary">
              {verifiedLine}
            </Typography>
          </Part>
        )}

        {checks.length > 0 && (
          <Part title="Checks">
            <Stack spacing={0.75}>
              {checks.map((c, i) => {
                const display = EVIDENCE_CHECK_DISPLAY[c.outcome] ?? EVIDENCE_CHECK_DISPLAY.inconclusive;
                return (
                  <Box key={i} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                    <Chip size="small" variant="outlined" color={display.color} label={display.label} sx={{ flexShrink: 0 }} />
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2">{checkName(c.name)}</Typography>
                      {c.detail && (
                        <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                          {c.detail}
                        </Typography>
                      )}
                    </Box>
                  </Box>
                );
              })}
            </Stack>
          </Part>
        )}

        {queries.length > 0 && (
          <Part title={queries.length === 1 ? 'SQL' : `SQL (${queries.length} statements)`}>
            {queries.map((q, i) => (
              <SqlBlock
                key={i}
                sql={q.sql}
                caption={`${ranOn(q)}${q.rowCount.toLocaleString()} ${q.rowCount === 1 ? 'row' : 'rows'}${q.truncated ? ' (truncated)' : ''}`}
                note={queryDatasetsNote(queryDatasetsOfStatement(q, executedQueries))}
              />
            ))}
          </Part>
        )}
      </AccordionDetails>
    </Accordion>
  );
}
