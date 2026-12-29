/**
 * The Doctor tab of an ontology (OD.8; design record
 * docs/research/ontology-doctor.md, section 7): the verdict in business
 * terms, the four layers that were examined, and the findings grouped by
 * business concept, each with a recommended treatment. It reads the latest
 * completed check-up; a user with `ontologies:write` can run a new one.
 *
 * State in the URL: `?section=doctor`, `view` (`history`, `schedule`,
 * `export`; the diagnosis when absent), `severity`, `finding` and `run` (the
 * check-up on screen, the one the finding belongs to, or the one to export;
 * the latest when absent).
 * The page owns the Doctor's state (`useOntologyDoctor`), because the tab's
 * badge needs it too.
 */
import { useState } from 'react';
import { Alert, Box, LinearProgress, Typography } from '@mui/material';
import { MonitorHeartOutlined as DoctorIcon } from '@mui/icons-material';
import { useSearchParams } from 'react-router-dom';
import { refreshOntologyValueIndex } from '../../../services/api';
import { hasErrorCode } from '../../../services/errorCodes';
import type { OntologyDoctorState } from '../../../hooks/useOntologyDoctor';
import { useDoctorFindings } from '../../../hooks/useDoctorFindings';
import { useModelSources } from '../../../hooks/useModelSources';
import { DOCTOR_SEVERITIES, type DoctorCounts, type DoctorRunSummary, type DoctorTier } from '../../../services/ontologyDoctor';
import { CATCHES_UP, CardSkeleton, ConnectionNotice, EmptyState, ErrorBanner, useConfirm } from '../../../ui';
import { RemapFieldDialog } from '../../semantic-models/RemapFieldDialog';
import { DoctorAcknowledgedGroup } from './DoctorAcknowledgedGroup';
import { DoctorExportButton } from './DoctorExportButton';
import { DoctorExportSection } from './DoctorExportSection';
import { DoctorFindingDetail } from './DoctorFindingDetail';
import { DoctorFindingFilters, parseSeverity } from './DoctorFindingFilters';
import { DoctorFindingList } from './DoctorFindingList';
import { DoctorHistory } from './DoctorHistory';
import { DoctorLayerCards, tallyLayers, type LayerTally } from './DoctorLayerCards';
import { DoctorPastRun } from './DoctorPastRun';
import { DoctorProgressCard } from './DoctorProgressCard';
import { DoctorScheduleSection } from './DoctorScheduleSection';
import { DoctorSectionBar, parseDoctorView } from './DoctorSectionBar';
import type { DoctorTreatmentHandlers } from './DoctorTreatmentButton';
import { DoctorVerdictCard } from './DoctorVerdictCard';
import { CONNECTION_LOST, STOP_CONFIRM } from './doctorProgressText';
import { runErrorText } from './findingText';
import { doctorPath, type DoctorAction } from './treatmentLinks';
import { useRemapTreatment } from './useRemapTreatment';

export interface DoctorPanelProps {
  ontologyId: string;
  /** Absent when the reader has no access to the semantic model. */
  semanticModelId?: string;
  doctor: OntologyDoctorState;
  hasPermission: (permission: string) => boolean;
  /** The page's own rebuild, with its confirmation. */
  onRebuild: () => void;
  rebuilding: boolean;
  /** A refresh of the stored values started here, or was found running: the page shows it. */
  onValuesRefreshing?: () => void;
  onNotify: (message: string, severity: 'success' | 'error') => void;
}

