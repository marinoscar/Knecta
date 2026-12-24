// ==========================================
// Unit Tests for generate_relationships Node (relationship selection, SMQ.7)
// ==========================================

import { oneSource } from '../../src/semantic-models/agent/__tests__/helpers/generation-stubs';
import { createGenerateRelationshipsNode } from '../../src/semantic-models/agent/nodes/generate-relationships';
import { AgentStateType } from '../../src/semantic-models/agent/state';
import { SemanticModelsService } from '../../src/semantic-models/semantic-models.service';

// ---------------------------------------------------------------------------
// Shared test data
// ---------------------------------------------------------------------------

const declaredCandidate = {
  fromSchema: 'public',
  fromTable: 'orders',
  fromColumns: ['customer_id'],
  toSchema: 'public',
  toTable: 'customers',
  toColumns: ['id'],
  source: 'database_constraint' as const,
  confidence: 'high' as const,
} as any;

const namingCandidate = {
  fromSchema: 'public',
  fromTable: 'orders',
  fromColumns: ['rep_id'],
  toSchema: 'public',
  toTable: 'reps',
  toColumns: ['id'],
  source: 'naming_pattern' as const,
  confidence: 'medium' as const,
  namingScore: 0.9,
} as any;

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });

const datasets = [
  { name: 'orders', source: 'testdb.public.orders', primary_key: ['id'], fields: [field('id'), field('customer_id'), field('rep_id'), field('store_code')] },
  { name: 'customers', source: 'testdb.public.customers', primary_key: ['id'], fields: [field('id'), field('name')] },
  { name: 'reps', source: 'testdb.public.reps', primary_key: ['id'], fields: [field('id'), field('name')] },
  { name: 'stores', source: 'testdb.public.stores', primary_key: ['code'], fields: [field('code'), field('name')] },
] as any[];

const selection = (over: Record<string, unknown> = {}) => ({
  selected_candidate_ids: [],
  proposed_relationships: [],
  model_ai_context: null,
  ...over,
});

const mockRawResponse = {
  content: 'some content',
  usage_metadata: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
};

// ---------------------------------------------------------------------------
// Mock LLM factory
// ---------------------------------------------------------------------------

function createMockLlm(options: {
  structuredResult?: any;
  structuredError?: Error;
  plainResult?: any;
  bindResult?: any;
}): any {
  const mockStructuredInvoke = jest.fn();
  if (options.structuredError) {
    mockStructuredInvoke.mockRejectedValue(options.structuredError);
  } else if (options.structuredResult !== undefined) {
    mockStructuredInvoke.mockResolvedValue(options.structuredResult);
  }

  const mockInvoke = jest.fn();
  if (options.plainResult !== undefined) {
    mockInvoke.mockResolvedValue(options.plainResult);
  }

  const mockBind = jest.fn();
  if (options.bindResult !== undefined) {
    mockBind.mockReturnValue(options.bindResult);
  }

  return {
    withStructuredOutput: jest.fn().mockReturnValue({ invoke: mockStructuredInvoke }),
    invoke: mockInvoke,
    bind: mockBind,
  };
}

// ---------------------------------------------------------------------------
// Describe block
// ---------------------------------------------------------------------------

