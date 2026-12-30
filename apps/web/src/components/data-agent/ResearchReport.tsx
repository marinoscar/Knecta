import { useId, useState, type ReactNode } from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  Chip,
  Link,
  Typography,
} from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { alpha } from '@mui/material/styles';
import {
  Code as CodeIcon,
  ExpandMore as ExpandMoreIcon,
  InfoOutlined as InfoIcon,
  TravelExploreOutlined as ResearchIcon,
} from '@mui/icons-material';
import type { DataChatMessage } from '../../types';
import { StatusChip } from '../../ui';
import { ChartPanel } from './ChartPanel';
import { EvidenceReceipt } from './EvidenceReceipt';
import { ExplorationList } from './ExplorationList';
import { ResearchBriefCard } from './ResearchBriefCard';
import { AnswerModelName } from './answerModel';
import { ConnectionsChip } from './ConnectionsChip';
import { LinkNotCheckedHelp } from './SourceRefusalNote';
import {
  FINDING_STATUS_CHIP,
  NO_DATA_YET_HELP,
  hasUncheckedLinkRefusal,
  hasUnmappedRefusal,
  ontologyBusinessViewPath,
  researchFacts,
  stoppedByText,
  unansweredReasonText,
  type ReportFindingView,
  type ResearchReportView,
} from './researchView';

interface ResearchReportProps {
  view: ResearchReportView;
  /** Renders Markdown with the chat's renderers. */
  renderMarkdown: (text: string) => ReactNode;
  /** `metadata.durationMs`, when the report has no totals (the shared page). */
  durationMs?: number | null;
  /** Opens the Insights panel at this finding's queries; the link is hidden without it. */
  onViewFindingQueries?: (findingId: string) => void;
  /**
   * The chat's ontology, given only where the viewer may open ontologies (needs a router):
   * the note under unmapped concepts then links to its business view (#508).
   */
  ontologyId?: string;
  /** The connections the research read, when more than one (#649). */
  connections?: readonly string[];
  /** The report's message metadata, for the name of the model that wrote it (#1394). */
  metadata?: DataChatMessage['metadata'];
  /** The chat's semantic model, given only to someone who may check its relationships (needs a router; #649). */
  checkModelId?: string;
  /** The message's executed queries: they say which query datasets a finding's statement reads (#674). */
  executedQueries?: ReadonlyArray<{ id?: string; sql?: string; queryDatasets?: string[] }> | null;
}

