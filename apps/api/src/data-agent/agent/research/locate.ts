import { Logger } from '@nestjs/common';
import type { BusinessTermsCatalog, CatalogConcept } from '../../../ontologies/grounding/business-terms';
import type { GroundingService } from '../../../ontologies/grounding/grounding.service';
import type { ContextPack, GroundingOptions } from '../../../ontologies/grounding/grounding.types';
import type { LocatedMapping, LocatedSubQuestion, ResearchBrief, ResearchSubQuestion } from './types';
import { routeSteps } from '../utils/source-routing';

/**
 * Research Locate stage (DA4.10, #343; docs/specs/DATA_AGENT_RESEARCH.md
 * sections 2 and 3). Stage 2 of a Deep research run: for each sub-question of
 * the brief, code finds the datasets, fields and metrics through the concept
 * mappings and builds the context pack the sub-run will use.
 *
 * Code only: no chat model is called. Each located sub-question costs one
 * embedding call (`GroundingService.buildContextPackForSubQuestion`); a
 * sub-question refused here costs none. The business layer is read through
 * `BusinessTermsReader` (Cypher filtered by `ontologyId`, the stored mappings
 * in PostgreSQL), never the write service. A business relationship never
 * becomes a join: the joins are the resolver's.
 *
 * - A concept with nothing mapped (status `none`, unknown to the projection,
 *   or mapped only to datasets the semantic model lacks) makes the
 *   sub-question `not_answerable` with `no_data_yet`; it is not run and no
 *   other dataset stands in for it.
 * - When no connected group of the pack holds a dataset of every concept, the
 *   sub-question is `not_answerable` with `no_join_path`, naming the datasets.
 *
 * Logs hold ids, names, counts and timings, never the question or a
 * sub-question's text.
 */

const logger = new Logger('ResearchLocate');

export interface LocateDeps {
  grounding: Pick<
    GroundingService,
    'buildContextPackForSubQuestion' | 'loadBusinessCatalog' | 'loadConceptMappingFields'
  >;
  ontologyId: string;
  /** Grounding overrides (connection dialect, caps); the stored settings otherwise. */
  settings?: GroundingOptions;
}

export interface LocateSubQuestionInput {
  brief: ResearchBrief;
  subQuestion: ResearchSubQuestion;
  /** Datasets of the findings the sub-question depends on. */
  carryDatasets?: string[];
  /** The business catalog, read once per run (`locateBrief` does). */
  catalog?: BusinessTermsCatalog;
  /** Mapping fields per concept, read once per run (`locateBrief` does). */
  mappingFields?: ReadonlyMap<string, Array<{ dataset: string; fields: string[] }>>;
}

export interface LocateResult {
  /** Store at `metadata.research.located[]`. */
  located: LocatedSubQuestion;
  /** The sub-run's context pack; null when the sub-question is `not_answerable` before grounding. */
  pack: ContextPack | null;
}

export interface LocateBriefOptions {
  /**
   * Datasets carried into a sub-question from the findings it depends on.
   * Default: the datasets the dependencies' located packs hold (#344 passes
   * the datasets its findings actually used).
   */
  carryDatasets?: (subQuestion: ResearchSubQuestion, locatedSoFar: ReadonlyMap<string, LocateResult>) => string[];
}

/** Brief concepts that no sub-question names and that have data: context for every pack. */
export function briefContextConcepts(brief: ResearchBrief): string[] {
  const named = new Set(brief.subQuestions.flatMap((sq) => sq.concepts));
  const noData = new Set(brief.noData);
  return brief.concepts
    .filter((c) => !named.has(c.name) && !noData.has(c.name) && c.status !== 'none')
    .map((c) => c.name);
}

/**
 * Locate one sub-question: decide in code whether it can run, and build its
 * context pack when it can.
 */
