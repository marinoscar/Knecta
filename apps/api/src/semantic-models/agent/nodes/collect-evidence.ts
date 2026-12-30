/**
 * `collect_evidence` (SCE.13, #1347): reads the view definitions and the SQL
 * files of the run, and the query history of the connections that have it
 * switched on (#1349), and stores what they claim about its tables
 * (`evidence/collect-run-evidence.ts`, `evidence/collect-history.ts`). The
 * later steps get the claims through the state (#1348), with the tables that
 * each part and section of the context names. Logs
 * hold counts and codes, never a name or SQL.
 */
import { Logger } from '@nestjs/common';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import { givenSections } from '../../context/given-context';
import type { RunContextService } from '../../context/run-context.service';
import { collectRunHistory } from '../../evidence/collect-history';
import { collectRunEvidence, withSources } from '../../evidence/collect-run-evidence';
import type { EvidenceStore } from '../../evidence/evidence-store';
import { observedUsage } from '../../evidence/observed-usage';
import type { RunHistoryService } from '../../evidence/run-history.service';
import { modelTablesOf, namedTables, otherModelTables, profiledTables } from '../../evidence/run-tables';
import type { RunProgress } from '../run-progress';
import type { AgentStateType } from '../state';

const logger = new Logger('CollectEvidence');

export interface CollectEvidenceSettings {
  enabled: boolean;
  views: { enabled: boolean };
  queryHistory: { enabled: boolean; maxStatements: number };
  denyPatterns: string[];
  maxValuesPerField: number;
}

/** What the graph needs to collect evidence; a graph without it (a replay) skips the step. */
export interface RunEvidence {
  store: EvidenceStore;
  context: Pick<RunContextService, 'partsOfRun'>;
  /** Without it no query history is read. */
  history?: RunHistoryService;
}

export function createCollectEvidenceNode(
  discovery: Pick<DiscoveryService, 'listViewDefinitions' | 'queryHistoryAccess' | 'countQueryHistory' | 'readQueryHistory'>,
  progress: RunProgress,
  runId: string,
  settings: CollectEvidenceSettings,
  evidence?: RunEvidence,
) {
  return async (state: AgentStateType, config?: { signal?: AbortSignal }) => {
    if (!evidence) return { evidence: null };
    const parts = await evidence.context.partsOfRun(runId);
    // Also without evidence from SQL: an element says which parts of the context named it
    const contextGiven = await givenSections(parts, parts.length > 0 ? namedTables(state) : [], state.context?.sectionTexts());
    if (!settings.enabled) return { evidence: null, contextGiven };
    const { denyPatterns, maxValuesPerField } = settings;
    const about = { runId, sources: state.sources, tables: profiledTables(state), otherTables: otherModelTables(state), denyPatterns, maxValuesPerField };
    const written = await collectRunEvidence(
      { ...about, parts, readViews: settings.views.enabled },
      {
        discovery,
        store: evidence.store,
        signal: config?.signal,
        onProgress: (done, total) => progress.counted('collect_evidence', done, total),
      },
    );
    // Read before the history: its claims come with those of earlier runs
    const claims = written ? await evidence.store.readClaims({ runId }) : [];
    const before = written?.statementsRead ?? 0;
    const history =
      settings.queryHistory.enabled && evidence.history
        ? await collectRunHistory(
            { ...about, semanticModelId: state.regeneration?.semanticModelId ?? null, modelTables: modelTablesOf(state), maxStatements: settings.queryHistory.maxStatements },
            {
              discovery,
              store: evidence.store,
              history: evidence.history,
              signal: config?.signal,
              onProgress: (done, total) => progress.counted('collect_evidence', before + done, before + total),
            },
          )
        : null;
    const report = withSources(written, history?.sources ?? []);
    if (report) {
      const codes = report.sources.flatMap((s) => (s.code ? [`${s.sourceKind}:${s.code}`] : []));
      logger.log(
        `Run ${runId}: read ${report.statementsRead} statements of ${report.sources.length} sources, parsed ${report.statementsParsed}` +
          (codes.length > 0 ? ` (${codes.join(', ')})` : ''),
      );
    }
    return { evidence: report, contextGiven, historyReads: history?.reads ?? [], usage: observedUsage([...claims, ...(history?.claims ?? [])]) };
  };
}
