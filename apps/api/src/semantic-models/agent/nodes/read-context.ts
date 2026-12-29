/**
 * `read_context` (SCE.5, #1339): reads the context of the run part by part,
 * before anything is read from the warehouse. A context that is small beside
 * the window of a phase's model goes whole to its calls; of a larger one each
 * call gets the notes, the general sections and the sections about its tables
 * (`RunCallContext`). What goes to every call and does not fit ends the run
 * here, before its first model call. Logs hold counts only.
 */
import { Logger } from '@nestjs/common';
import type { RunContextService } from '../../context/run-context.service';
import type { ContextShares } from '../../context/context-selection';
import { assertPlansFit, contextContent, isSelected, matchedSections, phasePlans, type MatchedSections } from '../../context/context-content';
import { RunCallContext } from '../../context/run-call-context';
import { NAMES_WAIT_IN_RUN_MS, type OtherTablesReader } from '../../context/schema-tables.service';
import { placesOf, runVocabulary } from '../../context/sections/section-vocabulary';
import { phasesOn, runShape, type ContextCheckSettings } from '../context-check';
import type { RunProgress } from '../run-progress';
import type { AgentStateType } from '../state';

const logger = new Logger('ReadContext');

/** Where the parts of the context are; without it the text of the run is what the person typed. */
export interface RunContextReader {
  parts: Pick<RunContextService, 'sourcesOfRun'>;
  /** The other tables of the schemas of the run; read only for a context that is not sent whole. */
  schemaTables?: OtherTablesReader;
}

export type ReadContextSettings = ContextCheckSettings & { context: ContextShares };

export function createReadContextNode(progress: RunProgress, runId: string, settings: ReadContextSettings, reader?: RunContextReader) {
  return async (state: AgentStateType, config?: { signal?: AbortSignal }) => {
    const parts = reader ? await reader.parts.sourcesOfRun(runId) : [];
    const content = parts.length > 0 ? contextContent(parts) : contextContent([], state.instructions);
    // Notes alone are sent exactly as the run has them
    if (content.documents.length === 0 && state.instructions) {
      content.notes = state.instructions;
      content.characters = state.instructions.length;
    }
    const total = content.noteParts + content.documents.length + content.notRead.length;
    if (total === 0) return { context: null };

    const shape = runShape(state);
    const phases = phasesOn(settings, shape);
    const plans = phasePlans(
      content.characters,
      // A regeneration can come to place its datasets in domains
      settings.domainsEnabled && !phases.includes('domains') ? [...phases, 'domains'] : phases,
      settings.windows,
      settings.context,
    );
    let sections: MatchedSections | null = null;
    if (Object.values(plans).some(isSelected)) {
      const signal = config?.signal;
      const vocabulary = runVocabulary(state.tables, state.regeneration?.base, state.sources);
      const others =
        content.documents.length > 0
          ? await reader?.schemaTables?.othersThan(placesOf(vocabulary, state.sources), { waitMs: NAMES_WAIT_IN_RUN_MS, signal })
          : undefined;
      sections = await matchedSections(content.documents, vocabulary, { others, signal });
    }
    if (sections) assertPlansFit(Object.fromEntries(phases.map((phase) => [phase, plans[phase]])), content.notes, sections.general);

    progress.counted('read_context', total - content.notRead.length, total);
    logger.log(
      `Run ${runId}: context of ${total} source(s), ${content.notRead.length} not read` +
        (sections ? `, ${sections.general.length} general and ${sections.targeted.length} targeted section(s), ${sections.notInRun.length} about other tables` : ', sent whole'),
    );
    return { context: new RunCallContext(content, plans, sections, state.tables) };
  };
}
