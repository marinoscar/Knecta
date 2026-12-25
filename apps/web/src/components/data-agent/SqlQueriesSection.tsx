// The Insights panel's "SQL queries" section (DA4.20, #353): every statement
// that ran, with Copy on each and Copy all for the answer. A research message
// groups them by finding; probe, corroboration and reconcile queries sit under
// "Supporting queries". Colours come from the theme (sqlHighlightStyle).
import { useEffect, useMemo, useState } from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Chip,
  Typography,
  useTheme,
} from '@mui/material';
import { Check, Code, ContentCopy, ExpandMore } from '@mui/icons-material';
import { Light as SyntaxHighlighter } from 'react-syntax-highlighter';
import sql from 'react-syntax-highlighter/dist/esm/languages/hljs/sql';
import { sqlHighlightStyle } from '../benchmarks/trial/sqlHighlightStyle';
import {
  COMBINE_NOTE,
  JOINED_NOTE,
  ORIGIN_LABELS,
  buildCopyAllText,
  copyTextOf,
  describeQueryResult,
  kindLabelOf,
  needsCombineNote,
  queryDatasetsNote,
  type SqlQueriesView,
  type SqlQueryEntry,
} from './executedQueries';
import { EXPLORATION_NOTE } from './investigation';
import { useConnectionName } from './ConnectionNames';

SyntaxHighlighter.registerLanguage('sql', sql);

/** Lines past which the code block offers "Show all" (it scrolls either way). */
const COLLAPSED_LINES = 12;
const COLLAPSED_MAX_HEIGHT = 240;

const touch = { minHeight: 44, minWidth: 44 } as const;

/** Writes inside the click handler (the browser requires a user gesture), then shows "Copied" for 2 s. */
function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = (text: string) => {
    try {
      const p = navigator.clipboard?.writeText(text);
      setCopied(true);
      p?.catch(() => setCopied(false));
    } catch {
      setCopied(false);
    }
  };
  return [copied, copy];
}

function dialectLabel(entry: SqlQueryEntry): string | null {
  if (entry.engine === 'duckdb') return 'DuckDB';
  if (!entry.dialect) return null;
  const known: Record<string, string> = {
    postgresql: 'PostgreSQL',
    postgres: 'PostgreSQL',
    mysql: 'MySQL',
    sqlserver: 'SQL Server',
    mssql: 'SQL Server',
    snowflake: 'Snowflake',
    databricks: 'Databricks',
    bigquery: 'BigQuery',
    redshift: 'Redshift',
    oracle: 'Oracle',
    duckdb: 'DuckDB',
  };
  return known[entry.dialect.toLowerCase()] ?? entry.dialect;
}

function SqlCode({ code, label }: { code: string; label: string }) {
  const theme = useTheme();
  const style = useMemo(() => sqlHighlightStyle(theme), [theme]);
  const [expanded, setExpanded] = useState(false);
  const long = code.split('\n').length > COLLAPSED_LINES;
  return (
    <Box>
      <Box
        role="region"
        aria-label={`SQL of ${label}`}
        tabIndex={0}
        data-testid="sql-code"
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          bgcolor: 'action.hover',
          overflow: 'auto',
          maxHeight: expanded ? 'none' : COLLAPSED_MAX_HEIGHT,
          '& pre': { m: 0 },
          '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineStyle: 'solid' },
        }}
      >
        <SyntaxHighlighter
          language="sql"
          style={style}
          customStyle={{ margin: 0, padding: 12, background: 'transparent', fontSize: '0.8rem' }}
          wrapLongLines
        >
          {code}
        </SyntaxHighlighter>
      </Box>
      {long && (
        <Button size="small" onClick={() => setExpanded((v) => !v)} sx={{ ...touch, mt: 0.5 }} aria-expanded={expanded}>
          {expanded ? 'Show less' : 'Show all'}
        </Button>
      )}
    </Box>
  );
}

/**
 * In a finding group the heading already names the sub-question, so an entry
 * labelled with it shows its step instead; the Copy button keeps the full name.
 */
function shortLabel(entry: SqlQueryEntry, groupSubtitle: string | null | undefined, index: number): string {
  if (!groupSubtitle || entry.label !== groupSubtitle) return entry.label;
  return entry.stepId != null ? `Step ${entry.stepId}` : `Query ${index + 1}`;
}

