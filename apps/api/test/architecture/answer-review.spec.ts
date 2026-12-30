import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * DIAG2.3 (#545) invariants, checked on the source:
 * - an answer review is written only through AnswerReviewService, which only
 *   its controller, the review queue (reads) and the module import;
 * - no agent node or tool, MCP tool, OAuth code or job reaches a review; the
 *   retention job reads `keep_traces` and writes nothing;
 * - the review code never touches verified queries, never calls a model and
 *   never executes a statement (dry run only).
 */
const SRC = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: readFileSync(path, 'utf8'),
}));
const textOf = (path: string) => files.find((f) => f.path === path)!.text;

const DIR = 'data-agent/feedback/';
const SERVICE = `${DIR}answer-review.service.ts`;
const CONTROLLER = `${DIR}answer-review.controller.ts`;
const QUEUE = `${DIR}answer-feedback.service.ts`;
const RETENTION = 'data-agent/diagnostics/trace-retention.service.ts';

describe('answer review (architecture)', () => {
  it('only the service writes the review table', () => {
    const writers = files
      .filter((f) => /dataAgentAnswerReview\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\w*\(/.test(f.text))
      .map((f) => f.path);
    expect(writers).toEqual([SERVICE]);
    // In raw SQL only retention names the table, and only to read it
    expect(files.filter((f) => /data_agent_answer_reviews/.test(f.text)).map((f) => f.path)).toEqual([RETENTION]);
    expect(textOf(RETENTION)).not.toMatch(/(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?data_agent_answer_reviews/i);
  });

  it('only the controller, the review queue and the module import the service; the queue only reads', () => {
    const importers = files.filter((f) => f.path !== SERVICE && /answer-review\.service['"]/.test(f.text)).map((f) => f.path);
    expect(importers.sort()).toEqual(['data-agent/data-agent.module.ts', QUEUE, CONTROLLER].sort());
    expect([...textOf(QUEUE).matchAll(/answerReviews\.(\w+)/g)].map((m) => m[1])).toEqual(['forMessages']);
    const mod = textOf('data-agent/data-agent.module.ts');
    expect(mod.slice(mod.indexOf('exports:'))).not.toContain('AnswerReviewService');
  });

  it('every review route needs ontologies:write', () => {
    const text = textOf(CONTROLLER);
    const routes = text.match(/@(Get|Put|Post|Patch|Delete)\(/g) ?? [];
    const guards = text.match(/@Auth\(\{ permissions: \[PERMISSIONS\.ONTOLOGIES_WRITE\], access: \{ type: 'ontology', level: 'edit', param: 'id' \} \}\)/g) ?? [];
    expect(routes).toHaveLength(3);
    expect(guards).toHaveLength(3);
  });

  it('no agent, MCP, OAuth or job code reaches a review', () => {
    const offending = files
      .filter((f) => /^(data-agent\/agent|mcp|oauth|semantic-models|data-imports|benchmarks)\//.test(f.path) || /\.task\.ts$/.test(f.path))
      .filter((f) => /AnswerReview|answer-review|answer_review/.test(f.text))
      .map((f) => f.path);
    expect(offending).toEqual([]);
  });

  it('the review code never touches verified queries, never calls a model and never executes a query', () => {
    const review = files.filter((f) => f.path.startsWith(`${DIR}answer-review.`));
    expect(review).toHaveLength(4);
    for (const f of review) {
      expect({ file: f.path, touches: /VerifiedQueriesService|dataAgentVerifiedQuery|verified-queries\.service/.test(f.text) }).toEqual({ file: f.path, touches: false });
      expect({ file: f.path, model: /LlmService|\/llm\/|embedding/i.test(f.text) }).toEqual({ file: f.path, model: false });
    }
    const text = textOf(SERVICE);
    expect([...new Set([...text.matchAll(/discoveryService\.(\w+)/g)].map((m) => m[1]))]).toEqual(['validateQuery']);
    expect([...new Set([...text.matchAll(/businessRead\.(\w+)/g)].map((m) => m[1]))]).toEqual(['existingConceptNames']);
    expect(text).toContain('validateReadOnly(');
  });
});