export async function locateSubQuestion(deps: LocateDeps, input: LocateSubQuestionInput): Promise<LocateResult> {
  const started = Date.now();
  const { subQuestion } = input;
  const concepts = [...new Set(subQuestion.concepts)];
  const contextConcepts = briefContextConcepts(input.brief).filter((c) => !concepts.includes(c));
  const catalog = input.catalog ?? (await deps.grounding.loadBusinessCatalog(deps.ontologyId));
  const allNames = [...concepts, ...contextConcepts];
  const mappingFields =
    input.mappingFields ?? (await deps.grounding.loadConceptMappingFields(deps.ontologyId, allNames));
  const byName = new Map(catalog.concepts.map((c) => [c.name, c]));
  const warnings: string[] = [];

  // ── Concepts with no data: refused, never answered from another dataset ──
  const noData: string[] = [];
  for (const name of concepts) {
    const c = byName.get(name);
    if (!c || c.status === 'none') {
      noData.push(name);
    } else if (c.mapsTo.length === 0) {
      // A value type or a calculated concept has no mapping of its own; anything else with no dataset has no data
      if (c.status === null) warnings.push(`concept_without_own_mapping:${name}`);
      else noData.push(name);
    }
  }
  const mappings = locatedMappings(allNames, byName, mappingFields);
  const base = {
    subQuestionId: subQuestion.id,
    concepts,
    ...(contextConcepts.length > 0 ? { contextConcepts } : {}),
    mappings,
  };

  if (noData.length > 0) {
    const located: LocatedSubQuestion = {
      ...base,
      datasets: [],
      metrics: [],
      joinStatus: 'not_checked',
      warnings,
      notAnswerable: { reason: 'no_data_yet', detail: `No data is mapped yet to: ${noData.join(', ')}` },
    };
    logLocated(deps.ontologyId, located, Date.now() - started);
    return { located, pack: null };
  }

  // ── The pack: normal retrieval + the concepts' datasets + the carried datasets ──
  const pack = await deps.grounding.buildContextPackForSubQuestion({
    ontologyId: deps.ontologyId,
    text: subQuestion.text,
    concepts,
    contextConcepts,
    carryDatasets: input.carryDatasets ?? [],
    settings: deps.settings,
    businessCatalog: catalog,
    mappingFields,
  });

  // ── Join paths: one connected group must hold a dataset of every concept ──
  const packNames = new Set(pack.datasets.map((d) => d.name));
  const needs = concepts
    .map((name) => ({ name, datasets: (byName.get(name)?.mapsTo ?? []).filter((d) => packNames.has(d)) }))
    .filter((n) => n.datasets.length > 0);
  let joinStatus: LocatedSubQuestion['joinStatus'];
  let notAnswerable: LocatedSubQuestion['notAnswerable'];
  if (pack.joins.status === 'single') {
    joinStatus = 'none_needed';
  } else if (pack.joins.status !== 'not_connected') {
    joinStatus = 'resolved';
  } else {
    const groups = (pack.joins.groups ?? []).map((g) => new Set(g.datasets));
    const covered = groups.some((g) => needs.every((n) => n.datasets.some((d) => g.has(d))));
    if (covered || needs.length < 2) {
      joinStatus = 'resolved';
      warnings.push('unconnected_candidates');
    } else {
      joinStatus = 'no_path';
      const named = [...new Set(needs.flatMap((n) => n.datasets))].sort();
      const sources = deps.settings?.sources;
      // One source that holds a dataset of every concept lacks a path of its own: the sources are not the reason
      const inOne = sources?.keys.some((key) => needs.every((n) => n.datasets.some((d) => sources.sourceKeyOf(d) === key)));
      const across = sources && !inOne ? routeSteps(sources, [{ datasets: named, resolution: { ...pack.joins, status: 'not_connected' } }]) : null;
      notAnswerable =
        across?.status === 'refused'
          ? { reason: across.cannotAnswer.reason, detail: across.cannotAnswer.detail }
          : {
              reason: 'no_join_path',
              detail: `No declared join path connects the datasets of ${needs.map((n) => n.name).join(', ')}: ${named.join(', ')}`,
            };
    }
  }

  const located: LocatedSubQuestion = {
    ...base,
    mappings: mappings.filter((m) => packNames.has(m.dataset)),
    datasets: pack.datasets.map((d) => d.name),
    metrics: pack.metrics.map((m) => m.name),
    joinStatus,
    warnings: [...new Set([...pack.warnings, ...warnings])],
    ...(notAnswerable ? { notAnswerable } : {}),
    ...(pack.decisions ? { decisions: pack.decisions } : {}),
  };
  logLocated(deps.ontologyId, located, Date.now() - started);
  return { located, pack };
}

