/**
 * Domain suggestion (SMQ.19, #482): step 1 (schemas, in code) then step 2
 * (one structured-output call, phase `domains`). Used by the `suggest_domains`
 * node of a generation run and by `POST /semantic-models/:id/domains/suggest`.
 *
 * A call that throws or an answer that does not match the schema is retried
 * once, with the validation error fed back; a second failure falls back to
 * the schema candidates of step 1 and is recorded (`fallback`). Nothing is
 * logged here; the report holds counts and reason codes only.
 */
import type { PromptContext } from '../context/context-block';
import { SystemMessage } from '@langchain/core/messages';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { candidateFromRaw } from '../agent/describe/describe-table';
import { extractTokenUsage } from '../agent/utils';
import { ContextCall, PhaseWindow, endsAllCalls, runWithContext } from '../context/context-window';
import type { RunDomainsReport } from '../agent/report/run-report';
import type { DomainAssignments, DomainDatasetInfo, DomainEntry } from './domain-document';
import { schemaDomains } from './schema-domains';
import { SuggestDomainsOutputSchema, sanitiseDomainSuggestion } from './suggest-domains-output';
import { SUGGEST_DOMAINS_SYSTEM_PROMPT, buildSuggestDomainsPrompt } from './suggest-domains-prompt';
import { budgetCallOptions } from '../../common/request-budget';

export interface SuggestDomainsInput {
  llm: BaseChatModel;
  modelName?: string;
  /** The datasets to place. */
  datasets: DomainDatasetInfo[];
  /** Proven relationships as pairs. */
  relationships: Array<{ from: string; to: string }>;
  /** The generation context (and run instructions) of a call about no table. */
  instructions?: PromptContext;
  /** The model of the `domains` phase and its context window. */
  window?: PhaseWindow;
  /** `semanticModel.domains.max`. */
  max: number;
  /**
   * Every dataset of the model, when `datasets` is only part of it (a
   * regeneration): the schema candidates are worked out over the whole model.
   */
  allDatasets?: DomainDatasetInfo[];
  /** Domains the model already has; a suggestion with the same name reuses the entry. */
  existingDomains?: Array<{ name: string; description?: string; datasets: string[] }>;
}

export interface SuggestDomainsResult {
  /** Suggested domains (status `suggested`) that are not in `existingDomains`. */
  domains: DomainEntry[];
  /** One entry per dataset of the input; the name of an existing domain takes that domain's letter case. */
  assignments: DomainAssignments;
  report: RunDomainsReport;
  usage: { prompt: number; completion: number; total: number };
  calls: number;
}

const lc = (s: string) => s.trim().toLowerCase();

/** One call; the raw message is kept so a schema-invalid answer can be read and its error fed back. */
async function invokeSuggestDomains(llm: BaseChatModel, prompt: string, call: ContextCall): Promise<{ candidate: unknown; raw: any }> {
  const system = new SystemMessage(SUGGEST_DOMAINS_SYSTEM_PROMPT);
  let structured: { invoke: (input: unknown, options?: { signal: AbortSignal }) => Promise<any> } | null = null;
  try {
    structured = llm.withStructuredOutput(SuggestDomainsOutputSchema, { name: 'suggest_domains', includeRaw: true }) as any;
  } catch {
    structured = null; // the model has no tool calling: plain text with JSON
  }
  if (structured) {
    const result = await runWithContext(llm, prompt, call, (message) => structured!.invoke([system, message], ...budgetCallOptions()));
    return { candidate: result?.parsed ?? candidateFromRaw(result?.raw), raw: result?.raw };
  }
  const raw = await runWithContext(llm, prompt, call, (message) => llm.invoke([system, message], ...budgetCallOptions()));
  return { candidate: candidateFromRaw(raw), raw };
}

