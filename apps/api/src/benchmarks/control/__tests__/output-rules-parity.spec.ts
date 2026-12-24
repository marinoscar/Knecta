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
    ['postgresql', 0, '444e372749db976ca16e7d0ec6a25385cd5919cb611eb732673729a4df029a36'],
    ['snowflake', 1, '3b59c54401703c3827819cf89aacd5f21d0162c01d8a800666e155a4462a76d7'],
    ['s3', 2, '49fcbf5dcf7aa941afa007cccd3dc464c91a2a454933355d3185a7784b6b0344'],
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
