import { validateAndFixModel } from '../validation/structural-validator';
import { extractJson, extractTokenUsage } from '../utils';
import { buildGenerateRelationshipsPrompt } from '../prompts/generate-relationships-prompt';
import { createAssembleModelNode } from '../nodes/assemble-model';
import { SemanticModelsService } from '../../semantic-models.service';
import { OSIDialect } from '../osi/types';

// Test Data Helpers
function createValidField() {
  return {
    name: 'id',
    expression: { dialects: [{ dialect: 'ANSI_SQL' as OSIDialect, expression: 'id' }] },
    label: 'ID',
    description: 'Primary key',
    ai_context: { synonyms: ['identifier', 'primary_key', 'record_id'] },
  };
}

function createValidDataset() {
  return {
    name: 'orders',
    label: 'Customer Orders',
    source: 'mydb.public.orders',
    primary_key: ['id'],
    description: 'Order records',
    ai_context: { synonyms: ['order', 'purchase', 'transaction'] },
    fields: [createValidField()],
  };
}

function createValidModel() {
  return {
    semantic_model: [{
      name: 'Test Model',
      description: 'Test semantic model',
      datasets: [createValidDataset()],
      ai_context: { synonyms: ['test'], instructions: 'Test model' },
    }],
  };
}

function createValidMetric() {
  return {
    name: 'total_orders',
    expression: { dialects: [{ dialect: 'ANSI_SQL' as OSIDialect, expression: 'COUNT(*)' }] },
    description: 'Total number of orders',
    ai_context: { synonyms: ['order_count', 'num_orders'] },
  };
}

// Structural Validator Tests
describe('validateAndFixModel', () => {
  it('should pass a valid model', () => {
    const model = createValidModel();
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(true);
    expect(result.fatalIssues).toHaveLength(0);
  });

  it('should warn when dataset is missing label', () => {
    const model = createValidModel();
    delete (model.semantic_model[0].datasets[0] as any).label;
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(true);
    expect(result.warnings.some(w => w.includes('label'))).toBe(true);
  });

  it('should warn when field is missing label', () => {
    const model = createValidModel();
    delete (model.semantic_model[0].datasets[0].fields![0] as any).label;
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(true);
    expect(result.warnings.some(w => w.includes('label'))).toBe(true);
  });

  it('should not warn about label when dataset and field have labels', () => {
    const model = createValidModel();
    const result = validateAndFixModel(model);
    expect(result.warnings.filter(w => w.includes('"label"')).length).toBe(0);
  });

  it('should fail when root has no semantic_model array', () => {
    const result = validateAndFixModel({});
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues[0]).toContain('semantic_model');
  });

  it('should fail when root semantic_model is empty array', () => {
    const result = validateAndFixModel({ semantic_model: [] });
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues[0]).toContain('semantic_model');
  });

  it('should fail when model has no name', () => {
    const model = { semantic_model: [{ datasets: [createValidDataset()] }] };
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues.some(i => i.includes('name'))).toBe(true);
  });

  it('should fail when datasets are empty', () => {
    const model = { semantic_model: [{ name: 'test', datasets: [] }] };
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues.some(i => i.includes('datasets'))).toBe(true);
  });

  it('should auto-fix missing ai_context on model', () => {
    const model = createValidModel();
    delete (model.semantic_model[0] as any).ai_context;
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(true);
    expect(result.fixedIssues.length).toBeGreaterThan(0);
    expect(result.fixedIssues.some(i => i.includes('model-level ai_context'))).toBe(true);
    expect((model.semantic_model[0] as any).ai_context).toBeDefined();
  });

  it('should auto-fix missing ai_context on datasets', () => {
    const model = createValidModel();
    delete (model.semantic_model[0].datasets[0] as any).ai_context;
    const result = validateAndFixModel(model);
    expect(result.fixedIssues.some(i => i.includes('ai_context'))).toBe(true);
    expect((model.semantic_model[0].datasets[0] as any).ai_context).toBeDefined();
  });

  it('should auto-fix missing ai_context on fields', () => {
    const model = createValidModel();
    delete (model.semantic_model[0].datasets[0].fields![0] as any).ai_context;
    const result = validateAndFixModel(model);
    expect(result.fixedIssues.some(i => i.includes('ai_context'))).toBe(true);
    expect((model.semantic_model[0].datasets[0].fields![0] as any).ai_context).toBeDefined();
  });

  it('should auto-fix missing expression on fields', () => {
    const model = createValidModel();
    delete (model.semantic_model[0].datasets[0].fields![0] as any).expression;
    const result = validateAndFixModel(model);
    expect(result.fixedIssues.some(i => i.includes('expression'))).toBe(true);
    expect((model.semantic_model[0].datasets[0].fields![0] as any).expression).toBeDefined();
    expect((model.semantic_model[0].datasets[0].fields![0] as any).expression.dialects[0].expression).toBe('id');
  });

  it('should fail for relationship with mismatched column lengths', () => {
    const model = createValidModel();
    // @ts-expect-error - testing runtime behavior
    model.semantic_model[0].relationships = [{
      name: 'test_rel',
      from: 'orders',
      to: 'customers',
      from_columns: ['customer_id', 'extra_col'],
      to_columns: ['id'],
    }];
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues.some(i => i.includes('equal length'))).toBe(true);
  });

  it('should fail for relationship referencing non-existent dataset (SMQ.2)', () => {
    const model = createValidModel();
    // @ts-expect-error - testing runtime behavior
    model.semantic_model[0].relationships = [{
      name: 'test_rel',
      from: 'nonexistent',
      to: 'orders',
      from_columns: ['id'],
      to_columns: ['id'],
    }];
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues.some(i => i.includes('"from" references non-existent dataset "nonexistent"'))).toBe(true);
  });

  it('should fail for metric without expression', () => {
    const model = createValidModel();
    // @ts-expect-error - testing runtime behavior
    model.semantic_model[0].metrics = [{
      name: 'test_metric',
    }];
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(false);
    expect(result.fatalIssues.some(i => i.includes('expression'))).toBe(true);
  });

  it('should warn when field ai_context lacks data_type', () => {
    const model = createValidModel();
    // createValidField creates a field with ai_context: { synonyms: [...] } but no data_type
    const result = validateAndFixModel(model);
    expect(result.isValid).toBe(true); // It's just a warning, not fatal
    expect(result.warnings.some(w => w.includes('data_type'))).toBe(true);
  });

  it('should not warn when field ai_context has data_type', () => {
    const model = createValidModel();
    (model.semantic_model[0].datasets[0].fields![0].ai_context as any) = {
      synonyms: ['identifier'],
      data_type: 'integer',
      native_type: 'int4',
    };
    const result = validateAndFixModel(model);
    expect(result.warnings.some(w => w.includes('data_type'))).toBe(false);
  });
});