describe('generate_relationships node (SMQ.7 selection)', () => {
  let mockSemanticModelsService: jest.Mocked<SemanticModelsService>;
  let emitProgress: jest.Mock;
  let state: AgentStateType;

  const node = (llm: any) => createGenerateRelationshipsNode(llm, mockSemanticModelsService, 'run-1', emitProgress);

  beforeEach(() => {
    mockSemanticModelsService = { updateRunProgress: jest.fn().mockResolvedValue(undefined) } as any;
    emitProgress = jest.fn();
    state = {
      ...oneSource(['public.orders', 'public.customers', 'public.reps', 'public.stores'], { database: 'testdb' }),
      sourceDurations: {},
      userId: 'user-1',
      runId: 'run-1',
      modelName: 'Test Model',
      instructions: null,
      osiSpecText: '',
      datasets: [],
      foreignKeys: [],
      tableMetrics: [],
      failedTables: [],
      relationshipCandidates: [],
      junctionTables: [],
      relationshipProposals: [],
      relationshipOutcomes: [],
      relationships: [],
      modelMetrics: [],
      modelAiContext: null,
      semanticModel: null,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      semanticModelId: null,
      error: null,
    } as any;
  });

  it('returns empty arrays when no datasets, without a model call', async () => {
    const mockLlm = createMockLlm({});
    const result = await node(mockLlm)(state);
    expect(result).toEqual({ relationships: [], relationshipProposals: [], modelAiContext: null });
    expect(mockLlm.withStructuredOutput).not.toHaveBeenCalled();
    expect(mockLlm.invoke).not.toHaveBeenCalled();
  });

  it('keeps declared keys, picked ids and proposals with exact names; drops unknown ids and invented names', async () => {
    state.datasets = datasets;
    state.relationshipCandidates = [declaredCandidate, namingCandidate];
    state.tokensUsed = { prompt: 10, completion: 5, total: 15 };
    const mockLlm = createMockLlm({
      structuredResult: {
        parsed: selection({
          selected_candidate_ids: ['c2', 'c9'],
          proposed_relationships: [
            { from: 'orders', from_columns: ['store_code'], to: 'stores', to_columns: ['code'] },
            { from: 'orders', from_columns: ['warehouse_id'], to: 'warehouses', to_columns: ['id'] },
            { from: 'orders', from_columns: ['customer_id'], to: 'customers', to_columns: ['id'] },
          ],
        }),
        raw: mockRawResponse,
      },
    });

    const result: any = await node(mockLlm)(state);
    // Model-level artifacts; metrics come only from propose_metrics (SMQ.8)
    expect(result).not.toHaveProperty('modelMetrics');
    expect(result.modelAiContext).toBeNull();

    expect(result.relationshipProposals.map((r: any) => [r.id, r.name, r.origin])).toEqual([
      ['c1', 'orders_to_customers', 'declared'],
      ['c2', 'orders_to_reps', 'inferred'],
      ['m1', 'orders_to_stores', 'model_suggested'],
    ]);
    expect(result.relationshipProposals[2]).toMatchObject({
      fromColumns: ['store_code'], toColumns: ['code'], fromSchema: 'public', fromTable: 'orders', toTable: 'stores',
    });
    expect(result.relationshipDetail).toMatchObject({
      candidates: 2, declared: 1, picked: 2, modelProposed: 1, unknownIds: 1, droppedNames: 1, duplicateProposals: 1, notPicked: 0,
      retried: false, selectionFailed: false,
    });
    // The node no longer writes relationships: prove_relationships does
    expect(result.relationships).toBeUndefined();
    expect(result.tokensUsed).toEqual({ prompt: 110, completion: 55, total: 165 });
    expect(mockLlm.withStructuredOutput).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ name: 'generate_relationships', includeRaw: true }),
    );
  });

  it('falls back to plain invoke when withStructuredOutput fails', async () => {
    state.datasets = datasets;
    state.relationshipCandidates = [namingCandidate];
    const mockLlm = createMockLlm({
      structuredError: new Error('withStructuredOutput not supported'),
      plainResult: {
        content: JSON.stringify(selection({ selected_candidate_ids: ['c1'] })),
        usage_metadata: { input_tokens: 80, output_tokens: 40, total_tokens: 120 },
      },
    });
    const result: any = await node(mockLlm)(state);
    expect(result.relationshipProposals.map((r: any) => r.name)).toEqual(['orders_to_reps']);
    expect(mockLlm.invoke).toHaveBeenCalledTimes(1);
    expect(result.tokensUsed).toEqual({ prompt: 80, completion: 40, total: 120 });
  });

  it('retries once at temperature 0.2 when the answer is empty despite candidates, and records it', async () => {
    state.datasets = datasets;
    state.relationshipCandidates = [namingCandidate];
    const firstStructuredInvoke = jest.fn().mockResolvedValue({
      parsed: selection(),
      raw: { content: '', usage_metadata: { input_tokens: 50, output_tokens: 20, total_tokens: 70 } },
    });
    const retryLlm = {
      withStructuredOutput: jest.fn().mockReturnValue({
        invoke: jest.fn().mockResolvedValue({
          parsed: selection({ selected_candidate_ids: ['c1'] }),
          raw: { content: '', usage_metadata: { input_tokens: 60, output_tokens: 25, total_tokens: 85 } },
        }),
      }),
      invoke: jest.fn(),
      bind: jest.fn(),
    };
    const mockLlm = {
      withStructuredOutput: jest.fn().mockReturnValue({ invoke: firstStructuredInvoke }),
      invoke: jest.fn(),
      bind: jest.fn().mockReturnValue(retryLlm),
    };

    const result: any = await node(mockLlm)(state);

    expect(emitProgress.mock.calls.filter((c) => c[0].type === 'text' && c[0].content?.includes('Retrying'))).toHaveLength(1);
    expect(result.relationshipProposals).toHaveLength(1);
    expect(result.relationshipDetail.retried).toBe(true);
    expect(result.tokensUsed).toEqual({ prompt: 110, completion: 45, total: 155 });
    expect(mockLlm.bind).toHaveBeenCalledWith(expect.objectContaining({ temperature: 0.2 }));
  });

  it('warns when nothing is selected after the retry', async () => {
    state.datasets = datasets;
    state.relationshipCandidates = [namingCandidate];
    const emptyResult = { parsed: selection(), raw: { content: '', usage_metadata: { input_tokens: 30, output_tokens: 10, total_tokens: 40 } } };
    const retryLlm = { withStructuredOutput: jest.fn().mockReturnValue({ invoke: jest.fn().mockResolvedValue(emptyResult) }), invoke: jest.fn(), bind: jest.fn() };
    const mockLlm = {
      withStructuredOutput: jest.fn().mockReturnValue({ invoke: jest.fn().mockResolvedValue(emptyResult) }),
      invoke: jest.fn(),
      bind: jest.fn().mockReturnValue(retryLlm),
    };
    const result: any = await node(mockLlm)(state);
    expect(
      emitProgress.mock.calls.filter((c) => c[0].type === 'text' && c[0].content?.includes('Warning') && c[0].content?.includes('without relationships')),
    ).toHaveLength(1);
    expect(result.relationshipProposals).toEqual([]);
    expect(result.relationshipDetail).toMatchObject({ retried: true, selectionFailed: false, notPicked: 1 });
  });

  it('a failed call keeps the declared keys only and records the failure', async () => {
    state.datasets = datasets;
    state.relationshipCandidates = [declaredCandidate, namingCandidate];
    const failing = { invoke: jest.fn().mockRejectedValue(new Error('provider down')) };
    const retryLlm = { withStructuredOutput: jest.fn().mockReturnValue(failing), invoke: jest.fn().mockRejectedValue(new Error('down')), bind: jest.fn() };
    const mockLlm = {
      withStructuredOutput: jest.fn().mockReturnValue(failing),
      invoke: jest.fn().mockRejectedValue(new Error('down')),
      bind: jest.fn().mockReturnValue(retryLlm),
    };
    const result: any = await node(mockLlm)(state);
    expect(result.relationshipProposals.map((r: any) => r.origin)).toEqual(['declared']);
    expect(result.relationshipDetail).toMatchObject({ selectionFailed: true, retried: true, notPicked: 1 });
  });

  it('does not retry when no candidates exist and the answer is empty', async () => {
    state.datasets = datasets;
    const mockLlm = createMockLlm({ structuredResult: { parsed: selection(), raw: mockRawResponse } });
    const result: any = await node(mockLlm)(state);
    expect(mockLlm.bind).not.toHaveBeenCalled();
    expect(emitProgress.mock.calls.filter((c) => c[0].type === 'text')).toHaveLength(0);
    expect(result.relationshipProposals).toEqual([]);
  });

  it('marks proposals from a junction table and never asks for many-to-many', async () => {
    state.datasets = datasets;
    state.relationshipCandidates = [declaredCandidate, namingCandidate];
    state.junctionTables = ['public.orders'];
    const mockLlm = createMockLlm({ structuredResult: { parsed: selection({ selected_candidate_ids: ['c2'] }), raw: mockRawResponse } });
    const result: any = await node(mockLlm)(state);
    expect(result.relationshipProposals.every((r: any) => r.junction === true)).toBe(true);
  });

  it('calls updateRunProgress with correct step metadata', async () => {
    state.datasets = datasets;
    const mockLlm = createMockLlm({ structuredResult: { parsed: selection(), raw: mockRawResponse } });
    await node(mockLlm)(state);
    expect(mockSemanticModelsService.updateRunProgress).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({ currentStep: 'generate_relationships', currentStepLabel: 'Generating Relationships', percentComplete: 85 }),
    );
  });
});
