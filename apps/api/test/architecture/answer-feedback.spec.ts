import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * DA4.18 (#351) invariants, checked on the source:
 * - feedback is written only through AnswerFeedbackService, which only the
 *   feedback controllers, the Data Agent controller (read of the user's own
 *   feedback) and the module import;
 * - no MCP tool, OAuth code or job reads or writes feedback;
 * - the feedback code never creates a verified query (a reviewer saves one
 *   through the verified-query endpoint).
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

const SERVICE = 'data-agent/feedback/answer-feedback.service.ts';

describe('answer feedback (architecture)', () => {
  it('only the service writes the feedback table', () => {
    const writers = files
      .filter((f) => /dataAgentAnswerFeedback\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/.test(f.text))
      .map((f) => f.path);
    expect(writers).toEqual([SERVICE]);
    const raw = files.filter((f) => /data_agent_answer_feedback/.test(f.text)).map((f) => f.path);
    expect(raw).toEqual([]);
  });

  it('only the controllers and the module import the service', () => {
    const importers = files
      .filter((f) => f.path !== SERVICE && /answer-feedback\.service['"]/.test(f.text))
      .map((f) => f.path)
      .sort();
    expect(importers).toEqual(
      [
        'data-agent/data-agent.controller.ts',
        'data-agent/data-agent.module.ts',
        'data-agent/feedback/answer-feedback.controller.ts',
      ].sort(),
    );
  });

  it('no MCP, OAuth or job code reaches feedback', () => {
    const offending = files
      .filter((f) => /^(mcp|oauth|semantic-models|data-imports|benchmarks)\//.test(f.path))
      .filter((f) => /AnswerFeedback|answer-feedback|dataAgentAnswerFeedback/.test(f.text))
      .map((f) => f.path);
    expect(offending).toEqual([]);
  });

  it('the feedback code never touches verified queries', () => {
    const feedback = files.filter((f) => f.path.startsWith('data-agent/feedback/'));
    expect(feedback.length).toBeGreaterThan(0);
    for (const f of feedback) {
      expect({ file: f.path, touches: /VerifiedQueriesService|dataAgentVerifiedQuery|verified-queries\.service/.test(f.text) }).toEqual({ file: f.path, touches: false });
    }
  });
});
