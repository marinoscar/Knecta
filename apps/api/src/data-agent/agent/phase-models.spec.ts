jest.mock('./nodes', () => ({
  createPlannerNode: jest.fn(() => jest.fn()),
  createGroundingNode: jest.fn(() => jest.fn()),
  createSqlBuilderNode: jest.fn(() => jest.fn()),
  createExecutorNode: jest.fn(() => jest.fn()),
  createVerifierNode: jest.fn(() => jest.fn()),
  createExplainerNode: jest.fn(() => jest.fn()),
}));

import {
  createPlannerNode,
  createGroundingNode,
  createSqlBuilderNode,
  createExecutorNode,
  createVerifierNode,
  createExplainerNode,
} from './nodes';
import { buildDataAgentGraph, DataAgentGraphDeps } from './graph';
import { phaseForTrace, resolveGraphModels } from './phase-models';
import { DataAgentTracer } from './utils/data-agent-tracer';

const models = {
  default: { name: 'default-model' },
  router: { name: 'router-model' },
  planner: { name: 'planner-model' },
  sql: { name: 'sql-model' },
  repair: { name: 'repair-model' },
  verifier: { name: 'verifier-model' },
  explainer: { name: 'explainer-model' },
  chart: { name: 'chart-model' },
};

function deps(overrides: Partial<DataAgentGraphDeps> = {}): DataAgentGraphDeps {
  return {
    llm: { name: 'legacy-llm' },
    structuredLlm: { name: 'legacy-structured' },
    neoOntologyService: {},
    joinPathResolver: {},
    discoveryService: {},
    sandboxService: {},
    ontologyId: 'o',
    connectionId: 'c',
    databaseName: 'db',
    databaseType: 'postgresql',
    emit: jest.fn(),
    tracer: {} as DataAgentTracer,
    webSearchTool: null,
    ...overrides,
  };
}

describe('graph phase models (DA2.9)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('gives each node its phase model', () => {
    buildDataAgentGraph(deps({ llm: models.default, structuredLlm: models.default, phaseModels: models }));

    expect((createPlannerNode as jest.Mock).mock.calls[0][0]).toBe(models.planner);
    expect((createGroundingNode as jest.Mock).mock.calls[0]).not.toContain(models.default); // no LLM
    expect((createSqlBuilderNode as jest.Mock).mock.calls[0][0]).toBe(models.sql);
    const exec = (createExecutorNode as jest.Mock).mock.calls[0];
    expect(exec[0]).toBe(models.sql); // analysis Python
    expect(exec[1]).toBe(models.chart); // chart spec
    expect(exec[9]).toBe(models.repair); // SQL repair
    expect((createVerifierNode as jest.Mock).mock.calls[0][0]).toBe(models.verifier);
    expect((createExplainerNode as jest.Mock).mock.calls[0][0]).toBe(models.explainer);
  });

  it('keeps the llm / structuredLlm wiring when no phase map is given', () => {
    const d = deps();
    buildDataAgentGraph(d);

    expect((createPlannerNode as jest.Mock).mock.calls[0][0]).toBe(d.structuredLlm);
    expect((createGroundingNode as jest.Mock).mock.calls[0]).not.toContain(d.llm); // no LLM
    expect((createSqlBuilderNode as jest.Mock).mock.calls[0][0]).toBe(d.structuredLlm);
    const exec = (createExecutorNode as jest.Mock).mock.calls[0];
    expect(exec[0]).toBe(d.llm);
    expect(exec[1]).toBe(d.structuredLlm);
    expect(exec[9]).toBe(d.llm);
    expect((createVerifierNode as jest.Mock).mock.calls[0][0]).toBe(d.llm);
    expect((createExplainerNode as jest.Mock).mock.calls[0][0]).toBe(d.llm);
  });
});

describe('phaseForTrace', () => {
  it.each([
    ['planner', 'plan_generation', 'planner'],
    ['navigator', 'tool_exploration_1', 'default'],
    ['sql_builder', 'query_generation', 'sql'],
    ['executor', 'sql_repair_step_1', 'repair'],
    ['executor', 'chart_gen_step_2', 'chart'],
    ['executor', 'python_gen_step_3', 'sql'],
    ['verifier', 'verification_code', 'verifier'],
    ['explainer', 'narrative', 'explainer'],
    ['research_scope', 'research_scope', 'research_scope'],
    ['research_scope', 'research_brief', 'research_scope'],
    ['research_reflect', 'research_reflect', 'research_reflect'],
    ['research_investigate', 'research_investigate', 'research_investigate'],
    ['research_reflect', 'research_reflect_retry', 'research_reflect'],
  ])('%s / %s -> %s', (phase, purpose, expected) => {
    expect(phaseForTrace({ phase: phase as any, purpose })).toBe(expected);
  });
});

describe('resolveGraphModels: research scope (DA4.9)', () => {
  it('uses the research_scope phase model, else the structured model', () => {
    const scope = { name: 'scope-model' };
    expect(resolveGraphModels({ llm: { name: 'llm' }, phaseModels: { research_scope: scope } as any }).researchScope).toBe(scope);
    const structured = { name: 'structured' };
    expect(resolveGraphModels({ llm: { name: 'llm' }, structuredLlm: structured }).researchScope).toBe(structured);
  });
});

describe('resolveGraphModels: research scope tools (#848)', () => {
  it('uses the tool-calling model, else the research_scope model with no fallback', () => {
    const scope = { name: 'scope-model' };
    const tools = { model: { name: 'tools' }, withoutReasoning: { name: 'no-reasoning' } };
    const phaseModels = { research_scope: scope } as any;
    expect(resolveGraphModels({ phaseModels, toolModels: { research_scope: tools as any } })).toMatchObject({ researchScope: scope, researchScopeTools: tools });
    expect(resolveGraphModels({ phaseModels }).researchScopeTools).toEqual({ model: scope, withoutReasoning: null });
  });
});

describe('resolveGraphModels: research investigation (#859)', () => {
  it('uses the tool-calling model, else the phase model, else the structured model, with no fallback', () => {
    const tools = { model: { name: 'tools' }, withoutReasoning: null };
    const phase = { name: 'investigate-model' };
    const structured = { name: 'structured' };
    expect(resolveGraphModels({ toolModels: { research_investigate: tools as any } }).researchInvestigateTools).toBe(tools);
    expect(resolveGraphModels({ phaseModels: { research_investigate: phase } as any }).researchInvestigateTools).toEqual({ model: phase, withoutReasoning: null });
    expect(resolveGraphModels({ structuredLlm: structured }).researchInvestigateTools).toEqual({ model: structured, withoutReasoning: null });
  });
});

describe('resolveGraphModels: research reflection (DA4.11)', () => {
  it('uses the research_reflect phase model, else the structured model', () => {
    const reflect = { name: 'reflect-model' };
    expect(resolveGraphModels({ llm: { name: 'llm' }, phaseModels: { research_reflect: reflect } as any }).researchReflect).toBe(reflect);
    const structured = { name: 'structured' };
    expect(resolveGraphModels({ llm: { name: 'llm' }, structuredLlm: structured }).researchReflect).toBe(structured);
  });
});