function Diagnosis({
  ontologyId,
  run,
  canRun,
  running,
  onRun,
  nextRunAt,
  past = false,
  handlers,
}: {
  ontologyId: string;
  run: DoctorRunSummary;
  canRun: boolean;
  running: boolean;
  onRun: (tier: DoctorTier) => void;
  nextRunAt?: string | null;
  /** An older check-up than the latest. */
  past?: boolean;
  handlers: DoctorTreatmentHandlers;
}) {
  const [params, setParams] = useSearchParams();
  const severity = parseSeverity(params.get('severity'));
  const findings = useDoctorFindings(ontologyId, run.id, severity);
  // The API lists acknowledged findings too, and leaves them out of `counts`. They get a group of their own.
  const open = findings.items.filter((f) => !f.acknowledged);
  // The layer cards count findings only when the whole list is known; a filter keeps the last count.
  const [tally, setTally] = useState<{ runId: string; value: LayerTally } | null>(null);
  const complete = findings.shown?.runId === run.id && findings.shown.severity === null && findings.items.length === findings.total;
  if (complete && tally?.runId !== run.id) setTally({ runId: run.id, value: tallyLayers(open) });
  const loadedAll = findings.items.length >= findings.total;
  const openTotal = findings.counts ? (severity ? findings.counts[severity] : countsTotal(findings.counts)) : 0;
  const acknowledged = Math.max(findings.items.length - open.length, loadedAll ? 0 : findings.total - openTotal);
  const onlyAcknowledged = open.length === 0 && loadedAll && acknowledged > 0;
  const checkup = past ? 'This check-up' : 'The last check-up';

  const setSeverity = (next: string | null) =>
    setParams(
      (cur) => {
        const p = new URLSearchParams(cur);
        if (next) p.set('severity', next);
        else p.delete('severity');
        return p;
      },
      { replace: true },
    );

  const firstLoad = findings.shown === null;
  const refreshing = findings.loading && !firstLoad;
  return (
    <>
      <DoctorVerdictCard
        run={run}
        canRun={canRun}
        running={running}
        onRun={onRun}
        nextRunAt={nextRunAt}
        scheduleTo={doctorPath(ontologyId, { view: 'schedule' })}
        past={past}
      />
      <DoctorLayerCards layers={run.layers} tally={tally?.runId === run.id ? tally.value : null} />
      <Box component="section" aria-labelledby="doctor-findings">
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, mb: 2 }}>
          <Typography id="doctor-findings" variant="h6" component="h2">
            Diagnosis, by business concept
          </Typography>
          <DoctorExportButton ontologyId={ontologyId} run={run} onNotify={handlers.onNotify} />
          <DoctorFindingFilters counts={run.counts} value={severity} onChange={setSeverity} />
        </Box>
        <ErrorBanner error={findings.error} onRetry={findings.retry} />
        {refreshing && <LinearProgress aria-label="Loading findings" sx={{ mb: 1 }} />}
        {firstLoad && !findings.error && <CardSkeleton rows={3} />}
        {!firstLoad && open.length === 0 && loadedAll && !findings.loading && !findings.error && (
          <EmptyState
            Icon={DoctorIcon}
            title={onlyAcknowledged ? 'No open findings' : severity ? 'No findings of this severity' : 'No findings'}
            body={onlyAcknowledged ? 'What was found is acknowledged and listed below.' : severity ? 'Choose another severity, or show all findings.' : run.verdict === 'healthy' ? `${checkup} found nothing to report.` : `${checkup} found no problem, but it could not check everything. “What was examined” says what is missing.`}
            action={severity ? { key: 'all', label: 'Show all', onClick: () => setSeverity(null) } : undefined}
          />
        )}
        {findings.items.length > 0 && (
          <Box sx={{ opacity: refreshing ? 0.6 : 1 }}>
            <DoctorFindingList
              findings={open}
              loaded={findings.items.length}
              groups={findings.groups}
              total={findings.total}
              loadingMore={findings.loading}
              onShowMore={findings.loadMore}
              {...handlers}
            />
            {acknowledged > 0 && findings.shown && (
              <DoctorAcknowledgedGroup key={findings.shown.runId} runId={findings.shown.runId} severity={findings.shown.severity} count={acknowledged} {...handlers} />
            )}
          </Box>
        )}
      </Box>
      <Box sx={{ border: '1px dashed', borderColor: 'divider', borderRadius: 1, p: 2 }}>
        <Typography variant="body2" color="text.secondary">
          The Doctor diagnoses and recommends. It never changes the semantic model, the ontology or a verified query. You apply each treatment, and a new check-up confirms that it worked.
        </Typography>
      </Box>
    </>
  );
}