export async function suggestDomains(input: SuggestDomainsInput): Promise<SuggestDomainsResult> {
  const names = input.datasets.map((d) => d.name);
  const target = new Set(names);
  const existing = new Map((input.existingDomains ?? []).map((d) => [lc(d.name), d.name]));

  // Step 1: schema candidates over the whole model, kept for the datasets to place
  const step1 = schemaDomains(input.allDatasets ?? input.datasets);
  const technical = new Set(step1.technical);
  const candidateOf = (name: string) => step1.assignments[name]?.domain ?? null;
  const candidateMembers = new Map<string, Set<string>>();
  for (const n of names) {
    const c = candidateOf(n);
    if (!c) continue;
    if (!candidateMembers.has(lc(c))) candidateMembers.set(lc(c), new Set());
    candidateMembers.get(lc(c))!.add(n);
  }

  const usage = { prompt: 0, completion: 0, total: 0 };
  let calls = 0;

  // Step 2: one structured-output call, one retry
  let previousError: string | undefined;
  let failure: 'llm_error' | 'invalid_response' = 'invalid_response';
  for (let attempt = 1; attempt <= 2; attempt++) {
    const prompt = buildSuggestDomainsPrompt({
      modelName: input.modelName || 'Semantic model',
      datasets: input.datasets.map((d) => ({
        name: d.name,
        label: d.label,
        description: d.description,
        schema: d.schema,
        schemaDomain: candidateOf(d.name),
        technical: technical.has(d.name),
      })),
      relationships: input.relationships,
      max: input.max,
      instructions: input.instructions || undefined,
      existingDomains: input.existingDomains,
      previousError,
    });
    let call: { candidate: unknown; raw: any };
    try {
      calls += 1;
      call = await invokeSuggestDomains(input.llm, prompt, { phase: 'domains', ...input.window, context: input.instructions });
    } catch (err) {
      if (endsAllCalls(err)) throw err;
      failure = 'llm_error';
      previousError = undefined; // a provider error: ask the same again
      continue;
    }
    const t = extractTokenUsage(call.raw ?? {});
    usage.prompt += t.prompt;
    usage.completion += t.completion;
    usage.total += t.total;

    const sanitised = call.candidate == null ? null : sanitiseDomainSuggestion(call.candidate, names, input.max);
    if (!sanitised || !sanitised.ok) {
      failure = 'invalid_response';
      previousError = sanitised ? sanitised.error : 'The answer was not a JSON object.';
      continue;
    }

    const domains: DomainEntry[] = [];
    const assignments: DomainAssignments = {};
    for (const n of names) assignments[n] = { domain: null };
    let fromSchema = 0;
    let fromAi = 0;
    for (const d of sanitised.domains) {
      const reused = existing.get(lc(d.name));
      const name = reused ?? d.name;
      for (const ds of d.datasets) assignments[ds.name] = { domain: name, ...(ds.reason ? { reason: ds.reason } : {}) };
      if (reused) continue;
      // A schema candidate kept as it was (same name, same datasets) stays a schema domain
      const members = candidateMembers.get(lc(d.name));
      const unchanged = !!members && members.size === d.datasets.length && d.datasets.every((x) => members.has(x.name));
      const schemaEntry = unchanged ? step1.domains.find((s) => lc(s.name) === lc(d.name)) : undefined;
      if (schemaEntry) fromSchema += 1;
      else fromAi += 1;
      domains.push({
        name: schemaEntry?.name ?? d.name,
        description: d.description || schemaEntry?.description || '',
        origin: schemaEntry ? 'schema' : 'ai',
        status: 'suggested',
      });
    }
    return {
      domains,
      assignments,
      report: {
        answer: 'suggested',
        suggested: domains.length,
        fromSchema,
        fromAi,
        unassignedDatasets: names.filter((n) => !assignments[n].domain).length,
        droppedNames: sanitised.counts.droppedNames,
      },
      usage,
      calls,
    };
  }

  // Fallback: the schema candidates of step 1
  const assignments: DomainAssignments = {};
  const used = new Map<string, DomainEntry>();
  for (const n of names) {
    const a = step1.assignments[n];
    if (!target.has(n) || !a?.domain) {
      assignments[n] = { domain: null };
      continue;
    }
    const reused = existing.get(lc(a.domain));
    assignments[n] = { domain: reused ?? a.domain, ...(a.reason ? { reason: a.reason } : {}) };
    if (!reused) {
      const entry = step1.domains.find((s) => lc(s.name) === lc(a.domain!));
      if (entry) used.set(lc(entry.name), entry);
    }
  }
  const domains = step1.domains.filter((s) => used.has(lc(s.name)));
  const assigned = names.filter((n) => assignments[n].domain).length;
  return {
    domains,
    assignments,
    report: {
      answer: assigned > 0 ? 'schema_only' : 'failed',
      suggested: domains.length,
      fromSchema: domains.length,
      fromAi: 0,
      unassignedDatasets: names.length - assigned,
      droppedNames: 0,
      fallback: failure,
    },
    usage,
    calls,
  };
}
