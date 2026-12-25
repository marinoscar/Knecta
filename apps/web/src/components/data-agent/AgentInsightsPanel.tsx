import { useState, useMemo } from 'react';
import {
  Box,
  Typography,
  IconButton,
  Divider,
  Chip,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  Button,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {
  ChevronRight,
  AccessTime,
  FormatListNumbered,
  RadioButtonUnchecked,
  Loop,
  CheckCircle,
  Error,
  AccountTree,
  TravelExplore,
  SmartToy,
  Close,
  ExpandMore,
  Storage,
} from '@mui/icons-material';
import type { DataChatMessage, DataAgentStreamEvent, StepCombineOutcome } from '../../types';
import {
  extractPlan,
  extractStepStatuses,
  extractPhaseDetails,
  extractLiveTokens,
  extractJoinPlan,
  extractDiscovery,
  extractRouting,
  describeEscalationReason,
  describeRouting,
  formatDuration,
  formatTokenCount,
  formatDurationMs,
  formatRetrievalScore,
  extractLiveExecutedQueries,
  extractLiveSubQuestions,
} from './insightsUtils';
import {
  buildSqlQueriesView,
  entriesFromExecutedQueries,
  entriesFromTraceQueries,
  type SqlQueryLabelContext,
} from './executedQueries';
import { SqlQueriesSection } from './SqlQueriesSection';
import { GroundingSection } from './GroundingSection';
import { PeriodCoverageSection } from './PeriodCoverageSection';
import { RequirementsSection } from './RequirementsSection';
import { JOINED_IN_KNECTA, answeringSteps, combinesOf, connectionsRead, livePartsOf, matchText, partsOf } from './answerSources';
import { MessageConnectionNames } from './ConnectionNames';
import { ConnectionsChip } from './ConnectionsChip';
import { useElapsedTimer } from '../../hooks/useElapsedTimer';
import { useMessageInsights } from '../../hooks/useMessageInsights';
import { JoinGraphDialog } from './JoinGraphDialog';
import { LlmTracesSection } from './LlmTracesSection';
import type { PhaseDetailWithTiming } from './traceInsightsParser';
import { verificationMessageDisplay } from './verificationStatus';
import { VerificationChecks } from './VerificationChecks';
import { INVESTIGATION_FALLBACK_NOTE, investigationView } from './investigation';
import { useInsightsSections, type InsightsSectionKey } from './insightsPrefs';
import { MessageDiagnosticsButton } from '../diagnostics/MessageDiagnosticsButton';

type InsightsSections = ReturnType<typeof useInsightsSections>;

const tileIcon = { fontSize: 16, color: 'text.secondary' } as const;

/**
 * The joins of an answer as sentences: the declared relationship's name from
 * the join plan, else the lineage's join condition. Never invents a relationship.
 * One between two connections says how its keys matched in memory (#649).
 */
export function describeJoins(
  joinPlan: { joinPaths?: Array<{ edges?: Array<{ fromDataset: string; toDataset: string; relationshipName?: string }> }> } | null | undefined,
  dataLineage: { joins?: Array<{ from: string; to: string; on: string }> } | null | undefined,
  combines: readonly StepCombineOutcome[] = [],
): string[] {
  const out: string[] = [];
  for (const path of joinPlan?.joinPaths ?? []) {
    for (const e of path.edges ?? []) {
      const link = combines.flatMap((c) => c.links).find((l) => l.relationship === e.relationshipName);
      const s = (e.relationshipName
        ? `${e.fromDataset} → ${e.toDataset}, joined on the declared relationship "${e.relationshipName}"`
        : `${e.fromDataset} → ${e.toDataset}, joined on a declared relationship`) + (link ? `. ${JOINED_IN_KNECTA}: ${matchText(link)}` : '');
      if (!out.includes(s)) out.push(s);
    }
  }
  if (out.length > 0) return out;
  for (const j of dataLineage?.joins ?? []) {
    const s = `${j.from} → ${j.to}, joined on ${j.on}`;
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * One collapsible group of the panel (#357). Its open state is remembered per
 * user; the content stays mounted, so a closed group is still in the page.
 */
function InsightsGroup({
  id,
  title,
  hint,
  sections,
  children,
}: {
  id: InsightsSectionKey;
  title: string;
  hint?: string | null;
  sections: InsightsSections;
  children: React.ReactNode;
}) {
  const expanded = sections.isOpen(id);
  return (
    <>
      <Divider />
      <Accordion
        expanded={expanded}
        onChange={(_e, open) => sections.setOpen(id, open)}
        disableGutters
        elevation={0}
        square
        data-testid={`insights-group-${id}`}
        sx={{ '&:before': { display: 'none' }, bgcolor: 'transparent' }}
      >
        <AccordionSummary
          expandIcon={<ExpandMore />}
          aria-controls={`insights-${id}-content`}
          id={`insights-${id}-header`}
          sx={{
            px: 2,
            minHeight: 44,
            '&.Mui-expanded': { minHeight: 44 },
            '& .MuiAccordionSummary-content': { my: 1, alignItems: 'center', gap: 1, minWidth: 0 },
          }}
        >
          <Typography variant="subtitle2" component="h3" fontWeight={600}>
            {title}
          </Typography>
          {hint && (
            <Typography variant="caption" color="text.secondary" noWrap sx={{ minWidth: 0 }}>
              {hint}
            </Typography>
          )}
        </AccordionSummary>
        <AccordionDetails id={`insights-${id}-content`} sx={{ p: 0 }}>
          {children}
        </AccordionDetails>
      </Accordion>
    </>
  );
}

/** A summary tile: label over value. */
function StatTile({ icon, label, value, wide }: { icon: React.ReactNode; label: string; value: string; wide?: boolean }) {
  return (
    <Box
      data-testid="insights-tile"
      sx={{
        bgcolor: 'action.hover',
        borderRadius: 1,
        px: 1.5,
        py: 1,
        flex: wide ? '1 1 100%' : '1 1 45%',
        minWidth: wide ? 0 : 120,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.5 }}>
        {icon}
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
      </Box>
      <Typography variant="body2" fontWeight="medium" sx={{ overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
    </Box>
  );
}

interface AgentInsightsPanelProps {
  messages: DataChatMessage[];
  streamEvents: DataAgentStreamEvent[];
  isStreaming: boolean;
  onClose: () => void;
  selectedMessageId?: string;
  chatId?: string;
  /**
   * Offer "Download diagnostics" for the answer shown (DIAG.6): the owner's
   * chat, with `features.diagnostics.enabled` on. Never on a shared view.
   */
  diagnosticsEnabled?: boolean;
}

/** The Insights panel; an answer over several connections names them by the labels it stored (#649). */
export function AgentInsightsPanel(props: AgentInsightsPanelProps) {
  const assistants = props.messages.filter((m) => m.role === 'assistant');
  const shown = assistants.find((m) => m.id === props.selectedMessageId) ?? assistants[assistants.length - 1];
  return (
    <MessageConnectionNames sources={shown?.metadata?.sourcesUsed}>
      <InsightsPanelBody {...props} />
    </MessageConnectionNames>
  );
}

function InsightsPanelBody({
  messages,
  streamEvents,
  isStreaming,
  onClose,
  selectedMessageId,
  chatId,
  diagnosticsEnabled = false,
}: AgentInsightsPanelProps) {
  // Resolve target message: selected or last assistant message
  const lastAssistantMessage = messages.filter((m) => m.role === 'assistant').pop();
  const targetMessage = useMemo(() => {
    if (selectedMessageId) {
      return messages.find((m) => m.id === selectedMessageId) ?? lastAssistantMessage;
    }
    return lastAssistantMessage;
  }, [selectedMessageId, messages, lastAssistantMessage]);

  // Find the user question that preceded the target message
  const userQuestion = useMemo(() => {
    if (!targetMessage) return null;
    const idx = messages.findIndex((m) => m.id === targetMessage.id);
    if (idx > 0 && messages[idx - 1].role === 'user') {
      return messages[idx - 1].content;
    }
    return null;
  }, [targetMessage, messages]);

  // Mode detection
  const isLiveMode = isStreaming && targetMessage?.status === 'generating';
  const metadata = !isLiveMode ? targetMessage?.metadata : null;

  // Fetch and derive insights from traces (history mode only)
  const { traces, insights, isLoading: insightsLoading } = useMessageInsights({
    chatId,
    messageId: targetMessage?.id,
    metadata,
    enabled: !isLiveMode && !!targetMessage,
  });

  // The steps that only read an input for a join in memory (#649): no steps of the plan of their own.
  // The Planner's trace does not know them, so the stored plan leads when there are any.
  const parts = useMemo(
    () => (isLiveMode ? livePartsOf(streamEvents) : partsOf(metadata?.stepResults, metadata?.plan?.steps, metadata?.joinPlan?.steps)),
    [isLiveMode, streamEvents, metadata],
  );
  const storedPlan = !isLiveMode && parts.size > 0 && metadata?.plan ? { ...metadata.plan, steps: answeringSteps(metadata.plan.steps) } : null;
  const combines = useMemo(() => combinesOf(metadata ?? undefined), [metadata]);
  const connections = connectionsRead(metadata ?? undefined);

  // Extract data — use trace-derived insights in history mode, stream events in live mode
  const plan = isLiveMode
    ? extractPlan(streamEvents, metadata, true)
    : storedPlan ?? insights?.plan ?? extractPlan(streamEvents, metadata, false);

  const stepStatuses = isLiveMode
    ? extractStepStatuses(plan, streamEvents, metadata, true)
    : !storedPlan && insights?.stepStatuses.length
      ? insights.stepStatuses
      : extractStepStatuses(plan, streamEvents, metadata, false);

  const phaseDetails = isLiveMode
    ? extractPhaseDetails(streamEvents, metadata, true)
    : insights?.phaseDetails.length
      ? insights.phaseDetails
      : extractPhaseDetails(streamEvents, metadata, false);

  const joinPlan = isLiveMode
    ? extractJoinPlan(streamEvents, metadata, true)
    : insights?.joinPlan ?? extractJoinPlan(streamEvents, metadata, false);

  const discovery = extractDiscovery(streamEvents, metadata, isLiveMode);
  const routing = extractRouting(streamEvents, metadata, isLiveMode);

  // State
  const [joinGraphOpen, setJoinGraphOpen] = useState(false);

  // Live timer
  const startedAt = isLiveMode
    ? streamEvents.find((e) => e.type === 'message_start')?.startedAt || Date.parse(targetMessage?.createdAt ?? '') || null
    : targetMessage?.metadata?.startedAt || null;
  const liveElapsed = useElapsedTimer(startedAt, isLiveMode);

  // Compute duration — prefer trace-derived in history mode
  const duration = isLiveMode
    ? liveElapsed
    : insights?.durationMs
      ? formatDuration(insights.durationMs)
      : metadata?.durationMs
        ? formatDuration(metadata.durationMs)
        : '--';

  // Token stats
  const liveTokens = isLiveMode ? extractLiveTokens(streamEvents) : null;
  const tokenSource = isLiveMode
    ? liveTokens
    : insights?.tokens.total
      ? insights.tokens
      : metadata?.tokensUsed;
  const inputTokens = tokenSource?.prompt ? formatTokenCount(tokenSource.prompt) : '--';
  const outputTokens = tokenSource?.completion ? formatTokenCount(tokenSource.completion) : '--';
  const totalTokens = tokenSource?.total ? formatTokenCount(tokenSource.total) : '--';

  // Provider/model from traces
  const providerModel = insights?.providerModel ?? null;

  // SQL queries (DA4.20): the statements that ran, from metadata (live: the
  // query_database tool events); messages stored before #353 fall back to the
  // SQL read out of the traces.
  const research = (targetMessage?.metadata as any)?.research;
  const executedQueries = isLiveMode
    ? extractLiveExecutedQueries(streamEvents)
    : metadata?.executedQueries;
  const sqlEntries = useMemo(() => {
    const ctx: SqlQueryLabelContext = {
      planSteps: plan?.steps,
      subQuestions: isLiveMode ? extractLiveSubQuestions(streamEvents) : research?.brief?.subQuestions,
      findings: research?.report?.findings,
      parts,
      combines,
      evidence: metadata?.evidence,
      research: Boolean(research) || (metadata as any)?.mode === 'deep_research',
    };
    const entries = executedQueries
      ? entriesFromExecutedQueries(executedQueries, ctx)
      : entriesFromTraceQueries(insights?.sqlQueries ?? []);
    return { entries, view: buildSqlQueriesView(entries, ctx) };
  }, [executedQueries, insights?.sqlQueries, plan, research, metadata, isLiveMode, streamEvents, parts, combines]);

  // Verification & lineage — metadata only
  const verificationReport = insights?.verificationReport ?? metadata?.verificationReport;
  const dataLineage = insights?.dataLineage ?? metadata?.dataLineage;

  // Remembered open state of the groups (#357)
  const sections = useInsightsSections();
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));

  // Queries run: the executed statements (#353); "--" before any is known, as for
  // an answer whose stream this page never had (#817)
  const queriesRun =
    sqlEntries.entries.length > 0 || (isLiveMode && streamEvents.length > 0) || (!isLiveMode && executedQueries) ? String(sqlEntries.entries.length) : '--';

  // Data used: datasets and joins in words
  const joinSentences = useMemo(() => describeJoins(joinPlan, dataLineage, combines.map((c) => c.combine)), [joinPlan, dataLineage, combines]);
  const hasJoinGraph = Boolean(joinPlan && joinPlan.relevantDatasets.length > 0);
  const hasDataUsed = connections.length > 1 || Boolean(dataLineage) || hasJoinGraph;
  const datasetCount = dataLineage?.datasets?.length ?? (hasJoinGraph ? joinPlan!.relevantDatasets.length : 0);
  const dataUsedHint = datasetCount > 0 ? `${datasetCount} ${datasetCount === 1 ? 'dataset' : 'datasets'}` : null;

  // Checks and limitations
  const limitations: string[] = ((metadata as any)?.caveats ?? []).filter(
    (c: unknown): c is string => typeof c === 'string' && c.trim().length > 0,
  );
  const hasChecks = Boolean(verificationReport) || limitations.length > 0;

  // Requirements and grounding
  const hasGrounding = Boolean(metadata?.requirements) || Boolean(metadata?.periodCoverage) || Boolean(routing) || joinPlan?.version === 2 || Boolean(discovery);

  // What the investigation loop of Deep research did, per sub-question (#860)
  const investigation = investigationView(metadata?.research);

  const diagnosticsChatId = chatId ?? targetMessage?.chatId;
  // Set by the retention job once the model traces of the answer are deleted (DIAG.5)
  const purged = !isLiveMode ? targetMessage?.metadata?.diagnostics : undefined;
  const tracesPurged = purged?.tracesPurgedAt ? { retentionDays: purged.tracesRetentionDays } : undefined;

  // Filter phases for display
  const visiblePhases = phaseDetails.filter((pd) =>
    isLiveMode
      ? pd.status !== 'pending' || phaseDetails.some((p) => p.status !== 'pending')
      : pd.status !== 'pending',
  );

  // Empty state
  if (!targetMessage) {
    return (
      <Box
        sx={{
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          bgcolor: 'background.paper',
        }}
      >
        <Typography variant="body2" color="text.secondary">
          Send a message to see insights
        </Typography>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        height: '100%',
        overflowY: 'auto',
        bgcolor: 'background.paper',
      }}
    >
      {/* Header */}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          px: 2,
          py: 0.5,
          borderBottom: 1,
          borderColor: 'divider',
          position: 'sticky',
          top: 0,
          zIndex: 2,
          bgcolor: 'background.paper',
        }}
      >
        <Typography variant="subtitle1" component="h2" fontWeight={600} sx={{ flex: 1, minWidth: 0 }}>
          Insights
        </Typography>
        {/* A finished assistant message only: a running one has no bundle yet */}
        {diagnosticsEnabled && !isLiveMode && targetMessage.role === 'assistant' && targetMessage.status !== 'generating' && diagnosticsChatId && (
          <MessageDiagnosticsButton chatId={diagnosticsChatId} messageId={targetMessage.id} />
        )}
        <IconButton onClick={onClose} aria-label="Close insights" sx={{ width: 44, height: 44, mr: -1 }}>
          {isPhone ? <Close /> : <ChevronRight />}
        </IconButton>
      </Box>

      {/* User Question Context */}
      {userQuestion && !isLiveMode && (
        <Box sx={{ px: 2, pt: 1.5, pb: 1 }}>
          <Typography variant="caption" color="text.secondary" sx={{ mb: 0.5, display: 'block' }}>
            Question
          </Typography>
          <Typography
            variant="body2"
            sx={{
              bgcolor: 'action.hover',
              borderRadius: 1,
              px: 1.5,
              py: 1,
              fontStyle: 'italic',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              display: '-webkit-box',
              WebkitLineClamp: 3,
              WebkitBoxOrient: 'vertical',
            }}
          >
            {userQuestion}
          </Typography>
        </Box>
      )}

      {/* Loading indicator */}
      {insightsLoading && !isLiveMode && (
        <Box sx={{ px: 2, py: 1 }}>
          <Typography variant="caption" color="text.secondary">
            Loading trace data...
          </Typography>
        </Box>
      )}

      {/* Summary tiles: duration, queries run, then tokens */}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, p: 2 }} data-testid="insights-tiles">
        <StatTile icon={<AccessTime sx={tileIcon} />} label="Duration" value={duration} />
        <StatTile icon={<Storage sx={tileIcon} />} label="Queries run" value={queriesRun} />
        <StatTile icon={<FormatListNumbered sx={tileIcon} />} label="Input" value={inputTokens} />
        <StatTile icon={<FormatListNumbered sx={tileIcon} />} label="Output" value={outputTokens} />
        <StatTile icon={<FormatListNumbered sx={tileIcon} />} label="Total" value={totalTokens} />
        {providerModel && (
          <StatTile
            icon={<SmartToy sx={tileIcon} />}
            label="Model"
            value={`${providerModel.provider} / ${providerModel.model}`}
            wide
          />
        )}
      </Box>

      {/* SQL Queries (DA4.20): first, copyable */}
      {sqlEntries.entries.length > 0 && (
        <>
          <Divider />
          <SqlQueriesSection view={sqlEntries.view} entries={sqlEntries.entries} />
        </>
      )}

      {/* Data used: datasets, joins as business sentences, the join graph */}
      {hasDataUsed && (
        <InsightsGroup id="dataUsed" title="Data used" hint={dataUsedHint} sections={sections}>
          {connections.length > 1 && (
            <Box sx={{ px: 2, pb: 1 }}>
              <ConnectionsChip sourceKeys={connections} />
            </Box>
          )}
          {/* Data lineage: datasets, joins in words, grain, rows */}
          {dataLineage && (
            <>
              <Box sx={{ px: 2, pb: 2 }} data-testid="data-lineage">
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <Box>
                    <Typography variant="caption" color="text.secondary">
                      Datasets:
                    </Typography>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
                      {dataLineage.datasets.map((dataset: string) => (
                        <Chip key={dataset} size="small" label={dataset} variant="outlined" />
                      ))}
                    </Box>
                  </Box>
                  {joinSentences.length > 0 && (
                    <Box>
                      <Typography variant="caption" color="text.secondary">
                        Joins:
                      </Typography>
                      <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
                        {joinSentences.map((sentence) => (
                          <Typography key={sentence} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                            {sentence}
                          </Typography>
                        ))}
                      </Box>
                    </Box>
                  )}
                  {dataLineage.grain ? (
                    <Box>
                      <Typography variant="caption" color="text.secondary">
                        Grain:
                      </Typography>
                      <Typography variant="body2">{dataLineage.grain}</Typography>
                    </Box>
                  ) : null}
                  {dataLineage.rowCount != null && (
                    <Box>
                      <Typography variant="caption" color="text.secondary">
                        Row Count:
                      </Typography>
                      <Typography variant="body2">
                        {dataLineage.rowCount.toLocaleString()}
                      </Typography>
                    </Box>
                  )}
                </Box>
              </Box>
            </>
          )}
          {/* Join Graph Section */}
          {joinPlan && joinPlan.relevantDatasets.length > 0 && (
            <>
              <Box sx={{ px: 2, pb: 2 }}>
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    mb: 1,
                  }}
                >
                  <Typography variant="subtitle2" component="h4" fontWeight={600}>
                    Join Graph
                  </Typography>
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={<AccountTree />}
                    onClick={() => setJoinGraphOpen(true)}
                    sx={{ minHeight: 44 }}
                  >
                    View
                  </Button>
                </Box>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                  <Chip
                    size="small"
                    label={`${joinPlan.relevantDatasets.length} datasets`}
                    variant="outlined"
                  />
                  <Chip
                    size="small"
                    label={`${joinPlan.joinPaths.length} join paths`}
                    variant="outlined"
                  />
                </Box>
              </Box>
              <JoinGraphDialog
                joinPlan={joinPlan}
                open={joinGraphOpen}
                onClose={() => setJoinGraphOpen(false)}
              />
            </>
          )}

        </InsightsGroup>
      )}

      {/* Checks and limitations */}
      {hasChecks && (
        <InsightsGroup id="checks" title="Checks and limitations" sections={sections}>
          {/* Verification Summary */}
          {verificationReport && (
            <>
                        <Box sx={{ px: 2, pb: 2 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                  <Typography variant="subtitle2" component="h4" fontWeight={600}>
                    Verification
                  </Typography>
                  <Chip
                    size="small"
                    label={verificationMessageDisplay(verificationReport)!.panelLabel}
                    color={verificationMessageDisplay(verificationReport)!.color}
                  />
                </Box>
                <VerificationChecks checks={verificationReport.checks} />
              </Box>
            </>
          )}

          {limitations.length > 0 && (
            <Box sx={{ px: 2, pb: 2 }} data-testid="insights-limitations">
              <Typography variant="subtitle2" component="h4" fontWeight={600} mb={1}>
                Limitations
              </Typography>
              <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                {limitations.map((c) => (
                  <Typography key={c} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {c}
                  </Typography>
                ))}
              </Box>
            </Box>
          )}
        </InsightsGroup>
      )}

      {/* The steps of the investigation loop; absent when the run did not use it (#860) */}
      {investigation && (
        <InsightsGroup id="investigation" title="Investigation" sections={sections}>
          <Box sx={{ px: 2, pb: 2 }} data-testid="insights-investigation">
            {investigation.fallback && (
              <Typography variant="body2" color="text.secondary" sx={{ mb: investigation.rows.length > 0 ? 1 : 0 }}>
                {INVESTIGATION_FALLBACK_NOTE}
              </Typography>
            )}
            {investigation.rows.length > 0 && (
              <Box component="ol" sx={{ m: 0, pl: 2.5 }}>
                {investigation.rows.map((row) => (
                  <Typography key={row.key} component="li" variant="body2" sx={{ mb: 1, overflowWrap: 'anywhere' }}>
                    {row.text}
                    <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                      {row.summary}
                    </Typography>
                  </Typography>
                ))}
              </Box>
            )}
          </Box>
        </InsightsGroup>
      )}

      {/* Requirements and grounding */}
      {hasGrounding && (
        <InsightsGroup id="grounding" title="Requirements and grounding" sections={sections}>
          {/* Requirements check (DA3.3); absent when the guard is off */}
          {metadata?.requirements && (
            <>
              <RequirementsSection requirements={metadata.requirements} />
            </>
          )}

          {/* Period coverage (#855); absent when no query has a period */}
          {metadata?.periodCoverage && (
            <>
              {metadata.requirements && <Divider />}
              <PeriodCoverageSection coverage={metadata.periodCoverage} />
            </>
          )}

          {/* Route (fast path, DA2.13); absent on older messages */}
          {routing && (
            <>
              <Divider />
              <Box sx={{ p: 2 }} data-testid="routing-section">
                <Typography variant="subtitle2" component="h4" fontWeight={600} mb={1}>
                  Route
                </Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
                  <Chip
                    size="small"
                    label={describeRouting(routing)}
                    color={routing.escalated ? 'warning' : routing.tier === 'simple' ? 'success' : 'default'}
                    variant="outlined"
                  />
                  {routing.fanOut && routing.fanOut !== 'safe' && (
                    <Chip size="small" label={`Fan-out: ${routing.fanOut.replace('_', ' ')}`} variant="outlined" />
                  )}
                </Box>
                {routing.escalated && routing.escalationReason && (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1, wordBreak: 'break-word' }}>
                    {describeEscalationReason(routing.escalationReason)}
                  </Typography>
                )}
                {!routing.escalated && routing.repairs > 0 && routing.violations?.length ? (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1, wordBreak: 'break-word' }}>
                    First attempt: {routing.violations.join(' ')}
                  </Typography>
                ) : null}
                {routing.conceptCoverage?.missing?.length ? (
                  <Box sx={{ mt: 1 }} data-testid="concept-coverage">
                    <Typography variant="caption" color="text.secondary">
                      Not found in the ontology:
                    </Typography>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
                      {routing.conceptCoverage.missing.map((concept) => (
                        <Chip key={concept} size="small" label={concept} variant="outlined" color="warning" />
                      ))}
                    </Box>
                  </Box>
                ) : null}
              </Box>
            </>
          )}

          {/* Grounding Section (DA2.7) */}
          {joinPlan?.version === 2 && (
            <>
              <Divider />
              <GroundingSection joinPlan={joinPlan} discovery={discovery} />
            </>
          )}

          {/* Dataset Discovery Section */}
          {discovery && (
            <>
              <Divider />
              <Box sx={{ p: 2 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                  <TravelExplore sx={{ fontSize: 18, color: 'text.secondary' }} />
                  <Typography variant="subtitle2" component="h4" fontWeight={600}>
                    Dataset Discovery
                  </Typography>
                  {discovery.status === 'running' && (
                    <Chip size="small" label="running" color="primary" sx={{ fontSize: '0.7rem', height: 20 }} />
                  )}
                  {discovery.status === 'complete' && (
                    <Chip size="small" label="complete" color="success" sx={{ fontSize: '0.7rem', height: 20 }} />
                  )}
                </Box>

                {discovery.status === 'running' ? (
                  <Typography variant="body2" color="text.secondary">
                    Searching for relevant datasets...
                  </Typography>
                ) : (
                  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    {discovery.matchedDatasets.length > 0 && (
                      <Box>
                        <Typography variant="caption" color="text.secondary">
                          Matched Datasets ({discovery.matchedDatasets.length})
                        </Typography>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
                          {discovery.matchedDatasets.map((ds) => (
                            <Chip
                              key={ds.name}
                              size="small"
                              label={`${ds.name} (${formatRetrievalScore(ds.score)})`}
                              variant="outlined"
                              sx={{ fontSize: '0.75rem' }}
                            />
                          ))}
                        </Box>
                      </Box>
                    )}
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                      <Chip
                        size="small"
                        label={`${discovery.datasetsWithYaml} schemas loaded`}
                        variant="outlined"
                        sx={{ fontSize: '0.75rem' }}
                      />
                      {discovery.preferencesLoaded > 0 && (
                        <Chip
                          size="small"
                          label={`${discovery.preferencesLoaded} preferences`}
                          variant="outlined"
                          sx={{ fontSize: '0.75rem' }}
                        />
                      )}
                    </Box>
                    {discovery.embeddingDurationMs !== undefined && (
                      <Box>
                        <Typography variant="caption" color="text.secondary">
                          Timing
                        </Typography>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, mt: 0.5 }}>
                          <Typography variant="caption">
                            Embedding: {formatDurationMs(discovery.embeddingDurationMs)}
                          </Typography>
                          {discovery.vectorSearchDurationMs !== undefined && (
                            <Typography variant="caption">
                              Vector Search: {formatDurationMs(discovery.vectorSearchDurationMs)}
                            </Typography>
                          )}
                          {discovery.yamlFetchDurationMs !== undefined && (
                            <Typography variant="caption">
                              YAML Fetch: {formatDurationMs(discovery.yamlFetchDurationMs)}
                            </Typography>
                          )}
                        </Box>
                      </Box>
                    )}
                  </Box>
                )}
              </Box>
            </>
          )}

        </InsightsGroup>
      )}

      {/* Execution plan and phases: hidden when there is neither */}
      {(plan || visiblePhases.length > 0) && (
        <InsightsGroup id="plan" title="Execution plan" sections={sections}>
          {/* Execution plan: hidden when there is none (#357) */}
          {plan && (
          <Box sx={{ px: 2, pb: 2 }} data-testid="execution-plan">
            {!plan.steps?.length ? (
              <Typography variant="body2" color="text.secondary" data-testid="plan-no-steps">
                {plan.complexity === 'information'
                  ? "No query: answered from the ontology's definitions."
                  : 'No query steps.'}
              </Typography>
            ) : (
              <Box>
                {stepStatuses.map((step) => (
                  <Box
                    key={step.stepId}
                    sx={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 1,
                      py: 0.75,
                    }}
                  >
                    <Box sx={{ flexShrink: 0, mt: 0.25 }}>
                      {step.status === 'pending' && (
                        <RadioButtonUnchecked sx={{ fontSize: 20, color: 'action.disabled' }} />
                      )}
                      {step.status === 'running' && (
                        <Loop
                          sx={{
                            fontSize: 20,
                            color: 'primary.main',
                            '@keyframes spin': {
                              '0%': { transform: 'rotate(0deg)' },
                              '100%': { transform: 'rotate(360deg)' },
                            },
                            animation: 'spin 1s linear infinite',
                          }}
                        />
                      )}
                      {step.status === 'complete' && (
                        <CheckCircle sx={{ fontSize: 20, color: 'success.main' }} />
                      )}
                      {step.status === 'failed' && (
                        <Error sx={{ fontSize: 20, color: 'error.main' }} />
                      )}
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Box
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 1,
                          flexWrap: 'wrap',
                          mb: step.resultSummary ? 0.5 : 0,
                        }}
                      >
                        <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>
                          {step.description}
                        </Typography>
                        <Chip
                          size="small"
                          variant="outlined"
                          label={step.strategy.toUpperCase()}
                          sx={{ fontSize: '0.7rem', height: 20 }}
                        />
                      </Box>
                      {step.resultSummary && (
                        <Typography variant="caption" color="text.secondary">
                          {step.resultSummary}
                        </Typography>
                      )}
                    </Box>
                  </Box>
                ))}
              </Box>
            )}
          </Box>
          )}
          {/* Phase Details Section */}
          {visiblePhases.length > 0 && (
            <>
              <Divider />
              <Box sx={{ p: 2 }}>
                <Typography variant="subtitle2" component="h4" fontWeight={600} mb={1}>
                  Phase Details
                </Typography>
                {visiblePhases.map((phase) => {
                  const phaseTiming = (phase as PhaseDetailWithTiming).durationMs;
                  const phaseTokens = (phase as PhaseDetailWithTiming).tokens;

                  return (
                    <Accordion
                      key={phase.phase}
                      disableGutters
                      elevation={0}
                      sx={{
                        '&:before': { display: 'none' },
                        bgcolor: 'transparent',
                      }}
                    >
                      <AccordionSummary
                        sx={{
                          px: 1,
                          minHeight: 40,
                          '&.Mui-expanded': { minHeight: 40 },
                          '& .MuiAccordionSummary-content': { my: 1 },
                        }}
                      >
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%' }}>
                          <Box
                            sx={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              bgcolor:
                                phase.status === 'complete'
                                  ? 'success.main'
                                  : phase.status === 'active'
                                    ? 'primary.main'
                                    : 'action.disabled',
                              ...(phase.status === 'active' && {
                                '@keyframes pulse': {
                                  '0%, 100%': { opacity: 1 },
                                  '50%': { opacity: 0.5 },
                                },
                                animation: 'pulse 1.5s ease-in-out infinite',
                              }),
                            }}
                          />
                          <Typography variant="body2" sx={{ flex: 1 }}>
                            {phase.label}
                          </Typography>
                          {/* Per-phase timing from traces */}
                          {phaseTiming > 0 && (
                            <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
                              {formatDurationMs(phaseTiming)}
                            </Typography>
                          )}
                          {phaseTokens?.total > 0 && (
                            <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
                              {formatTokenCount(phaseTokens.total)} tok
                            </Typography>
                          )}
                          <Chip
                            size="small"
                            label={phase.status}
                            color={
                              phase.status === 'complete'
                                ? 'success'
                                : phase.status === 'active'
                                  ? 'primary'
                                  : 'default'
                            }
                            sx={{ fontSize: '0.7rem', height: 20 }}
                          />
                        </Box>
                      </AccordionSummary>
                      <AccordionDetails sx={{ px: 2, py: 1 }}>
                        {phase.toolCalls.length === 0 ? (
                          <Typography variant="caption" color="text.secondary" fontStyle="italic">
                            No tools used
                          </Typography>
                        ) : (
                          <Box>
                            {phase.toolCalls.map((toolCall, idx) => (
                              <Typography
                                key={idx}
                                variant="caption"
                                component="div"
                                sx={{ mb: 0.5 }}
                              >
                                <strong>{toolCall.name}</strong>
                                {toolCall.result && (
                                  <>
                                    {': '}
                                    {toolCall.result.length > 100
                                      ? `${toolCall.result.slice(0, 100)}...`
                                      : toolCall.result}
                                  </>
                                )}
                              </Typography>
                            ))}
                          </Box>
                        )}
                      </AccordionDetails>
                    </Accordion>
                  );
                })}
              </Box>
            </>
          )}

        </InsightsGroup>
      )}

      {/* Model traces: collapsed by default, last */}
      <InsightsGroup id="traces" title="Model traces" sections={sections}>
        <Box sx={{ px: 2, pb: 2 }}>
          <LlmTracesSection
            streamEvents={streamEvents}
            isLiveMode={isLiveMode}
            chatId={chatId ?? targetMessage?.chatId}
            messageId={targetMessage?.id}
            historyTraces={!isLiveMode ? traces : undefined}
            tracesPurged={tracesPurged}
          />
        </Box>
      </InsightsGroup>
    </Box>
  );
}
