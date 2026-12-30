/**
 * DA5.1 (#471): metadata.activity and the reasoning summary stay with the
 * chat owner. A shared chat returns neither; the MCP answer is built from a
 * fixed list of fields that does not include them.
 */
import { DataAgentService, SHARED_TRACE_SELECT } from '../../data-agent.service';

const ACTIVITY = [
  { type: 'activity', phase: 'router', kind: 'llm_sent', detail: { callIndex: 0, model: 'm' }, atMs: 3 },
  { type: 'activity', phase: 'router', kind: 'llm_thinking', detail: { callIndex: 0, text: 'PRIVATE_THINKING' }, atMs: 9 },
];

describe('activity exposure (DA5.1)', () => {
  it('a shared message carries no metadata.activity, of its model the name only (#1393), and its traces no reasoning summary', () => {
    const service = Object.create(DataAgentService.prototype) as any;
    const message = {
      role: 'assistant',
      content: 'Texas leads.',
      status: 'complete',
      createdAt: new Date(0),
      metadata: { plan: { steps: [] }, activity: ACTIVITY, answerModel: { id: 'm1', name: 'Fast', provider: 'Main account' } },
      llmTraces: [{ phase: 'router', callIndex: 0, reasoningSummary: 'PRIVATE_SUMMARY', model: 'm' }],
    };
    const shared = service.sanitizeMessageForShare(message);
    expect(shared.metadata).toEqual({ plan: { steps: [] }, answerModel: { name: 'Fast' } });
    expect(shared.traces).toEqual([{ phase: 'router', callIndex: 0, model: 'm' }]);
    expect(Object.keys(shared.traces[0]).sort()).toEqual(Object.keys(SHARED_TRACE_SELECT).sort());
    expect(JSON.stringify(shared)).not.toMatch(/PRIVATE_THINKING|PRIVATE_SUMMARY|"activity"/);
  });
});