// Utility Function Tests
describe('extractJson', () => {
  it('should parse plain JSON', () => {
    const result = extractJson('{"key": "value"}');
    expect(result).toEqual({ key: 'value' });
  });

  it('should parse JSON wrapped in json markdown code block', () => {
    const result = extractJson('```json\n{"key": "value"}\n```');
    expect(result).toEqual({ key: 'value' });
  });

  it('should parse JSON with surrounding text', () => {
    const result = extractJson('Here is the JSON: {"key": "value"} and more text');
    expect(result).toEqual({ key: 'value' });
  });

  it('should return null for invalid JSON', () => {
    const result = extractJson('not json at all');
    expect(result).toBeNull();
  });
});

describe('extractTokenUsage', () => {
  it('should extract from usage_metadata', () => {
    const response = { usage_metadata: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } };
    expect(extractTokenUsage(response)).toEqual({ prompt: 100, completion: 50, total: 150 });
  });

  it('should extract from response_metadata.tokenUsage', () => {
    const response = { response_metadata: { tokenUsage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } } };
    expect(extractTokenUsage(response)).toEqual({ prompt: 100, completion: 50, total: 150 });
  });

  it('should return zeros for missing metadata', () => {
    expect(extractTokenUsage({})).toEqual({ prompt: 0, completion: 0, total: 0 });
  });

  it('should prefer usage_metadata over response_metadata', () => {
    const response = {
      usage_metadata: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
      response_metadata: { tokenUsage: { promptTokens: 200, completionTokens: 100, totalTokens: 300 } },
    };
    expect(extractTokenUsage(response)).toEqual({ prompt: 100, completion: 50, total: 150 });
  });
});