function Section({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} data-testid={testId} sx={{ mt: 2.5 }}>
      <Typography id={id} variant="subtitle1" component="h3" sx={{ fontWeight: 600, mb: 1 }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}

function FindingItem({
  finding,
  onViewQueries,
  executedQueries,
}: {
  finding: ReportFindingView;
  onViewQueries?: (findingId: string) => void;
  executedQueries?: ResearchReportProps['executedQueries'];
}) {
  const [open, setOpen] = useState(finding.primary);
  const summaryId = useId();
  const detailsId = useId();
  const chip = FINDING_STATUS_CHIP[finding.status] ?? FINDING_STATUS_CHIP.inconclusive;
  const rows =
    finding.rowCount !== null
      ? `${finding.rowCount.toLocaleString()} ${finding.rowCount === 1 ? 'row' : 'rows'}${finding.truncated ? ' (truncated)' : ''}`
      : null;
  return (
    <Accordion
      expanded={open}
      onChange={(_, next) => setOpen(next)}
      disableGutters
      elevation={0}
      TransitionProps={{ unmountOnExit: true }}
      data-testid="report-finding"
      data-status={finding.status}
      onClick={(e) => e.stopPropagation()}
      sx={{ bgcolor: 'transparent', borderTop: 1, borderColor: 'divider', '&::before': { display: 'none' } }}
    >
      <AccordionSummary
        id={summaryId}
        aria-controls={detailsId}
        expandIcon={<ExpandMoreIcon />}
        sx={{ px: 0, minHeight: 44, '& .MuiAccordionSummary-content': { my: 1, minWidth: 0 } }}
      >
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Typography variant="body2" component="span" sx={{ fontWeight: 600 }}>
              Finding {finding.number}
            </Typography>
            <StatusChip status={chip.status} label={chip.label} />
            {finding.primary && <Chip size="small" variant="outlined" label="Answers the question" />}
          </Box>
          <Typography variant="body1" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
            {finding.statement}
          </Typography>
          {finding.subQuestionText && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
              {finding.subQuestionText}
            </Typography>
          )}
        </Box>
      </AccordionSummary>
      <AccordionDetails id={detailsId} sx={{ px: 0, pt: 0 }}>
        {finding.reason && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1, overflowWrap: 'anywhere' }}>
            {finding.status === 'confirmed' ? finding.reason : `Why: ${unansweredReasonText(finding.reason)}`}
          </Typography>
        )}
        {finding.chart && <ChartPanel chartSpec={finding.chart} />}
        {!finding.chart && (rows || finding.columns.length > 0) && (
          <Typography variant="body2" color="text.secondary" data-testid="report-finding-shape">
            {[rows, finding.columns.length > 0 ? `Columns: ${finding.columns.join(', ')}` : null].filter(Boolean).join(' · ')}
          </Typography>
        )}
        <EvidenceReceipt evidence={finding.evidence} title="Evidence" executedQueries={executedQueries} />
        <ExplorationList groups={[{ key: finding.key, subQuestionText: null, entries: finding.exploration }]} />
        {onViewQueries && finding.id && finding.queryCount > 0 && (
          <Button
            size="small"
            variant="outlined"
            startIcon={<CodeIcon />}
            onClick={(e) => {
              e.stopPropagation();
              onViewQueries(finding.id!);
            }}
            sx={{ mt: 1.5, minHeight: 44 }}
            data-testid="report-finding-queries"
          >
            View queries ({finding.queryCount})
          </Button>
        )}
      </AccordionDetails>
    </Accordion>
  );
}

/**
 * The report of a Deep research answer (DA4.16, #349): the "Deep research"
 * label with duration, queries and model calls; why the run stopped when it
 * stopped early; the direct answer; "What we found" with one expandable row
 * per finding (status, statement, chart, evidence, a link to its queries);
 * "What we could not answer"; "Assumptions"; "Outside context". Rendered the
 * same from the stream, after a reload and on the shared page.
 */
