/**
 * The report of one ended generation run (SMQ.14, mock 4): header with the
 * run time, duration, tables selected and outcome; four tiles (Datasets,
 * Relationships, Metrics, Ossie schema); "Review these first"; what the agent
 * read, what it built and checked and what it could not use (#1350); "Rejected by
 * checks"; the steps of the run; and its cost with the traces. Everything is
 * read from the stored report (SMQ.2); a run recorded before reports existed
 * shows an empty state that says so. A regeneration run (SMQ.16) adds its
 * merge report, and a failed table can be retried from here.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Chip, Divider, Link, Paper, Typography } from '@mui/material';
import { Replay as RetryIcon } from '@mui/icons-material';
import { Assessment as ReportIcon, Block as CancelledIcon } from '@mui/icons-material';
import type { RunWithReport, SemanticModelRunReport } from '../../../services/semanticModelRuns';
import { listElements, type ModelElement } from '../../../services/semanticModelElements';
import { useCanOpenLlmProviders } from '../../../hooks/useCanOpenLlmProviders';
import { usePermissions } from '../../../hooks/usePermissions';
import { EmptyState, StatusChip, formatDateTime, useDisplayTimeZone } from '../../../ui';
import type { SemanticModelSource } from '../../../types';
import { leftBehindText } from '../../../utils/leftBehind';
import { keyLabel, scopeLabel, tableId, type TableScope } from '../modelSources';
import { EntryName, failedCountWords, queryDatasetOf } from '../queryEntries';
import { provenanceInShort } from '../review/provenanceText';
import { ProviderPageLink } from './ProviderPageLink';
import { queryReasonSentence, reasonSentence } from '../review/reasonSentences';
import { CodeText } from '../review/ReviewParts';
import { useContextPartNames } from '../review/useContextPartNames';
import { AcrossConnectionsReport } from './AcrossConnectionsReport';
import { ContextNotUsed, EvidenceReport, evidenceRows, useContextFileNames, useFileNames } from './EvidenceReport';
import { contextNotUsed, contextRows, readingSentence } from './evidenceText';
import { RejectedByChecks } from './RejectedByChecks';
import { EvidenceNotUsed, ReportRows, builtRows } from './RunReportBlocks';
import { keyedSourcesOfRun, sourcesOfRun } from './runSources';
import { RunTracesDialog } from './RunTracesDialog';
import { RegenerationSummary } from '../regeneration/RegenerationSummary';
import {
  OUTCOME_CHIP,
  domainsFallbackSentence,
  formatDuration,
  n,
  ossieProblems,
  plural,
  runCost,
  runDurationMs,
  relationshipChecks,
  runSteps,
  sampleSentence,
} from './runReport';

export interface RunReportViewProps {
  run: RunWithReport;
  /** The model the run produced (or the model page it is shown on); null for a run that saved none. */
  modelId: string | null;
  /** True when the run is the model's newest: the model's elements reflect it. */
  isLatest: boolean;
  /** Ossie result of the stored model (newest run only). */
  spec?: { version?: string | null; valid?: boolean | null } | null;
  /** Metrics of the model waiting for a decision and rejected (newest run only). */
  metricsWaiting?: { needsReview: number; rejected: number } | null;
  /** `semantic_models:write`: write controls show. */
  canWrite: boolean;
  /**
   * Retry one failed table through the model page's regeneration flow (SMQ.16).
   * The button shows only with this, `semantic_models:generate` and a model.
   */
  onRetryTable?: (table: string, scope?: { sourceKey?: string; database?: string }) => void;
  /** Tables still on the model's failed list; a table a later run recovered offers no retry. Omitted: every failed table of the run. */
  retryableTables?: readonly string[];
  /** The sources of the model: with several, a failed table says which connection it is on. Omitted: those the run names. */
  sources?: readonly SemanticModelSource[];
}

function tabPath(modelId: string, tab: string, query = ''): string {
  return `/semantic-models/${modelId}/${tab}${query}`;
}

