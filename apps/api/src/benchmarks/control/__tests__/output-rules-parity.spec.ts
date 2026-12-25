/**
 * Parity of the output rules (BM.18, #255; docs/specs/BENCHMARKS.md §14).
 *
 * The rules that are not the ontology (dialect notes, result shape and time
 * groupings) are shared constants used by the router prompt and the control
 * prompt. Extracting them must not change the agent's prompt: the hashes
 * below were taken from `buildRouterInstructions` before the extraction.
 * A deliberate change to a shared rule updates them (and runs the benchmark,
 * AGENTS.md "Data Agent rules").
 */
import { createHash } from 'crypto';
import { buildRouterInstructions } from '../../../data-agent/agent/prompts/router.prompt';
import { SQL_DIALECT_NOTES, SQL_OUTPUT_RULE } from '../../../data-agent/agent/prompts/output-rules.prompt';
import { buildControlPrompt } from '../control-prompt';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('shared output rules', () => {
  it.each([
    ['postgresql', 0, '10371ce6fede09b18baed88bb296e296c6e7855d0b673865f5904fe4afa2937b'],
    ['snowflake', 1, '374b80bd2f0332b7bcedbc9c40d80d3cf2c4b41941584f182915f4278d2ea72e'],
    ['s3', 2, 'd1dd22175b1322fe794122e998b755744f4dd9c3b823441e82a08ffab62e2ec6'],
  ] as const)('leave the router instructions byte-identical (%s, round %i)', (db, round, hash) => {
    expect(sha(buildRouterInstructions(db, round))).toBe(hash);
  });

  it('are given to both the router and the control prompt', () => {
    const router = buildRouterInstructions('postgresql', 0);
    const control = buildControlPrompt({ databaseType: 'postgresql', schemaDump: 'TABLE s.t\n  id INTEGER' });
    for (const rule of [SQL_DIALECT_NOTES, SQL_OUTPUT_RULE]) {
      expect(router).toContain(rule);
      expect(control.system).toContain(rule);
    }
  });
});