function QueryEntry({ entry, displayLabel }: { entry: SqlQueryEntry; displayLabel?: string }) {
  const [copied, copy] = useCopy();
  const origin = ORIGIN_LABELS[entry.origin];
  const dialect = dialectLabel(entry);
  const meta = describeQueryResult(entry);
  const connectionName = useConnectionName();
  const reads = queryDatasetsNote(entry.queryDatasets);
  return (
    <Box sx={{ py: 1 }} data-testid="sql-query-entry">
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
        <Typography variant="body2" sx={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>
          {displayLabel ?? entry.label}
        </Typography>
        <Button
          size="small"
          variant="outlined"
          startIcon={copied ? <Check fontSize="small" /> : <ContentCopy fontSize="small" />}
          onClick={() => copy(copyTextOf(entry))}
          aria-label={`Copy SQL: ${entry.label}`}
          sx={{ ...touch, flexShrink: 0 }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 1 }}>
        <Chip size="small" variant="outlined" label={kindLabelOf(entry)} />
        {entry.sourceKey && <Chip size="small" variant="outlined" label={connectionName(entry.sourceKey)} data-testid="query-connection" />}
        {origin && <Chip size="small" variant="outlined" color={entry.origin === 'repaired' ? 'warning' : 'info'} label={origin} />}
        {dialect && <Chip size="small" variant="outlined" label={dialect} />}
      </Box>
      {entry.kind === 'exploration' && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
          {EXPLORATION_NOTE}
        </Typography>
      )}
      {(entry.joinedOn ?? []).map((line) => (
        <Typography key={line} variant="body2" color="text.secondary" sx={{ mb: 1, overflowWrap: 'anywhere' }} data-testid="query-joined-on">
          Joined on {line}
        </Typography>
      ))}
      <SqlCode code={entry.standaloneSql || entry.sql} label={entry.label} />
      {entry.standaloneSql && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
          One statement for your database: the earlier queries as named subqueries, then this step.
        </Typography>
      )}
      {reads && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5, overflowWrap: 'anywhere' }} data-testid="query-datasets-note">
          {reads}
        </Typography>
      )}
      {needsCombineNote(entry) && (
        <Alert severity="info" variant="outlined" sx={{ mt: 1, py: 0, '& .MuiAlert-message': { typography: 'caption' } }}>
          {entry.joined ? JOINED_NOTE : COMBINE_NOTE}
        </Alert>
      )}
      {(meta || entry.error) && (
        <Typography variant="caption" color={entry.error ? 'error' : 'text.secondary'} sx={{ display: 'block', mt: 0.5, wordBreak: 'break-word' }}>
          {[meta, entry.error].filter(Boolean).join(' · ')}
        </Typography>
      )}
    </Box>
  );
}

function SupportingQueries({ entries, groupSubtitle }: { entries: SqlQueryEntry[]; groupSubtitle?: string | null }) {
  if (!entries.length) return null;
  return (
    <Accordion disableGutters elevation={0} sx={{ '&:before': { display: 'none' }, bgcolor: 'transparent' }}>
      <AccordionSummary expandIcon={<ExpandMore />} sx={{ px: 0, minHeight: 44, '& .MuiAccordionSummary-content': { my: 0.5, alignItems: 'center', gap: 1 } }}>
        <Typography variant="body2" color="text.secondary">
          Supporting queries
        </Typography>
        <Chip size="small" variant="outlined" label={entries.length} />
      </AccordionSummary>
      <AccordionDetails sx={{ px: 0, py: 0 }}>
        {entries.map((e, i) => (
          <QueryEntry key={e.key} entry={e} displayLabel={shortLabel(e, groupSubtitle, i)} />
        ))}
      </AccordionDetails>
    </Accordion>
  );
}

export interface SqlQueriesSectionProps {
  view: SqlQueriesView;
  /** All entries in run order, for Copy all. */
  entries: SqlQueryEntry[];
}

export function SqlQueriesSection({ view, entries }: SqlQueriesSectionProps) {
  const [copiedAll, copyAll] = useCopy();
  const connectionName = useConnectionName();
  const copyAllText = useMemo(() => buildCopyAllText(entries, connectionName), [entries, connectionName]);
  return (
    <Box sx={{ p: 2 }} data-testid="sql-queries-section" data-insights-section="sql">
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
        <Code sx={{ fontSize: 18, color: 'text.secondary' }} />
        <Typography variant="subtitle2" fontWeight={600} component="h3">
          SQL queries
        </Typography>
        <Chip size="small" label={view.total} variant="outlined" />
        <Box sx={{ flex: 1 }} />
        {copyAllText && (
          <Button
            size="small"
            variant="outlined"
            onClick={() => copyAll(copyAllText)}
            startIcon={copiedAll ? <Check fontSize="small" /> : <ContentCopy fontSize="small" />}
            sx={touch}
          >
            {copiedAll ? 'Copied' : 'Copy all'}
          </Button>
        )}
      </Box>

      {!view.research ? (
        <>
          {view.main.map((e) => (
            <QueryEntry key={e.key} entry={e} />
          ))}
          <SupportingQueries entries={view.supporting} />
        </>
      ) : (
        <>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
            Grouped by finding. Supporting queries are collapsed.
          </Typography>
          {view.groups.map((g) => (
            <Accordion
              key={g.key}
              disableGutters
              elevation={0}
              sx={{ '&:before': { display: 'none' }, bgcolor: 'transparent', borderTop: 1, borderColor: 'divider' }}
              data-testid="sql-query-group"
              // "View queries" of a report finding opens this group (DA4.16, insightsFocus.ts)
              data-insights-finding={g.key}
            >
              <AccordionSummary
                expandIcon={<ExpandMore />}
                sx={{ px: 0, minHeight: 44, '& .MuiAccordionSummary-content': { my: 0.75, minWidth: 0 } }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <Typography variant="body2" fontWeight={600}>
                      {g.title}
                    </Typography>
                    <Chip size="small" variant="outlined" label={g.main.length + g.supporting.length} />
                    {[...g.main, ...g.supporting].some((e) => e.engine === 'duckdb') && (
                      <Chip size="small" variant="outlined" label="DuckDB" />
                    )}
                  </Box>
                  {g.subtitle && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', wordBreak: 'break-word' }}>
                      {g.subtitle}
                    </Typography>
                  )}
                </Box>
              </AccordionSummary>
              <AccordionDetails sx={{ px: 0, pt: 0 }}>
                {g.main.map((e, i) => (
                  <QueryEntry key={e.key} entry={e} displayLabel={shortLabel(e, g.subtitle, i)} />
                ))}
                <SupportingQueries entries={g.supporting} groupSubtitle={g.subtitle} />
              </AccordionDetails>
            </Accordion>
          ))}
        </>
      )}
    </Box>
  );
}