export function ResearchReport({ view, renderMarkdown, durationMs, onViewFindingQueries, ontologyId, connections = [], metadata, checkModelId, executedQueries }: ResearchReportProps) {
  const facts = researchFacts(view, durationMs);
  const stopped = stoppedByText(view.stoppedBy);
  const confirmed = view.findings.filter((f) => f.status === 'confirmed').length;
  const briefSummaryId = useId();
  const briefDetailsId = useId();

  return (
    <Box data-testid="research-report">
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 1.5 }} data-testid="research-label">
        <Chip
          size="small"
          color="secondary"
          variant="outlined"
          icon={<ResearchIcon aria-hidden />}
          label="Deep research"
        />
        {view.findings.length > 0 && (
          <StatusChip
            status={confirmed === view.findings.length ? 'succeeded' : 'partial'}
            label={`${confirmed} of ${view.findings.length} ${view.findings.length === 1 ? 'finding' : 'findings'} confirmed`}
          />
        )}
        <ConnectionsChip sourceKeys={connections} />
        {facts.length > 0 && (
          <Typography variant="caption" color="text.secondary" component="span">
            {facts.join(' · ')}
          </Typography>
        )}
        <AnswerModelName metadata={metadata} />
      </Box>

      {stopped && (
        <Box
          role="note"
          data-testid="research-stopped-by"
          sx={{
            display: 'flex',
            gap: 1,
            alignItems: 'flex-start',
            mb: 1.5,
            px: 1.5,
            py: 1,
            borderRadius: 1,
            borderLeft: 4,
            borderColor: 'info.main',
            bgcolor: (t) => alpha(t.palette.info.main, t.palette.mode === 'dark' ? 0.14 : 0.08),
          }}
        >
          <InfoIcon fontSize="small" sx={{ color: 'info.main', mt: 0.25 }} aria-hidden />
          <Typography variant="body2">{stopped}</Typography>
        </Box>
      )}

      {view.lead && <Box data-testid="research-lead">{renderMarkdown(view.lead)}</Box>}

      {view.findings.length > 0 && (
        <Section title="What we found" testId="report-findings">
          {view.findings.map((f) => (
            <FindingItem key={f.key} finding={f} onViewQueries={onViewFindingQueries} executedQueries={executedQueries} />
          ))}
        </Section>
      )}

      <Section title="What we could not answer" testId="report-unanswered">
        {view.unanswered.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            Nothing.
          </Typography>
        ) : (
          <Box component="ul" sx={{ m: 0, pl: 3 }}>
            {view.unanswered.map((u, i) => (
              <Typography key={i} component="li" variant="body2" sx={{ mb: 0.5, overflowWrap: 'anywhere' }}>
                <Box component="span" sx={{ fontWeight: 600 }}>
                  {u.what}
                </Box>
                : {unansweredReasonText(u.reason)}
              </Typography>
            ))}
          </Box>
        )}
        {hasUnmappedRefusal(view.unanswered) && (
          <Typography variant="body2" color="text.secondary" data-testid="report-unmapped-help" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
            {NO_DATA_YET_HELP}
            {ontologyId && (
              <>
                {' '}
                <Link
                  component={RouterLink}
                  to={ontologyBusinessViewPath(ontologyId)}
                  sx={{ display: 'inline-block', py: { xs: 1.25, sm: 0 } }}
                >
                  Open the ontology
                </Link>
              </>
            )}
          </Typography>
        )}
        {hasUncheckedLinkRefusal(view.unanswered) && (
          <Box data-testid="report-unchecked-link-help" sx={{ color: 'text.secondary' }}>
            <LinkNotCheckedHelp metadata={undefined} checkModelId={checkModelId} />
          </Box>
        )}
      </Section>

      <ExplorationList groups={view.otherExploration} />

      {view.assumptions.length > 0 && (
        <Section title="Assumptions" testId="report-assumptions">
          <Box component="ul" sx={{ m: 0, pl: 3 }}>
            {view.assumptions.map((a, i) => (
              <Typography key={i} component="li" variant="body2" sx={{ mb: 0.5, overflowWrap: 'anywhere' }}>
                {a}
              </Typography>
            ))}
          </Box>
        </Section>
      )}

      {view.outsideContext && (
        <Section title="Outside context" testId="report-outside-context">
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mb: 1 }}>
            From a web search, not from your data.
          </Typography>
          {renderMarkdown(view.outsideContext.replace(/^_From a web search[^\n]*_\s*/i, ''))}
        </Section>
      )}

      {view.brief && (
        <Accordion
          disableGutters
          elevation={0}
          TransitionProps={{ unmountOnExit: true }}
          onClick={(e) => e.stopPropagation()}
          sx={{ mt: 2, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'transparent', '&::before': { display: 'none' } }}
        >
          <AccordionSummary id={briefSummaryId} aria-controls={briefDetailsId} expandIcon={<ExpandMoreIcon />} sx={{ minHeight: 44 }}>
            <Typography variant="subtitle2" component="span">
              Research brief
            </Typography>
          </AccordionSummary>
          <AccordionDetails id={briefDetailsId} sx={{ pt: 0 }}>
            <ResearchBriefCard brief={view.brief} embedded />
          </AccordionDetails>
        </Accordion>
      )}
    </Box>
  );
}