const countsTotal = (counts: DoctorCounts) => DOCTOR_SEVERITIES.reduce((sum, s) => sum + counts[s], 0);

export function DoctorPanel({ ontologyId, semanticModelId, doctor, hasPermission, onRebuild, rebuilding, onValuesRefreshing, onNotify }: DoctorPanelProps) {
  const [params] = useSearchParams();
  const view = parseDoctorView(params.get('view'));
  const findingId = params.get('finding');
  const { overview, loading, error, actionError, busy } = doctor;
  const canWrite = hasPermission('ontologies:write');
  const canRun = canWrite && !!overview?.enabled;
  const live = overview?.live ?? null;
  const running = busy || !!live;

  const confirm = useConfirm();
  // A full examination costs warehouse compute, so it is confirmed wherever it is started from.
  const startFull = async () => {
    const ok = await confirm({
      title: 'Run a full examination?',
      body: 'Runs read-only queries on your warehouse and uses its compute. It can take several minutes, and you can stop it. Nothing is changed.',
      confirmLabel: 'Run examination',
    });
    if (ok) await doctor.start('full');
  };
  const run = (tier: DoctorTier) => void (tier === 'full' ? startFull() : doctor.start(tier));

  const stop = async () => {
    if (await confirm(STOP_CONFIRM)) await doctor.cancel();
  };

  const [refreshingValues, setRefreshingValues] = useState(false);
  const refreshValues = async () => {
    setRefreshingValues(true);
    try {
      await refreshOntologyValueIndex(ontologyId);
      onNotify('The stored values are being refreshed', 'success');
      onValuesRefreshing?.();
    } catch (err) {
      if (hasErrorCode(err, 'VALUE_INDEX_REFRESHING')) {
        onNotify('The stored values are already being refreshed', 'success');
        onValuesRefreshing?.();
      } else onNotify(err instanceof Error ? err.message : 'Failed to refresh the values', 'error');
    } finally {
      setRefreshingValues(false);
    }
  };
  const onAction = (action: DoctorAction) => {
    if (action === 'rebuild_ontology') onRebuild();
    else if (action === 'refresh_value_index') void refreshValues();
    else run(action === 'full_examination' ? 'full' : 'quick');
  };
  // The dialog lives here, not on the finding, so that it stays open when the finding is read again.
  const remap = useRemapTreatment({ modelId: semanticModelId ?? '', onError: (message) => onNotify(message, 'error') });
  const sources = useModelSources(semanticModelId);
  const handlers: DoctorTreatmentHandlers = {
    context: { ontologyId, semanticModelId, sources, hasPermission, severity: parseSeverity(params.get('severity')) },
    onAction,
    onRemap: remap.start,
    remapPending: remap.pending,
    actionsDisabled: running || rebuilding || refreshingValues,
    onNotify,
  };

  const latest = overview?.latest ?? null;
  // Any check-up but the latest: the one on screen, the one of the finding, or the one to export.
  const runParam = params.get('run');
  const pastRunId = overview && runParam && runParam !== latest?.id ? runParam : null;
  const pastHandlers = { ...handlers, context: { ...handlers.context, runId: pastRunId } };
  const diagnosis = overview && (
    <>
      {!overview.enabled && (
        <Alert severity="info">
          The Doctor is switched off in Administration, so no check-up can run.{latest ? ' This is the last diagnosis it made.' : ''}
        </Alert>
      )}
      {/* A finding of a past check-up: running, cancelling and failures belong to the latest diagnosis. */}
      {live && !pastRunId && (
        // The column has its own gap
        <Box sx={{ '& > .MuiCard-root': { mb: 0 } }}>
          <DoctorProgressCard
            live={live}
            canStop={canWrite}
            stopping={busy}
            onStop={() => void stop()}
            notice={doctor.failing && <ConnectionNotice>{CONNECTION_LOST} {CATCHES_UP}</ConnectionNotice>}
            lastUpdateAt={doctor.lastSuccessAt}
          />
        </Box>
      )}
      {!live && !pastRunId && overview.previousFailure && (
        <Box sx={{ '& > .MuiAlert-root': { mb: 0 } }}>
          <ErrorBanner
            error={`${runErrorText(overview.previousFailure.errorCode)}${latest ? ' The diagnosis below is from the check-up before it.' : ''}`}
            onRetry={canRun && !busy ? () => run(overview.previousFailure?.tier ?? 'quick') : undefined}
            retryLabel="Run again"
          />
        </Box>
      )}
      {latest ? (
        findingId ? (
          <DoctorFindingDetail
            ontologyId={ontologyId}
            runId={pastRunId ?? latest.id}
            latest={latest}
            findingId={findingId}
            backTo={doctorPath(ontologyId, { severity: params.get('severity'), run: pastRunId })}
            onAcknowledgementChanged={() => void doctor.reload()}
            {...pastHandlers}
          />
        ) : (
          <Diagnosis ontologyId={ontologyId} run={latest} canRun={canRun} running={running} onRun={run} nextRunAt={overview.nextRunAt} handlers={handlers} />
        )
      ) : (
        !live &&
        !overview.previousFailure &&
        overview.enabled && (
          <EmptyState
            Icon={DoctorIcon}
            title="No check-up yet"
            body={
              canRun
                ? 'A check-up compares the source, the semantic model, the business ontology and the verified queries, and recommends a treatment for each problem. It changes nothing.'
                : 'Someone who may edit ontologies has to run the first one.'
            }
            action={{ key: 'run', label: 'Run check-up', onClick: () => run('quick'), hidden: !canRun, disabled: running }}
          />
        )
      )}
    </>
  );

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, pt: 1 }}>
      <DoctorSectionBar ontologyId={ontologyId} view={view} pastRunId={pastRunId} />
      {view === 'diagnosis' || view === 'export' ? (
        <>
          <ErrorBanner error={error} onRetry={() => void doctor.reload()} />
          {actionError && <ErrorBanner error={actionError} onClose={doctor.clearActionError} />}
          {!overview && loading && <CardSkeleton rows={3} />}
          {view === 'export' ? (
            overview && <DoctorExportSection ontologyId={ontologyId} latest={overview.latest} runId={runParam} onNotify={onNotify} />
          ) : pastRunId && !findingId ? (
            <DoctorPastRun ontologyId={ontologyId} runId={pastRunId} hasLatest={!!latest}>
              {(pastRun) => <Diagnosis ontologyId={ontologyId} run={pastRun} canRun={false} running={running} onRun={run} past handlers={pastHandlers} />}
            </DoctorPastRun>
          ) : (
            diagnosis
          )}
        </>
      ) : view === 'history' ? (
        <DoctorHistory ontologyId={ontologyId} overview={overview} />
      ) : view === 'schedule' ? (
        <DoctorScheduleSection
          key={ontologyId}
          ontologyId={ontologyId}
          doctorEnabled={overview?.enabled !== false}
          hasPermission={hasPermission}
          onSaved={() => void doctor.reload()}
          onNotify={onNotify}
        />
      ) : null}
      {remap.target && semanticModelId && (
        <RemapFieldDialog
          open
          modelId={semanticModelId}
          elementId={remap.target.elementId}
          fieldLabel={remap.target.fieldKey}
          currentColumn={remap.target.column}
          suggestedColumn={remap.target.toColumn}
          onClose={remap.close}
          // The dialog stays open with what is left to do. The finding is the last check-up's and does not change.
          onApplied={() => undefined}
          onRunCheckup={canRun && !running && !rebuilding ? () => run('quick') : undefined}
        />
      )}
    </Box>
  );
}