// Prompt Builder Tests
describe('buildGenerateRelationshipsPrompt', () => {
  const baseParams = {
    modelName: 'Test Model',
    databaseName: 'mydb',
    datasetSummaries: [
      { name: 'orders', source: 'mydb.public.orders', primaryKey: ['id'], columns: ['id', 'customer_id'] },
      { name: 'customers', source: 'mydb.public.customers', primaryKey: ['id'], columns: ['id', 'name'] },
    ],
    candidates: [] as any[],
  };

  it('should include model name and database name', () => {
    const prompt = buildGenerateRelationshipsPrompt(baseParams);
    expect(prompt).toContain('Test Model');
    expect(prompt).toContain('mydb');
  });

  it('should include dataset summaries', () => {
    const prompt = buildGenerateRelationshipsPrompt(baseParams);
    expect(prompt).toContain('orders');
    expect(prompt).toContain('customers');
    expect(prompt).toContain('customer_id');
  });

  it('should list candidates by id with their source (SMQ.7)', () => {
    const params = {
      ...baseParams,
      candidates: [{
        id: 'c1',
        from: 'orders',
        to: 'customers',
        candidate: {
          fromSchema: 'public',
          fromTable: 'orders',
          fromColumns: ['customer_id'],
          toSchema: 'public',
          toTable: 'customers',
          toColumns: ['id'],
          source: 'database_constraint' as const,
          confidence: 'high' as const,
          constraintName: 'fk_orders_customer',
        },
      }],
    };
    const prompt = buildGenerateRelationshipsPrompt(params);
    expect(prompt).toContain('c1: orders.customer_id → customers.id');
    expect(prompt).toContain('declared foreign key');
    expect(prompt).not.toContain('many_to_many');
  });

  it('should show no candidates message when none provided', () => {
    const prompt = buildGenerateRelationshipsPrompt(baseParams);
    expect(prompt).toContain('No candidates were found');
  });

  it('asks the model not to guess and to use exact names (SMQ.7)', () => {
    const prompt = buildGenerateRelationshipsPrompt(baseParams);
    expect(prompt).toContain('Do not guess');
    expect(prompt).toContain('exact dataset names and field names');
  });

  it('should include instructions when provided', () => {
    const params = {
      ...baseParams,
      instructions: 'E-commerce platform database',
    };
    const prompt = buildGenerateRelationshipsPrompt(params);
    expect(prompt).toContain('E-commerce platform database');
    expect(prompt).toContain('Business Context');
  });

  it('should request JSON output format', () => {
    const prompt = buildGenerateRelationshipsPrompt(baseParams);
    expect(prompt).toContain('valid JSON object');
    expect(prompt).toContain('"selected_candidate_ids"');
    expect(prompt).toContain('"proposed_relationships"');
    expect(prompt).toContain('"model_ai_context"');
  });

  it('asks for no metrics: propose_metrics owns them (SMQ.8)', () => {
    const prompt = buildGenerateRelationshipsPrompt(baseParams);
    expect(prompt).not.toContain('model_metrics');
    expect(prompt).toContain('Do not propose metrics');
  });

  it('should include OSI spec when osiSpecText is provided', () => {
    const params = {
      ...baseParams,
      osiSpecText: 'OSI Spec content here',
    };
    const prompt = buildGenerateRelationshipsPrompt(params);
    expect(prompt).toContain('OSI Specification Reference');
    expect(prompt).toContain('OSI Spec content here');
  });

  it('should not include OSI spec section when osiSpecText is not provided', () => {
    const prompt = buildGenerateRelationshipsPrompt(baseParams);
    expect(prompt).not.toContain('OSI Specification Reference');
  });
});