type Tone = 'success' | 'warning' | 'error' | 'secondary';

function toneColor(tone: Tone): string {
  return tone === 'secondary' ? 'text.secondary' : `${tone}.main`;
}

function Tile({ label, value, sub, valueTone, subTone = 'secondary' }: { label: string; value: string; sub: string; valueTone?: Tone; subTone?: Tone }) {
  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0 }}>
      <Typography variant="caption" component="p" color="text.secondary" sx={{ fontWeight: 500 }}>
        {label}
      </Typography>
      <Typography variant="h4" component="p" sx={{ fontWeight: 700, my: 0.5, color: valueTone ? toneColor(valueTone) : 'text.primary', overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
      <Typography variant="body2" sx={{ color: toneColor(subTone) }}>
        {sub}
      </Typography>
    </Paper>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-labelledby={id} sx={{ p: { xs: 2, sm: 3 } }}>
      <Typography id={id} variant="h6" component="h3" sx={{ mb: 1.5 }}>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

/** One row of "Review these first": what, why, and the action. */
function ReviewRow({ title, body, action }: { title: ReactNode; body: ReactNode; action?: ReactNode }) {
  return (
    <Box
      component="li"
      sx={{
        display: 'flex',
        flexDirection: { xs: 'column', sm: 'row' },
        alignItems: { xs: 'stretch', sm: 'center' },
        gap: { xs: 1, sm: 2 },
        py: 1.5,
        '&:not(:last-of-type)': { borderBottom: 1, borderColor: 'divider' },
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="subtitle2" component="p" sx={{ overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>
          {body}
        </Typography>
      </Box>
      {action && <Box sx={{ flexShrink: 0, '& .MuiButton-root': { minHeight: 44, width: { xs: '100%', sm: 'auto' } } }}>{action}</Box>}
    </Box>
  );
}

function tiles(report: SemanticModelRunReport, spec: RunReportViewProps['spec']) {
  const failed = report.datasets.failed.length;
  const checks = relationshipChecks(report);
  const relSub = checks
    ? [
        `${n(checks.passed)} proven`,
        `${n(checks.inconclusive)} not proven`,
        ...(checks.notChecked > 0 ? [`${n(checks.notChecked)} not checked`] : []),
        `${n(report.relationships.rejected)} rejected`,
      ].join(', ')
    : `${n(report.relationships.rejected)} rejected`;
  const ossie = ossieProblems(report);
  const fatal = report.validation.fatal.length;
  const warnings = report.validation.warnings.length;
  const specVersion = spec?.version ?? null;
  // A run that saved nothing says nothing about the schema unless its own check found a problem
  const notSaved = report.outcome === 'failed';
  const invalid = ossie.length > 0 || (!notSaved && spec?.valid === false);
  const ossieValue = invalid ? plural(Math.max(ossie.length, 1), 'problem', 'problems') : notSaved ? 'Not checked' : 'Valid';
  const nothingToSay = notSaved && !invalid && fatal === 0 && warnings === 0;
  const ossieSub = nothingToSay
    ? 'No model was saved'
    : [specVersion ? `Version ${specVersion}` : null, plural(fatal, 'error', 'errors'), plural(warnings, 'warning', 'warnings')].filter(Boolean).join(', ');
  return [
    {
      label: 'Datasets',
      value: `${n(report.datasets.generated)} of ${n(report.datasets.selected)}`,
      sub: failed > 0 ? `${failedCountWords(report.datasets.failed)} failed` : 'Every selected table was generated',
      subTone: (failed > 0 ? 'warning' : 'secondary') as Tone,
    },
    { label: 'Relationships', value: `${n(report.relationships.kept)} kept`, sub: relSub },
    {
      label: 'Metrics',
      value: `${n(report.metrics.kept)} kept`,
      sub: report.metrics.answer === 'failed' ? 'No usable answer from the model' : `${n(report.metrics.rejected)} rejected by checks${report.metrics.notChecked ? `, ${n(report.metrics.notChecked)} not checked` : ''}`,
      subTone: (report.metrics.answer === 'failed' ? 'warning' : 'secondary') as Tone,
    },
    {
      label: 'Ossie schema',
      value: ossieValue,
      valueTone: (invalid ? 'error' : ossieValue === 'Valid' ? 'success' : undefined) as Tone | undefined,
      sub: ossieSub,
    },
  ];
}

/** Up to three unproven relationships of the newest run, by name, for the "Review these first" row. */
function useUnprovenRelationships(modelId: string | null, enabled: boolean) {
  const [items, setItems] = useState<ModelElement[]>([]);
  useEffect(() => {
    if (!modelId || !enabled) return;
    let live = true;
    listElements(modelId, { kind: 'relationship', check: 'inconclusive', status: 'needs_review', pageSize: 3 })
      .then((res) => live && setItems(res.items))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [modelId, enabled]);
  return items;
}

function relName(e: ModelElement): string {
  if (e.summary.from && e.summary.to) {
    return `${e.summary.from}.${(e.summary.fromColumns ?? []).join(', ')} → ${e.summary.to}.${(e.summary.toColumns ?? []).join(', ')}`;
  }
  return e.name;
}

export function RunReportView({ run, modelId, isLatest, spec, metricsWaiting, onRetryTable, retryableTables, sources: modelSources }: RunReportViewProps) {
  // A run opened without its model names its sources itself
  useDisplayTimeZone();
  const sources = modelSources ?? keyedSourcesOfRun(run);
  const { hasPermission } = usePermissions();
  const canOpenProviders = useCanOpenLlmProviders();
  const canReadTraces = hasPermission('semantic_models:read');
  const canRetry = Boolean(onRetryTable && modelId && hasPermission('semantic_models:generate'));
  const retryable = (entry: TableScope) => canRetry && (!retryableTables || retryableTables.includes(tableId(entry)));
  const [tracesOpen, setTracesOpen] = useState(false);
  const report = run.report ?? null;
  const unproven = (report && relationshipChecks(report)?.inconclusive) ?? 0;
  // Absent on older runs, and on a run without a context
  const context = report?.context ?? null;
  const contextFiles = useContextFileNames(modelId, context);
  const unprovenItems = useUnprovenRelationships(modelId, isLatest && unproven > 0);
  const partNames = useContextPartNames(modelId, unprovenItems.flatMap((e) => e.provenance ?? []));
  const fileNames = useFileNames(modelId, report?.evidence);

  if (run.status === 'cancelled') {
    return (
      <EmptyState
        Icon={CancelledIcon}
        title="This run was cancelled"
        body={`It was cancelled on ${formatDateTime(run.updatedAt)}. No model was saved and no report was written.`}
      />
    );
  }
  if (!report) {
    return <EmptyState Icon={ReportIcon} title="No report for this run" body="The run was recorded before run reports existed." />;
  }

  const leftBehind = leftBehindText(report.outcome);
  if (leftBehind) {
    return (
      <EmptyState
        Icon={CancelledIcon}
        title={report.outcome === 'interrupted' ? 'This run was interrupted' : 'This run never started'}
        body={leftBehind}
      />
    );
  }

  const outcome = OUTCOME_CHIP[report.outcome] ?? { status: 'completed', label: report.outcome };
  const duration = runDurationMs(run);
  const steps = runSteps(report);
  const cost = runCost(run, report);
  const sample = sampleSentence(report);
  const failed = report.datasets.failed;
  const metricsWait = metricsWaiting?.needsReview ?? 0;
  const connections = new Set(sourcesOfRun(run).map((s) => s.connectionId)).size;
  const evidence = report.evidence ? evidenceRows(report.evidence, fileNames, sources) : [];
  const notUsed = evidence.filter((r) => r.notes.length > 0);
  const contextNotes = context ? contextNotUsed(context, contextFiles) : [];

  const reviewRows: ReactNode[] = [];
  if (report.outcome === 'failed' && report.validation.fatal.length > 0) {
    reviewRows.push(
      <ReviewRow
        key="fatal"
        title={`The model was not saved: ${plural(report.validation.fatal.length, 'fatal issue', 'fatal issues')}`}
        body={
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {report.validation.fatal.slice(0, 5).map((f) => (
              <li key={f}>{f}</li>
            ))}
            {report.validation.fatal.length > 5 && <li>{`${n(report.validation.fatal.length - 5)} more`}</li>}
          </Box>
        }
      />,
    );
  }
  for (const t of failed) {
    reviewRows.push(
      <ReviewRow
        key={`table:${tableId(t)}`}
        title={
          <>
            {queryDatasetOf(t) === null ? <CodeText>{t.table}</CodeText> : <EntryName entry={t} />}
            {scopeLabel(t, sources) && ` of ${scopeLabel(t, sources)}`} was not generated
          </>
        }
        body={
          <ProviderPageLink
            text={
              queryDatasetOf(t) === null
                ? `${reasonSentence(t.reasonCode, { canOpenProviders }) ?? ''}${report.outcome === 'failed' ? '' : ' The model is saved without this table.'}`.trim()
                : `${queryReasonSentence(t.reasonCode, { canOpenProviders }) ?? ''} The dataset stays in the model as it was.`.trim()
            }
          />
        }
        action={
          retryable(t) ? (
            <Button variant="outlined" startIcon={<RetryIcon aria-hidden />} onClick={() => (t.sourceKey || t.database ? onRetryTable?.(t.table, { sourceKey: t.sourceKey, database: t.database }) : onRetryTable?.(t.table))}>
              {queryDatasetOf(t) === null ? 'Retry this table' : 'Retry this dataset'}
            </Button>
          ) : undefined
        }
      />,
    );
  }
  if (unproven > 0) {
    reviewRows.push(
      <ReviewRow
        key="relationships"
        title={`${plural(unproven, 'relationship is', 'relationships are')} not proven`}
        body={
          unprovenItems.length > 0 ? (
            <Box component="ul" sx={{ m: 0, pl: 0, listStyle: 'none' }}>
              {unprovenItems.map((e) => {
                const from = partNames === undefined ? null : provenanceInShort(e.provenance, partNames);
                return (
                  <li key={e.id}>
                    <CodeText>{relName(e)}</CodeText>
                    {`: ${(reasonSentence(e.reasonCode) ?? 'The proof could not run.').replace(/^./, (c) => c.toLowerCase())}`}
                    {from && (
                      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                        {from}
                      </Typography>
                    )}
                  </li>
                );
              })}
            </Box>
          ) : (
            'They are in the model and wait for your decision.'
          )
        }
        action={
          modelId ? (
            <Button variant="outlined" component={RouterLink} to={tabPath(modelId, 'relationships', '?check=inconclusive')}>
              Open relationships
            </Button>
          ) : undefined
        }
      />,
    );
  }
  if (report.metrics.answer === 'failed') {
    reviewRows.push(
      <ReviewRow
        key="metrics-failed"
        title="No metrics were proposed"
        body={`${reasonSentence(report.metrics.answerReason ?? 'unknown_error') ?? ''} The model is valid without metrics.`.trim()}
      />,
    );
  } else if (isLatest && modelId && metricsWait > 0) {
    const rejected = metricsWaiting?.rejected ?? 0;
    reviewRows.push(
      <ReviewRow
        key="metrics"
        title={`${plural(metricsWait, 'metric waits', 'metrics wait')} for your decision`}
        body={rejected > 0 ? `${plural(rejected, 'more was', 'more were')} rejected by checks and can be deleted in one step.` : 'Accept the ones that answer real questions.'}
        action={
          <Button variant="contained" component={RouterLink} to={tabPath(modelId, 'metrics', '?status=needs_review')}>
            Review metrics
          </Button>
        }
      />,
    );
  }

  const unchecked = report.metrics.notChecked ?? 0;
  if (unchecked > 0) {
    reviewRows.push(
      <ReviewRow
        key="metrics-not-checked"
        title={`${plural(unchecked, 'metric', 'metrics')} could not be checked`}
        body={`${unchecked === 1 ? 'It uses' : 'They use'} tables of several connections, and no single data source can run such a formula. Read ${unchecked === 1 ? 'it' : 'each one'} before you accept it.`}
      />,
    );
  }

  const domains = report.domains ?? null;
  const domainsFallback = domains ? domainsFallbackSentence(domains) : null;
  if (domains && domainsFallback) {
    reviewRows.push(
      <ReviewRow
        key="domains"
        title={domains.answer === 'failed' ? 'No domains were suggested' : 'The domains come from the database schemas'}
        body={`${domainsFallback} ${reasonSentence(domains.fallback) ?? ''}`.trim()}
        action={
          modelId ? (
            <Button variant="outlined" component={RouterLink} to={tabPath(modelId, 'domains')}>
              Open domains
            </Button>
          ) : undefined
        }
      />,
    );
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: { xs: 2, sm: 3 } }}>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'flex-start', sm: 'center' }, gap: 1.5 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h5" component="h2">
            {`Run of ${formatDateTime(run.startedAt ?? run.createdAt)}`}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {[
              duration !== null ? `Took ${formatDuration(duration)}.` : null,
              `${plural(report.datasets.selected, 'table', 'tables')} selected.`,
              modelId && report.outcome !== 'failed' ? 'Kept with the model, so you can open it again at any time.' : null,
            ]
              .filter(Boolean)
              .join(' ')}
          </Typography>
        </Box>
        <StatusChip status={outcome.status} label={outcome.label} />
      </Box>

      <Box
        role="list"
        aria-label="Run summary"
        sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' } }}
      >
        {tiles(report, spec).map((t) => (
          <Box role="listitem" key={t.label} sx={{ display: 'grid' }}>
            <Tile {...t} />
          </Box>
        ))}
      </Box>

      {report.regeneration && <RegenerationSummary report={report.regeneration} />}

      <Box sx={{ display: 'grid', gap: { xs: 2, sm: 3 }, gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 2fr) minmax(0, 1fr)' }, alignItems: 'start' }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: { xs: 2, sm: 3 }, minWidth: 0 }}>
          <Section id="run-review-first" title="Review these first">
            {reviewRows.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                Nothing needs your attention first.
              </Typography>
            ) : (
              <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
                {reviewRows}
              </Box>
            )}
          </Section>
          <Section id="run-evidence" title="What the agent read">
            <ReportRows rows={[['Tables', `${n(report.datasets.selected)}${connections > 1 ? `, on ${n(connections)} connections` : ''}`], ...(context ? contextRows(context) : [])]} />
            {context && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
                {readingSentence(context)}
              </Typography>
            )}
            {report.evidence && (
              <>
                <Divider sx={{ my: 2 }} />
                <EvidenceReport evidence={report.evidence} rows={evidence} />
              </>
            )}
          </Section>
          <Section id="run-built" title="What it built and checked">
            <ReportRows rows={builtRows(report)} />
          </Section>
          {(contextNotes.length > 0 || notUsed.length > 0) && (
            <Section id="run-not-used" title="What it could not use">
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                {contextNotes.length > 0 && <ContextNotUsed notes={contextNotes} />}
                {notUsed.length > 0 && <EvidenceNotUsed rows={notUsed} />}
              </Box>
            </Section>
          )}
          {report.relationships.crossSource && (
            <Section id="run-across" title="Relationships across connections">
              <AcrossConnectionsReport found={report.relationships.crossSource} />
            </Section>
          )}
          <RejectedByChecks modelId={modelId} isLatest={isLatest} report={report} />
        </Box>

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: { xs: 2, sm: 3 }, minWidth: 0 }}>
          {report.sources && report.sources.length > 0 && (
            <Section id="run-sources" title="Connections of the run">
              <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                {report.sources.map((s) => (
                  <Box component="li" key={s.sourceKey}>
                    <Typography variant="body2" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
                      {keyLabel(s.sourceKey, sources)}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {[plural(s.tables, 'table', 'tables'), s.failedTables > 0 ? `${n(s.failedTables)} failed` : null, s.durationMs > 0 ? `${formatDuration(s.durationMs)} reading it` : null].filter(Boolean).join(', ')}
                    </Typography>
                  </Box>
                ))}
              </Box>
            </Section>
          )}

          <Section id="run-steps" title="Steps of the run">
            <Box component="ol" sx={{ m: 0, p: 0, listStyle: 'none' }}>
              {steps.map((s) => (
                <Box component="li" key={s.key} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, py: 0.75 }}>
                  <Typography variant="body2">{s.label}</Typography>
                  <Chip size="small" color={s.color} variant={s.status === null ? 'outlined' : 'filled'} label={s.chip} />
                </Box>
              ))}
            </Box>
            {sample && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                {sample}
              </Typography>
            )}
          </Section>

          {domains && (
            <Section id="run-domains" title="Domains">
              {domains.answer === 'skipped' ? (
                <Typography variant="body2" color="text.secondary">
                  {`No domains were suggested. ${reasonSentence(domains.skippedReason) ?? ''}`.trim()}
                </Typography>
              ) : (
                <>
                  <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto auto', rowGap: 1, columnGap: 2 }}>
                    {(
                      [
                        ['Suggested', n(domains.suggested)],
                        ['From the database schema', n(domains.fromSchema)],
                        ['Suggested by AI', n(domains.fromAi)],
                        ['Datasets left unassigned', n(domains.unassignedDatasets)],
                      ] as const
                    ).map(([k, v]) => (
                      <Box key={k} sx={{ display: 'contents' }}>
                        <Typography component="dt" variant="body2" color="text.secondary">
                          {k}
                        </Typography>
                        <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {v}
                        </Typography>
                      </Box>
                    ))}
                  </Box>
                  {domainsFallback && (
                    <Typography variant="body2" sx={{ mt: 1.5, color: 'warning.main' }}>
                      {domainsFallback}
                    </Typography>
                  )}
                </>
              )}
              {modelId && isLatest && domains.answer !== 'skipped' && (
                <>
                  <Divider sx={{ my: 1.5 }} />
                  <Link component={RouterLink} to={tabPath(modelId, 'domains')} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
                    Open domains
                  </Link>
                </>
              )}
            </Section>
          )}

          <Section id="run-cost" title="Cost of the run">
            <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto auto', rowGap: 1, columnGap: 2 }}>
              {(
                [
                  ['Model calls', n(cost.llmCalls)],
                  ['Tokens in and out', `${n(cost.promptTokens)} and ${n(cost.completionTokens)}`],
                  ['Warehouse queries', `${n(cost.warehouseQueries)}, all read-only`],
                ] as const
              ).map(([k, v]) => (
                <Box key={k} sx={{ display: 'contents' }}>
                  <Typography component="dt" variant="body2" color="text.secondary">
                    {k}
                  </Typography>
                  <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                    {v}
                  </Typography>
                </Box>
              ))}
            </Box>
            {canReadTraces && cost.llmCalls > 0 && (
              <>
                <Divider sx={{ my: 1.5 }} />
                <Link component="button" type="button" variant="body2" onClick={() => setTracesOpen(true)} sx={{ minHeight: 44, textAlign: 'left' }}>
                  Open the trace of each model call
                </Link>
                <RunTracesDialog open={tracesOpen} onClose={() => setTracesOpen(false)} runId={run.id} />
              </>
            )}
          </Section>
        </Box>
      </Box>
    </Box>
  );
}
