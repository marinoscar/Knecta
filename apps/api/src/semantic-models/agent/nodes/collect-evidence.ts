/**
 * `collect_evidence` (SCE.13, #1347): reads the view definitions and the SQL
 * files of the run and stores what they claim about its tables
 * (`evidence/collect-run-evidence.ts`). The later steps get the claims through
 * the state (#1348), with the tables that each part and section of the context names. Logs
 * hold counts and codes, never a name or SQL.
 */
import { Logger } from '@nestjs/common';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import { givenSections } from '../../context/given-context';
import type { RunContextService } from '../../context/run-context.service';
import { collectRunEvidence } from '../../evidence/collect-run-evidence';
import type { EvidenceStore } from '../../evidence/evidence-store';
import { observedUsage } from '../../evidence/observed-usage';
import { namedTables, otherModelTables, profiledTables } from '../../evidence/run-tables';
import type { RunProgress } from '../run-progress';
import type { AgentStateType } from '../state';

const logger = new Logger('CollectEvidence');

export interface CollectEvidenceSettings {
  enabled: boolean;
  views: { enabled: boolean };
  denyPatterns: string[];
  maxValuesPerField: number;
}

/** What the graph needs to collect evidence; a graph without it (a replay) skips the step. */
export interface RunEvidence {
  store: EvidenceStore;
  context: Pick<RunContextService, 'partsOfRun'>;
}

export function createCollectEvidenceNode(
  discovery: Pick<DiscoveryService, 'listViewDefinitions'>,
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
    const report = await collectRunEvidence(
      {
        runId,
        sources: state.sources,
        tables: profiledTables(state),
        otherTables: otherModelTables(state),
        parts,
        readViews: settings.views.enabled,
        denyPatterns: settings.denyPatterns,
        maxValuesPerField: settings.maxValuesPerField,
      },
      {
        discovery,
        store: evidence.store,
        signal: config?.signal,
        onProgress: (done, total) => progress.counted('collect_evidence', done, total),
      },
    );
    if (report) {
      const codes = report.sources.flatMap((s) => (s.code ? [`${s.sourceKind}:${s.code}`] : []));
      logger.log(
        `Run ${runId}: read ${report.statementsRead} statements of ${report.sources.length} sources, parsed ${report.statementsParsed}` +
          (codes.length > 0 ? ` (${codes.join(', ')})` : ''),
      );
    }
    return { evidence: report, contextGiven, usage: report ? observedUsage(await evidence.store.readClaims({ runId })) : [] };
  };
}