// Assemble Model Node Tests
describe('createAssembleModelNode', () => {
  let mockService: any;
  let mockEmit: any;

  beforeEach(() => {
    mockService = {
      updateRunProgress: jest.fn().mockResolvedValue(undefined),
    };
    mockEmit = jest.fn();
  });

  it('should assemble a valid OSI model from state', async () => {
    const node = createAssembleModelNode(mockService, 'run-1', mockEmit);

    const state = {
      connectionId: 'test-conn-id',
      userId: 'test-user-id',
      databaseName: 'mydb',
      selectedSchemas: ['public'],
      selectedTables: ['public.orders'],
      runId: 'run-1',
      modelName: 'My Model',
      instructions: null,
      datasets: [createValidDataset()],
      foreignKeys: [],
      tableMetrics: [[createValidMetric()]],
      failedTables: [],
      relationshipCandidates: [],
      failedTableDetails: [],
      tableProfiles: [],
      describeReport: null,
      proposedMetrics: [],
      metricsProposal: null,
      metricOutcomes: [],
      verifyFindings: [],
      verifyPasses: 0,
      repairAttempted: false,
      repairs: null,
      domainProposal: null,
      regeneration: null,
      regenerationGenerated: null,
      regenerationOwned: [],
      rejectedRelationshipCandidates: 0,
      junctionTables: [],
      relationshipProposals: [],
      relationshipOutcomes: [],
      relationshipDetail: null,
      validation: null,
      review: null,
      phases: [],
      relationships: [],
      modelMetrics: [],
      modelAiContext: { synonyms: ['test'], instructions: 'test model' },
      semanticModel: null,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      semanticModelId: null,
      specValidation: null,
      osiSpecText: '',
      error: null,
    };

    const result = await node(state);
    expect(result.semanticModel).toBeDefined();
    const model = result.semanticModel as any;
    expect(model.semantic_model).toBeDefined();
    expect(model.semantic_model[0].name).toBe('My Model');
    expect(model.semantic_model[0].datasets).toHaveLength(1);
    expect(model.semantic_model[0].datasets[0].name).toBe('orders');
  });

  it('should use default model name when not provided', async () => {
    const node = createAssembleModelNode(mockService, 'run-1', mockEmit);

    const state = {
      connectionId: 'test-conn-id',
      userId: 'test-user-id',
      databaseName: 'mydb',
      selectedSchemas: ['public'],
      selectedTables: ['public.orders'],
      runId: 'run-1',
      modelName: null,
      instructions: null,
      datasets: [createValidDataset()],
      foreignKeys: [],
      tableMetrics: [],
      failedTables: [],
      relationshipCandidates: [],
      failedTableDetails: [],
      tableProfiles: [],
      describeReport: null,
      proposedMetrics: [],
      metricsProposal: null,
      metricOutcomes: [],
      verifyFindings: [],
      verifyPasses: 0,
      repairAttempted: false,
      repairs: null,
      domainProposal: null,
      regeneration: null,
      regenerationGenerated: null,
      regenerationOwned: [],
      rejectedRelationshipCandidates: 0,
      junctionTables: [],
      relationshipProposals: [],
      relationshipOutcomes: [],
      relationshipDetail: null,
      validation: null,
      review: null,
      phases: [],
      relationships: [],
      modelMetrics: [],
      modelAiContext: { synonyms: [], instructions: '' },
      semanticModel: null,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      semanticModelId: null,
      specValidation: null,
      osiSpecText: '',
      error: null,
    };

    const result = await node(state);
    const model = result.semanticModel as any;
    expect(model.semantic_model[0].name).toBe('Model for mydb');
  });

  it('should flatten table metrics and model metrics', async () => {
    const node = createAssembleModelNode(mockService, 'run-1', mockEmit);

    const tableMetric1 = createValidMetric();
    const tableMetric2 = { ...createValidMetric(), name: 'table_metric_2' };
    const modelMetric = { ...createValidMetric(), name: 'model_metric' };

    const state = {
      connectionId: 'test-conn-id',
      userId: 'test-user-id',
      databaseName: 'mydb',
      selectedSchemas: ['public'],
      selectedTables: ['public.orders'],
      runId: 'run-1',
      modelName: 'My Model',
      instructions: null,
      datasets: [createValidDataset()],
      foreignKeys: [],
      tableMetrics: [[tableMetric1], [tableMetric2]],
      failedTables: [],
      relationshipCandidates: [],
      failedTableDetails: [],
      tableProfiles: [],
      describeReport: null,
      proposedMetrics: [],
      metricsProposal: null,
      metricOutcomes: [],
      verifyFindings: [],
      verifyPasses: 0,
      repairAttempted: false,
      repairs: null,
      domainProposal: null,
      regeneration: null,
      regenerationGenerated: null,
      regenerationOwned: [],
      rejectedRelationshipCandidates: 0,
      junctionTables: [],
      relationshipProposals: [],
      relationshipOutcomes: [],
      relationshipDetail: null,
      validation: null,
      review: null,
      phases: [],
      relationships: [],
      modelMetrics: [modelMetric],
      modelAiContext: { synonyms: [], instructions: '' },
      semanticModel: null,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      semanticModelId: null,
      specValidation: null,
      osiSpecText: '',
      error: null,
    };

    const result = await node(state);
    const model = result.semanticModel as any;
    expect(model.semantic_model[0].metrics).toHaveLength(3);
    expect(model.semantic_model[0].metrics.map((m: any) => m.name)).toEqual([
      'total_orders',
      'table_metric_2',
      'model_metric',
    ]);
  });

  it('should call updateRunProgress with correct parameters', async () => {
    const node = createAssembleModelNode(mockService, 'run-123', mockEmit);

    const state = {
      connectionId: 'test-conn-id',
      userId: 'test-user-id',
      databaseName: 'mydb',
      selectedSchemas: ['public'],
      selectedTables: ['public.orders', 'public.customers', 'public.products'],
      runId: 'run-123',
      modelName: 'My Model',
      instructions: null,
      datasets: [createValidDataset(), createValidDataset()],
      foreignKeys: [],
      tableMetrics: [],
      failedTables: ['public.failed_table'],
      relationshipCandidates: [],
      failedTableDetails: [],
      tableProfiles: [],
      describeReport: null,
      proposedMetrics: [],
      metricsProposal: null,
      metricOutcomes: [],
      verifyFindings: [],
      verifyPasses: 0,
      repairAttempted: false,
      repairs: null,
      domainProposal: null,
      regeneration: null,
      regenerationGenerated: null,
      regenerationOwned: [],
      rejectedRelationshipCandidates: 0,
      junctionTables: [],
      relationshipProposals: [],
      relationshipOutcomes: [],
      relationshipDetail: null,
      validation: null,
      review: null,
      phases: [],
      relationships: [],
      modelMetrics: [],
      modelAiContext: { synonyms: [], instructions: '' },
      semanticModel: null,
      tokensUsed: { prompt: 100, completion: 50, total: 150 },
      semanticModelId: null,
      specValidation: null,
      osiSpecText: '',
      error: null,
    };

    await node(state);

    expect(mockService.updateRunProgress).toHaveBeenCalledWith('run-123', {
      currentStep: 'assemble_model',
      currentStepLabel: 'Assembling Model',
      completedTables: 2,
      totalTables: 3,
      failedTables: ['public.failed_table'],
      percentComplete: 90,
      tokensUsed: { prompt: 100, completion: 50, total: 150 },
      steps: [],
    });
  });

  it('should handle updateRunProgress failure gracefully', async () => {
    mockService.updateRunProgress.mockRejectedValue(new Error('Update failed'));
    const node = createAssembleModelNode(mockService, 'run-1', mockEmit);

    const state = {
      connectionId: 'test-conn-id',
      userId: 'test-user-id',
      databaseName: 'mydb',
      selectedSchemas: ['public'],
      selectedTables: ['public.orders'],
      runId: 'run-1',
      modelName: 'My Model',
      instructions: null,
      datasets: [createValidDataset()],
      foreignKeys: [],
      tableMetrics: [],
      failedTables: [],
      relationshipCandidates: [],
      failedTableDetails: [],
      tableProfiles: [],
      describeReport: null,
      proposedMetrics: [],
      metricsProposal: null,
      metricOutcomes: [],
      verifyFindings: [],
      verifyPasses: 0,
      repairAttempted: false,
      repairs: null,
      domainProposal: null,
      regeneration: null,
      regenerationGenerated: null,
      regenerationOwned: [],
      rejectedRelationshipCandidates: 0,
      junctionTables: [],
      relationshipProposals: [],
      relationshipOutcomes: [],
      relationshipDetail: null,
      validation: null,
      review: null,
      phases: [],
      relationships: [],
      modelMetrics: [],
      modelAiContext: { synonyms: [], instructions: '' },
      semanticModel: null,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      semanticModelId: null,
      specValidation: null,
      osiSpecText: '',
      error: null,
    };

    // Should not throw
    await expect(node(state)).resolves.toBeDefined();
  });
});

// Parallel Discover and Generate Tests
