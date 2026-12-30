/**
 * The `regeneration` block of a run report (SMQ.16): what the run covered,
 * how the merge treated each element (added, replaced, unchanged, proposals,
 * kept rejected, no longer generated, column missing, not regenerated),
 * renamed datasets and the ontologies now out of date. Counts first; the
 * element ids of each outcome open on demand. Names and counts only.
 */
import { Accordion, AccordionDetails, AccordionSummary, Alert, AlertTitle, Box, Chip, Link, Paper, Typography } from '@mui/material';
import { ExpandMore as ExpandIcon } from '@mui/icons-material';
import { Link as RouterLink } from 'react-router-dom';
import type { RegenerationReport } from '../../../services/semanticModelRegeneration';
import { HiddenOutOfDate } from '../../ontologies/build/OutOfDateOntologyNotice';
import { runTableWords } from '../queryEntries';

type Outcome = keyof RegenerationReport['items'];

/** Outcome words, in the order shown, and whether it asks for attention. */
export const MERGE_OUTCOMES: { key: Outcome; count: keyof RegenerationReport['merge']; label: string; help: string; attention?: boolean }[] = [
  { key: 'added', count: 'added', label: 'Added', help: 'New elements, waiting for review.' },
  { key: 'replaced', count: 'replaced', label: 'Replaced', help: 'Elements still waiting for review that nobody edited, replaced by the new version.' },
  { key: 'unchanged', count: 'unchanged', label: 'Unchanged', help: 'The run produced the same element.' },
  { key: 'proposals', count: 'proposals', label: 'New versions to compare', help: 'Accepted or edited elements kept as they are; the new version waits as a proposal.', attention: true },
  { key: 'keptRejected', count: 'keptRejected', label: 'Kept rejected', help: 'Elements you rejected stay out of the model.' },
  { key: 'noLongerGenerated', count: 'noLongerGenerated', label: 'No longer generated', help: 'Kept, but the run did not produce them again.', attention: true },
  { key: 'columnMissing', count: 'columnMissing', label: 'Column missing', help: 'Fields whose column is gone from the table. Kept and flagged, never deleted.', attention: true },
  { key: 'notRegenerated', count: 'notRegenerated', label: 'Not regenerated', help: 'Tables in scope whose table of the database failed again; left as they were.', attention: true },
];

const SCOPE_WORDS: Record<RegenerationReport['scope'], string> = {
  datasets: 'Regenerated tables',
  failed_tables: 'Retried failed tables',
  new_tables: 'Added new tables',
  context_change: 'Updated what the changed context affects',
};

/** `field:orders.status` → `orders.status (field)`. */
export function elementIdWords(id: string): string {
  const i = id.indexOf(':');
  if (i < 0 || id.startsWith('+')) return id;
  return `${id.slice(i + 1)} (${id.slice(0, i)})`;
}

export function RegenerationSummary({ report }: { report: RegenerationReport }) {
  const scopeList = report.scope === 'datasets' || report.scope === 'context_change' ? report.datasets : report.tables;
  const attention = MERGE_OUTCOMES.filter((o) => o.attention && (report.merge[o.count] ?? 0) > 0);
  return (
    <Paper variant="outlined" component="section" aria-labelledby="regeneration-summary-title" sx={{ p: { xs: 2, sm: 2.5 }, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        <Typography id="regeneration-summary-title" variant="subtitle1" component="h2">
          {SCOPE_WORDS[report.scope]}
        </Typography>
        <Chip size="small" label={`Version ${report.baseModelVersion} → ${report.modelVersion}`} />
        {report.includeMetrics && <Chip size="small" variant="outlined" label="Metrics proposed again" />}
      </Box>
      {scopeList.length > 0 && (
        <Typography variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
          {scopeList.map(runTableWords).join(', ')}
        </Typography>
      )}

      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' }, gap: 1.5 }}>
        {MERGE_OUTCOMES.map((o) => (
          <Box key={o.key} sx={{ minWidth: 0 }}>
            <Typography component="dt" variant="caption" color="text.secondary">
              {o.label}
            </Typography>
            <Typography component="dd" variant="h6" sx={{ m: 0, color: o.attention && (report.merge[o.count] ?? 0) > 0 ? 'warning.main' : undefined }}>
              {(report.merge[o.count] ?? 0).toLocaleString('en-US')}
            </Typography>
          </Box>
        ))}
      </Box>

      {attention.length > 0 && (
        <Alert severity="warning">
          <AlertTitle>Needs your attention</AlertTitle>
          <Box component="ul" sx={{ m: 0, pl: 2 }}>
            {attention.map((o) => (
              <li key={o.key}>
                {o.label}: {report.merge[o.count].toLocaleString('en-US')}. {o.help}
              </li>
            ))}
          </Box>
        </Alert>
      )}

      {report.renamed.length > 0 && (
        <Typography variant="body2">
          Renamed to avoid a clash:{' '}
          {report.renamed.map((r, i) => (
            <span key={`${r.from}:${r.to}`}>
              {i > 0 && ', '}
              <code>{r.from}</code> → <code>{r.to}</code>
            </span>
          ))}
        </Typography>
      )}

      {report.outOfDateOntologies.length > 0 && (
        <Alert severity="info">
          <AlertTitle>Ontologies now out of date</AlertTitle>
          They were built from the model before this change. Rebuild each one to use it:{' '}
          {report.outOfDateOntologies.map((o, i) => (
            <span key={o.id}>
              {i > 0 && ', '}
              <Link component={RouterLink} to={`/ontologies/${o.id}`}>
                {o.name}
              </Link>
            </span>
          ))}
        </Alert>
      )}
      <HiddenOutOfDate count={report.outOfDateOntologiesHidden} waitingFor="the change" />

      {MERGE_OUTCOMES.filter((o) => (report.items[o.key]?.length ?? 0) > 0).map((o) => (
        <Accordion key={o.key} disableGutters variant="outlined" sx={{ '&:before': { display: 'none' } }}>
          <AccordionSummary expandIcon={<ExpandIcon aria-hidden />} sx={{ minHeight: 44 }}>
            <Typography variant="body2">
              {o.label} ({(report.merge[o.count] ?? 0).toLocaleString('en-US')})
            </Typography>
          </AccordionSummary>
          <AccordionDetails>
            <Typography variant="caption" color="text.secondary" component="p" sx={{ mb: 1 }}>
              {o.help}
            </Typography>
            <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
              {report.items[o.key]!.map((id) => (
                <Typography component="li" variant="body2" key={id} sx={{ fontFamily: id.startsWith('+') ? undefined : 'monospace', overflowWrap: 'anywhere' }}>
                  {elementIdWords(id)}
                </Typography>
              ))}
            </Box>
          </AccordionDetails>
        </Accordion>
      ))}
    </Paper>
  );
}
