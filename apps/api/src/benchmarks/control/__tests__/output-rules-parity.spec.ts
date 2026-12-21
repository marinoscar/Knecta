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
    ['postgresql', 0, '3da1606e5a9273b1eb379b71c96842df25c7b80ca2289133562d1da730e20961'],
    ['snowflake', 1, 'aab73f54a39be322c1281c12dcbe6f8aa37798548a2b0880b33b7fcf49c91a25'],
    ['s3', 2, '4d182d304c7952b30b3c29c172a432e7b76b2855f42a3a1760329774857ea7c0'],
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
