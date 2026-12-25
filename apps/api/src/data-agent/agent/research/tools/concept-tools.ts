import { Logger, NotFoundException } from '@nestjs/common';
import { DynamicStructuredTool, type StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
// Types only: the services are injected by the caller (the scope node, #342).
import type { BusinessOntologyReadService, ConceptDetail } from '../../../../ontologies/business/business-ontology-read.service';
import type { BusinessSlicesService } from '../../../../ontologies/business/business-slices.service';
import type { BusinessSearchService } from '../../../../ontologies/business/business-search.service';
import { BUSINESS_CONCEPT_KINDS } from '../../../../ontologies/business/dto/business-search.dto';
import { OVERVIEW_STATUS_CODES } from '../../../../ontologies/business/business-slices';
import type { MappingStatus } from '../../../../ontologies/business/mapping-status';
import type { ConceptToolBudget } from './concept-tool-budget';
import {
  CONCEPT_TOOL_CAPS as CAPS,
  CONCEPT_TOOL_LIMIT_TEXT,
  cut,
  fitToCap,
  relationshipSentences,
  wrapAsData,
} from './concept-tool-format';

/**
 * Bounded, read-only concept tools of the research scope stage (DA4.8, #341;
 * docs/specs/DATA_AGENT_RESEARCH.md section 4).
 *
 * - Read through the business read services only, never the write service,
 *   never Cypher written here, never a Neo4j driver.
 * - Scoped to the run's `ontologyId`, taken from this factory; no tool input
 *   carries an ontology.
 * - Return names, definitions, sentences and counts, never a dataset, table,
 *   column, mapping or SQL: every result is built field by field from an
 *   allow-list, so a field a read service adds later is not passed on.
 * - Share one per-run budget (`dataAgent.research.maxConceptToolCalls`); over
 *   it a tool returns CONCEPT_TOOL_LIMIT_TEXT and does no work.
 * - Results are wrapped as data (fixed preamble and a delimited block) and
 *   capped at 6,000 characters.
 * - Each call is reported to `onToolCall` (tool name, concept names returned,
 *   outcome, timing). The search text and descriptions are never logged or
 *   reported. There is no tool-call hook on the LLM trace yet: the scope node
 *   (#342) passes `onToolCall` and records each call on the run's trace.
 */

export const CONCEPT_TOOL_NAMES = ['search_concepts', 'get_concept', 'concept_neighbourhood', 'concept_hierarchy'] as const;
export type ConceptToolName = (typeof CONCEPT_TOOL_NAMES)[number];

export type ConceptToolOutcome = 'ok' | 'not_found' | 'limit_reached' | 'error';

/** One tool call as recorded on the trace. Never search text or a description. */
export interface ConceptToolCallRecord {
  tool: ConceptToolName;
  outcome: ConceptToolOutcome;
  /** Concept names in the result, in result order; for `search_concepts` a value type is followed by its owner. */
  concepts: string[];
  truncated: boolean;
  /** Calls counted so far in this run (this one included when it ran) and the cap. */
  used: number;
  max: number;
  startedAt: number;
  completedAt: number;
  durationMs: number;
}

export interface ConceptToolsOptions {
  /** The run's ontology (the chat's). The model cannot pass another one. */
  ontologyId: string;
  readService: Pick<BusinessOntologyReadService, 'getConcept'>;
  slices: Pick<BusinessSlicesService, 'neighbourhood' | 'hierarchy' | 'overview'>;
  search: Pick<BusinessSearchService, 'search'>;
  /** Shared per-run counter: `createConceptToolBudget(settings.research.maxConceptToolCalls)`. */
  budget: ConceptToolBudget;
  /** Called once per tool call, after it ends (also over the cap). Errors in it are ignored. */
  onToolCall?: (record: ConceptToolCallRecord) => void;
}

const logger = new Logger('ResearchConceptTools');

const NAME = z.string().trim().min(1).max(CAPS.nameChars);

export const searchConceptsSchema = z.object({
  query: z.string().trim().min(CAPS.queryMin).max(CAPS.queryMax).describe('What to look for, in business words (2 to 200 characters)'),
  limit: z.number().int().min(1).max(CAPS.searchMaxLimit).default(CAPS.searchDefaultLimit).describe('Results to return, 1 to 10'),
  kind: z
    .enum(BUSINESS_CONCEPT_KINDS)
    .optional()
    .describe('entity: things the business talks about; value: single attributes of them; omit for both'),
});

export const getConceptSchema = z.object({
  name: NAME.describe('Exact concept name, as a tool returned it'),
});

export const conceptNeighbourhoodSchema = z.object({
  name: NAME.describe('Exact concept name at the centre'),
  depth: z.number().int().min(1).max(CAPS.neighbourhoodMaxDepth).default(1).describe('Hops from the centre, 1 or 2'),
});

export const conceptHierarchySchema = z.object({
  parent: NAME.optional().describe('Concept whose direct kinds to list; omit for the top level'),
});

const STATUS_BY_CODE = new Map<number, MappingStatus>(
  Object.entries(OVERVIEW_STATUS_CODES).map(([status, code]) => [code, status as MappingStatus]),
);

interface ToolResult {
  text: string;
  outcome: ConceptToolOutcome;
  concepts: string[];
  truncated: boolean;
}

function notFound(name: string): ToolResult {
  return { text: wrapAsData({ found: false, name, message: 'not found' }), outcome: 'not_found', concepts: [], truncated: false };
}

function unavailable(): ToolResult {
  return {
    text: wrapAsData({ found: false, message: 'the business ontology could not be read; continue with what you have' }),
    outcome: 'error',
    concepts: [],
    truncated: false,
  };
}

/**
 * A structured tool from a zod schema. `DynamicStructuredTool` is built with an
 * erased config: the generic `tool()` helper makes TypeScript instantiate the
 * zod types too deeply (TS2589). The schema still validates every input.
 */
function makeTool<S extends z.ZodTypeAny>(
  func: (input: z.infer<S>) => Promise<string>,
  fields: { name: ConceptToolName; description: string; schema: S },
): StructuredToolInterface {
  return new DynamicStructuredTool({ ...fields, func } as never) as unknown as StructuredToolInterface;
}

/** Build the four tools for one research run. */
export function createConceptTools(options: ConceptToolsOptions): StructuredToolInterface[] {
  const { ontologyId, readService, slices, search, budget, onToolCall } = options;

  async function run(toolName: ConceptToolName, work: () => Promise<ToolResult>, notFoundName?: string): Promise<string> {
    const startedAt = Date.now();
    let result: ToolResult;
    if (!budget.tryUse()) {
      result = { text: CONCEPT_TOOL_LIMIT_TEXT, outcome: 'limit_reached', concepts: [], truncated: false };
    } else {
      try {
        result = await work();
      } catch (error) {
        if (error instanceof NotFoundException && notFoundName !== undefined) {
          result = notFound(notFoundName);
        } else {
          // The error message of a read service holds no description or search text.
          logger.warn(
            `Concept tool ${toolName} failed for ontology ${ontologyId}: ${error instanceof Error ? error.constructor.name : 'error'}`,
          );
          result = unavailable();
        }
      }
    }
    const completedAt = Date.now();
    // Log ids, the tool name, counts, outcome and timing only.
    logger.debug(
      `Concept tool ${toolName} ontology=${ontologyId} outcome=${result.outcome} results=${result.concepts.length} ` +
        `used=${budget.used}/${budget.max} durationMs=${completedAt - startedAt}`,
    );
    if (onToolCall) {
      try {
        onToolCall({
          tool: toolName,
          outcome: result.outcome,
          concepts: result.concepts,
          truncated: result.truncated,
          used: budget.used,
          max: budget.max,
          startedAt,
          completedAt,
          durationMs: completedAt - startedAt,
        });
      } catch {
        // A trace recorder failure never fails the tool.
      }
    }
    return result.text;
  }

  /** Mapping status and domain of entity concepts, from the cached overview; empty when it cannot be read. */
  async function overviewIndex(): Promise<Map<string, { status: MappingStatus | null; domain: string | null }>> {
    try {
      const o = await slices.overview(ontologyId);
      const index = new Map<string, { status: MappingStatus | null; domain: string | null }>();
      o.names.forEach((n, i) =>
        index.set(n, { status: STATUS_BY_CODE.get(o.status[i]) ?? null, domain: o.domains[o.domain[i]] ?? null }),
      );
      return index;
    } catch {
      return new Map();
    }
  }

  const searchConcepts = makeTool(
    async ({ query, limit, kind }: z.infer<typeof searchConceptsSchema>) =>
      run('search_concepts', async () => {
        const response = await search.search(ontologyId, { q: query, types: ['concept'], limit, ...(kind ? { conceptKind: kind } : {}) });
        const hits = response.results.filter((r) => r.type === 'concept').slice(0, limit);
        const statuses = hits.length > 0 ? await overviewIndex() : new Map();
        const results = hits.map((r) => {
          const kindAndDomain = (r.subtitle ?? '').split(' · ');
          const domain = kindAndDomain.length > 1 ? kindAndDomain.slice(1).join(' · ') : null;
          return {
            name: r.key,
            displayName: r.title && r.title !== r.key ? r.title : null,
            type: r.conceptKind ?? null,
            ownerConcept: r.ownerConcept ?? null,
            domain: domain || statuses.get(r.key)?.domain || null,
            summary: cut(r.snippet, CAPS.summaryChars),
            status: statuses.get(r.key)?.status ?? null,
          };
        });
        const { text, payload } = fitToCap(
          { mode: response.mode === 'lexical' ? 'lexical' : 'meaning', results, truncated: false as boolean },
          ['results'],
        );
        const concepts = [...new Set(payload.results.flatMap((r) => (r.ownerConcept ? [r.name, r.ownerConcept] : [r.name])))];
        return { text, outcome: 'ok', concepts, truncated: payload.truncated === true };
      }),
    {
      name: 'search_concepts',
      description:
        'Search the business concepts of this ontology by meaning. Returns concept names, display names, type ' +
        '(entity or value), the entity a value type is an attribute of (ownerConcept), domains, one-sentence summaries and ' +
        'mapping status. Use it to find concepts the starting concepts do not cover.',
      schema: searchConceptsSchema,
    },
  );

  const getConcept = makeTool(
    async ({ name }: z.infer<typeof getConceptSchema>) =>
      run(
        'get_concept',
        async () => {
          const detail: ConceptDetail = await readService.getConcept(ontologyId, name);
          const sentences = [...detail.links, ...detail.flags].flatMap((r) =>
            relationshipSentences({ name: r.name, verbalizes: r.verbalizes, concepts: [detail.name, ...r.concepts] }),
          );
          const payload = {
            name: detail.name,
            displayName: detail.displayName,
            type: detail.type,
            domain: detail.domain,
            definition: cut(detail.document.description, CAPS.definitionChars),
            synonyms: detail.synonyms.slice(0, CAPS.synonyms),
            attributes: detail.attributes.map((a) => a.name).slice(0, CAPS.attributes),
            rules: detail.rules.slice(0, CAPS.rules).map((r) => cut(r, CAPS.ruleChars) as string),
            extends: detail.kindOf,
            subtypes: detail.subtypes,
            status: detail.status,
            relationships: sentences.slice(0, CAPS.relationships),
            truncated:
              (detail.document.description ?? '').trim().length > CAPS.definitionChars ||
              detail.synonyms.length > CAPS.synonyms ||
              detail.attributes.length > CAPS.attributes ||
              detail.rules.length > CAPS.rules ||
              detail.rules.some((r) => r.trim().length > CAPS.ruleChars) ||
              sentences.length > CAPS.relationships,
          };
          const { text, payload: fitted } = fitToCap(
            payload,
            ['relationships', 'rules', 'attributes', 'synonyms', 'subtypes'],
            ['definition'],
          );
          return { text, outcome: 'ok', concepts: [fitted.name], truncated: fitted.truncated === true };
        },
        name,
      ),
    {
      name: 'get_concept',
      description:
        'Read one business concept by its exact name: definition, synonyms, attribute names, rules, the concepts it is ' +
        'a kind of, mapping status and its relationships as sentences.',
      schema: getConceptSchema,
    },
  );

  const conceptNeighbourhood = makeTool(
    async ({ name, depth }: z.infer<typeof conceptNeighbourhoodSchema>) =>
      run(
        'concept_neighbourhood',
        async () => {
          const n = await slices.neighbourhood(ontologyId, name, {
            depth: Math.min(CAPS.neighbourhoodMaxDepth, depth),
            limit: CAPS.neighbourhoodConcepts,
          });
          const concepts = n.concepts.slice(0, CAPS.neighbourhoodConcepts).map((c) => ({
            name: c.name,
            displayName: c.displayName,
            status: c.status,
          }));
          const links = n.relationships.flatMap((r) =>
            relationshipSentences({ name: r.name, verbalizes: r.verbalizes, concepts: r.roles.map((role) => role.concept) }),
          );
          const groups = n.groups.map((g) => ({ around: g.around, label: g.label, count: g.count }));
          const payload = {
            center: n.center,
            concepts,
            links: links.slice(0, CAPS.neighbourhoodLinks),
            groups,
            total: n.total,
            truncated: n.truncated || n.concepts.length > CAPS.neighbourhoodConcepts || links.length > CAPS.neighbourhoodLinks,
          };
          const { text, payload: fitted } = fitToCap(payload, ['links', 'concepts', 'groups']);
          return { text, outcome: 'ok', concepts: fitted.concepts.map((c) => c.name), truncated: fitted.truncated === true };
        },
        name,
      ),
    {
      name: 'concept_neighbourhood',
      description:
        'List the business concepts related to one concept (depth 1 or 2) and the relationships between them as ' +
        'sentences. Large fan-outs come back as groups with a count.',
      schema: conceptNeighbourhoodSchema,
    },
  );

  const conceptHierarchy = makeTool(
    async ({ parent }: z.infer<typeof conceptHierarchySchema>) =>
      run(
        'concept_hierarchy',
        async () => {
          const h = await slices.hierarchy(ontologyId, parent, CAPS.hierarchyRows);
          const rows = h.rows.slice(0, CAPS.hierarchyRows).map((r) => ({
            name: r.name,
            displayName: r.displayName,
            childCount: r.children,
            descendantCount: r.descendants,
          }));
          const { text, payload } = fitToCap(
            { parent: parent ?? null, rows, total: h.total, truncated: h.total > rows.length },
            ['rows'],
          );
          return { text, outcome: 'ok', concepts: payload.rows.map((r) => r.name), truncated: payload.truncated === true };
        },
        parent,
      ),
    {
      name: 'concept_hierarchy',
      description:
        'List one level of the "kind of" hierarchy: the top-level concepts, or the direct kinds of `parent`, with ' +
        'child and descendant counts.',
      schema: conceptHierarchySchema,
    },
  );

  return [searchConcepts, getConcept, conceptNeighbourhood, conceptHierarchy];
}
