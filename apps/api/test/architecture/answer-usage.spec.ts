import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * QU.3 (#1054) invariants, checked on the source (docs/specs/QUESTION-USAGE.md):
 * - only the store writes a usage record and its elements; the deletion of an
 *   ontology deletes them;
 * - neither the agent nor MCP or OAuth code reaches the folder: an answer does
 *   not know that it is recorded;
 * - the folder calls no model and never touches a verified query;
 * - only the suggestions service writes a dismissal (QU.6, #1057).
 */
const SRC = join(__dirname, '..', '..', 'src');
const FOLDER = 'data-agent/usage/';
const STORE = `${FOLDER}answer-usage.store.ts`;
const SUGGESTIONS = `${FOLDER}answer-suggestions.service.ts`;
const DELETION = 'ontologies/deletion/deletion-rows.ts';

interface Source {
  path: string;
  text: string;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files: Source[] = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: readFileSync(path, 'utf8'),
}));
const inFolder = files.filter((f) => f.path.startsWith(FOLDER));

const IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
const importsOf = (f: Source) => [...f.text.matchAll(IMPORT)].map((m) => m[1]);

const writes = (f: Source) => /dataAgentAnswerUsage(Element)?\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|upsert)\s*\(/.test(f.text);
const deletes = (f: Source) => /dataAgentAnswerUsage(Element)?\s*\.\s*(delete|deleteMany)\s*\(/.test(f.text);
/** The deletion of an ontology only deletes them (ontology-deletion.spec.ts). */
const writesDismissal = (f: Source) =>
  /dataAgentQuerySuggestionDismissal\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(/.test(f.text);
/** SQL that writes a table of usage. */
const writesRaw = (f: Source) => /\b(insert\s+into|update|merge\s+into|delete\s+from)\s+"?data_agent_(answer_usage|query_suggestion_dismissals)/i.test(f.text);
/** An import of the folder, or a name of it. */
const reachesUsage = (f: Source) =>
  importsOf(f).some((from) => /(^|\/)usage\/|(^|\/)(answer-usage|answer-suggestions|derive-usage|usage-model-facts|usage\.types)/.test(from)) ||
  /\b(AnswerUsageRecorder|UsageModelFactsReader|AnswerUsageService|AnswerSuggestionsService|UsageGroupsReader|rankSuggestions|saveAnswerUsage|deriveAnswerUsage|dataAgentAnswerUsage\w*|dataAgentQuerySuggestionDismissal)\b/.test(f.text);
/** The shared rate limiter lives in the OAuth folder and is no OAuth code. */
const callsModel = (f: Source) =>
  importsOf(f).some((from) => !from.endsWith('/oauth/rate-limiter') && /(^|\/)(llm|embedding|ai-usage|mcp|oauth)(\/|$)|langchain|openai|anthropic/i.test(from)) ||
  /\b(LlmService|EmbeddingService|EmbeddingProvider|getChatModel)\b/.test(f.text);
const touchesVerifiedQueries = (f: Source) =>
  importsOf(f).some((from) => /verified-queries\.(service|controller)/.test(from)) || /\b(VerifiedQueriesService|VerifiedQueriesController|dataAgentVerifiedQuery)\b/.test(f.text);

const paths = (found: Source[]) => found.map((f) => f.path).sort();

describe('answer usage (architecture)', () => {
  it('only the store writes a usage record and its elements', () => {
    expect(paths(files.filter(writes))).toEqual([STORE]);
    // The store itself deletes old records with raw SQL (retention, #1055)
    expect(paths(files.filter(writesRaw)).filter((p) => p !== STORE)).toEqual([]);
  });

  it('only the store and the deletion of an ontology delete one', () => {
    expect(paths(files.filter(deletes)).filter((p) => p !== DELETION)).toEqual([STORE]);
  });

  it('only the suggestions service, and the deletion of an ontology, write a dismissal', () => {
    expect(paths(files.filter(writesDismissal))).toEqual([SUGGESTIONS, DELETION].sort());
  });

  it('no MCP, OAuth or agent code reaches it', () => {
    const outside = files.filter((f) => /^(mcp|oauth|data-agent\/agent)\//.test(f.path));
    expect(outside.length).toBeGreaterThan(50);
    expect(paths(outside.filter(reachesUsage))).toEqual([]);
  });

  it('it calls no model and never touches a verified query', () => {
    expect(inFolder.length).toBeGreaterThan(5);
    expect(paths(inFolder.filter(callsModel))).toEqual([]);
    expect(paths(inFolder.filter(touchesVerifiedQueries))).toEqual([]);
  });

  it('the recorder is started beside the answer, at the three places one ends', () => {
    const calls = files.flatMap((f) => [...f.text.matchAll(/^.*usageRecorder\?*\.record\w*\(/gm)].map((m) => `${f.path}: ${m[0].trim()}`));
    const call = 'void this.usageRecorder?.record(';
    expect(calls.sort()).toEqual([
      `data-agent/data-agent.service.ts: ${call}`,
      `data-agent/live-answers.service.ts: ${call}`,
      `data-agent/live-answers.service.ts: ${call}`,
    ]);
  });

  it('the checks see what they look for', () => {
    const file = (text: string): Source => ({ path: 'x.ts', text });
    expect(writes(file('await tx.dataAgentAnswerUsage.upsert({})'))).toBe(true);
    expect(writes(file('await tx.dataAgentAnswerUsageElement\n  .createMany({})'))).toBe(true);
    expect(writes(file('await prisma.dataAgentAnswerUsage.findMany({})'))).toBe(false);
    expect(writesRaw(file('`INSERT INTO data_agent_answer_usage_elements (id) VALUES (1)`'))).toBe(true);
    expect(writesDismissal(file('await tx.dataAgentQuerySuggestionDismissal.upsert({})'))).toBe(true);
    expect(writesDismissal(file('await tx.dataAgentQuerySuggestionDismissal.count({})'))).toBe(false);
    expect(reachesUsage(file('constructor(private readonly s: AnswerSuggestionsService) {}'))).toBe(true);
    expect(reachesUsage(file("import { deriveX } from '../usage/derive-usage';"))).toBe(true);
    expect(reachesUsage(file("import { x } from '../utils/token-usage';"))).toBe(false);
    expect(callsModel(file("import { LlmModule } from '../../llm/llm.module';"))).toBe(true);
    expect(callsModel(file("import { OAuthService } from '../../oauth/oauth.service';"))).toBe(true);
    expect(callsModel(file("import { InMemoryRateLimiter } from '../../oauth/rate-limiter';"))).toBe(false);
    expect(touchesVerifiedQueries(file("import { x } from '../../ontologies/verified-queries/verified-queries.service';"))).toBe(true);
  });
});