/**
 * Locate every sub-question of the brief, in brief order (dependencies come
 * first: `dependsOn` names earlier ids only). Reads the business catalog and
 * the mapping fields once. Throws when the business layer cannot be read.
 */
export async function locateBrief(
  deps: LocateDeps,
  brief: ResearchBrief,
  options: LocateBriefOptions = {},
): Promise<{ results: LocateResult[]; located: LocatedSubQuestion[] }> {
  const catalog = await deps.grounding.loadBusinessCatalog(deps.ontologyId);
  const names = [...new Set([...brief.concepts.map((c) => c.name), ...brief.subQuestions.flatMap((sq) => sq.concepts)])];
  const mappingFields = await deps.grounding.loadConceptMappingFields(deps.ontologyId, names);
  const done = new Map<string, LocateResult>();
  for (const subQuestion of brief.subQuestions) {
    const carryDatasets = options.carryDatasets
      ? options.carryDatasets(subQuestion, done)
      : dependencyDatasets(subQuestion, done);
    done.set(
      subQuestion.id,
      await locateSubQuestion(deps, { brief, subQuestion, carryDatasets, catalog, mappingFields }),
    );
  }
  const results = brief.subQuestions.map((sq) => done.get(sq.id)!);
  return { results, located: results.map((r) => r.located) };
}

/** Default carry: the datasets of the dependencies' located mappings (what their concepts read). */
export function dependencyDatasets(
  subQuestion: ResearchSubQuestion,
  located: ReadonlyMap<string, LocateResult>,
): string[] {
  const out: string[] = [];
  for (const id of subQuestion.dependsOn) {
    const dep = located.get(id)?.located;
    if (!dep || dep.notAnswerable) continue;
    for (const m of dep.mappings) if (!out.includes(m.dataset)) out.push(m.dataset);
  }
  return out;
}

/**
 * What of the brief Locate left unread: brief concepts that are neither named
 * by a located sub-question (as a concept or a context concept) nor listed in
 * `noData`, and sub-questions with no located record, or a record with
 * neither a pack's datasets nor a `notAnswerable` reason. Empty lists mean
 * the brief was fully consumed.
 */
export function briefConsumption(
  brief: ResearchBrief,
  located: LocatedSubQuestion[],
): { unreadConcepts: string[]; unlocatedSubQuestions: string[] } {
  const read = new Set([...brief.noData, ...located.flatMap((l) => [...l.concepts, ...(l.contextConcepts ?? [])])]);
  const byId = new Map(located.map((l) => [l.subQuestionId, l]));
  const named = brief.subQuestions.flatMap((sq) => sq.concepts);
  return {
    unreadConcepts: [...new Set([...brief.concepts.map((c) => c.name), ...named])].filter((n) => !read.has(n)),
    unlocatedSubQuestions: brief.subQuestions
      .filter((sq) => {
        const l = byId.get(sq.id);
        if (!l) return true;
        if (sq.concepts.some((c) => !l.concepts.includes(c))) return true;
        return !l.notAnswerable && l.datasets.length === 0;
      })
      .map((sq) => sq.id),
  };
}

function locatedMappings(
  names: string[],
  byName: ReadonlyMap<string, CatalogConcept>,
  mappingFields: ReadonlyMap<string, Array<{ dataset: string; fields: string[] }>>,
): LocatedMapping[] {
  const out: LocatedMapping[] = [];
  for (const concept of names) {
    const entries = mappingFields.get(concept) ?? [];
    for (const dataset of byName.get(concept)?.mapsTo ?? []) {
      const lower = dataset.toLowerCase();
      const fields = entries.filter((e) => e.dataset.toLowerCase() === lower).flatMap((e) => e.fields);
      out.push({ concept, dataset, fields: [...new Set(fields)] });
    }
  }
  return out;
}

function logLocated(ontologyId: string, l: LocatedSubQuestion, ms: number): void {
  logger.log(
    `Located ${l.subQuestionId} for ontology ${ontologyId}: ${l.concepts.length} concepts, ` +
      `${l.mappings.length} mappings, ${l.datasets.length} datasets, ${l.metrics.length} metrics, ` +
      `joins=${l.joinStatus}${l.notAnswerable ? `, not_answerable=${l.notAnswerable.reason}` : ''} in ${ms} ms`,
  );
}
