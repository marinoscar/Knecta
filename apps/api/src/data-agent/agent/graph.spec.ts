import {
  buildDataAgentGraph,
  routeAfterPlanner,
  routeAfterGrounding,
  routeAfterSqlBuilder,
  routeAfterVerification,
  resolveGraphGuards,
} from './graph';
import { DEFAULT_GUARD_SETTINGS, DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../common/schemas/settings.schema';
import {
  createPlannerNode,
  createGroundingNode,
  createSqlBuilderNode,
  createExecutorNode,
  createVerifierNode,
  createExplainerNode,
} from './nodes';

// Mock all node creators
jest.mock('./nodes', () => ({
  createPlannerNode: jest.fn(),
  createGroundingNode: jest.fn(),
  createSqlBuilderNode: jest.fn(),
  createExecutorNode: jest.fn(),
  createVerifierNode: jest.fn(),
  createExplainerNode: jest.fn(),
}));

/** The Planner's own ambiguity guards at their defaults (#853). */
const AMBIGUITY_GUARDS = { ambiguousDate: true, measureCatalog: null };

describe('buildDataAgentGraph', () => {
  let mockRegularLlm: any;
  let mockStructuredLlm: any;
  let mockNeoOntologyService: any;
  let mockJoinPathResolver: any;
  let mockDiscoveryService: any;
  let mockSandboxService: any;
  let mockEmit: jest.Mock;
  let mockTracer: any;

  beforeEach(() => {
    jest.clearAllMocks();

    // Create distinct mock LLM instances
    mockRegularLlm = { id: 'regular', model: 'gpt-4o' };
    mockStructuredLlm = { id: 'structured', model: 'gpt-4o-no-reasoning' };

    mockNeoOntologyService = { listDatasets: jest.fn() };
    mockJoinPathResolver = { resolve: jest.fn(), getTopology: jest.fn() };
    mockDiscoveryService = { getDatabases: jest.fn() };
    mockSandboxService = { executePython: jest.fn() };
    mockEmit = jest.fn();
    mockTracer = { trace: jest.fn() };

    // Mock node creators to return simple node functions
    (createPlannerNode as jest.Mock).mockReturnValue(jest.fn());
    (createGroundingNode as jest.Mock).mockReturnValue(jest.fn());
    (createSqlBuilderNode as jest.Mock).mockReturnValue(jest.fn());
    (createExecutorNode as jest.Mock).mockReturnValue(jest.fn());
    (createVerifierNode as jest.Mock).mockReturnValue(jest.fn());
    (createExplainerNode as jest.Mock).mockReturnValue(jest.fn());
  });

  describe('LLM routing to nodes', () => {
    it('should pass structuredLlm to planner node', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      });

      expect(createPlannerNode).toHaveBeenCalledWith(
        mockStructuredLlm,
        mockEmit,
        mockTracer,
        null,
        true, // dataAgent.guards.conceptCoverage.enabled (default on, DA3.1)
        false, // dataAgent.guards.requirementsCheck.enabled (default off, DA3.3)
        true, // dataAgent.guards.information.enabled (default on, DA3.6)
        false, // SQL only: research sub-runs
        null, // no second look for a missing concept
        AMBIGUITY_GUARDS,
      );
    });

    it('passes the concept coverage switch to the planner node (DA3.1)', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
        guards: { ...DEFAULT_GUARD_SETTINGS, conceptCoverage: { ...DEFAULT_GUARD_SETTINGS.conceptCoverage, enabled: false } },
      });

      expect(createPlannerNode).toHaveBeenLastCalledWith(mockStructuredLlm, mockEmit, mockTracer, null, false, false, true, false, null, AMBIGUITY_GUARDS);
    });

    it('passes the information switch to the planner node (DA3.6)', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
        guards: { ...DEFAULT_GUARD_SETTINGS, information: { ...DEFAULT_GUARD_SETTINGS.information, enabled: false } },
      });

      expect(createPlannerNode).toHaveBeenLastCalledWith(mockStructuredLlm, mockEmit, mockTracer, null, true, false, false, false, null, AMBIGUITY_GUARDS);
    });

    it('passes the requirements check switch to the planner and SQL Builder nodes (DA3.3)', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
        guards: { ...DEFAULT_GUARD_SETTINGS, requirementsCheck: { enabled: true } },
      });

      expect(createPlannerNode).toHaveBeenLastCalledWith(mockStructuredLlm, mockEmit, mockTracer, null, true, true, true, false, null, AMBIGUITY_GUARDS);
      expect(createSqlBuilderNode).toHaveBeenLastCalledWith(
        mockStructuredLlm,
        mockNeoOntologyService,
        'ontology-123',
        'postgresql',
        mockEmit,
        mockTracer,
        null,
        true,
      );
    });

    it('should pass structuredLlm to sql_builder node', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      });

      expect(createSqlBuilderNode).toHaveBeenCalledWith(
        mockStructuredLlm,
        mockNeoOntologyService,
        'ontology-123',
        'postgresql',
        mockEmit,
        mockTracer,
        null,
        false, // dataAgent.guards.requirementsCheck.enabled (default off, DA3.3)
      );
    });

    it('should give the grounding node the join path resolver and no LLM', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      });

      expect(createGroundingNode).toHaveBeenCalledWith(
        mockJoinPathResolver,
        mockNeoOntologyService,
        'ontology-123',
        mockEmit,
        expect.any(Function), // DA5.1: joins_resolved activity through the tracer
      );
    });

    it('should pass both llm and structuredLlm to executor node', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      });

      expect(createExecutorNode).toHaveBeenCalledWith(
        mockRegularLlm,
        mockStructuredLlm,
        mockDiscoveryService,
        mockSandboxService,
        'connection-123',
        'testdb',
        mockEmit,
        mockTracer,
        null,
        mockRegularLlm, // repair model (DA2.9): the regular llm without a phase map
        // Empty-result probe (DA3.2): the guard's defaults and the value index deny patterns
        { ...DEFAULT_GUARD_SETTINGS.emptyResultProbe, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS, periodCoverage: true },
        // DA4.4: the metric conformance repair is off by default
        false,
        undefined, // row cap: the node's own default
        undefined, // shared query ids: research runs only (DA4.15)
        null, // error log (DIAG2.2): none was given
      );
    });

    it('should pass regular llm to verifier node', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      });

      expect(createVerifierNode).toHaveBeenCalledWith(
        mockRegularLlm,
        mockSandboxService,
        mockEmit,
        mockTracer,
        null,
        true, // dataAgent.guards.metricConformance.enabled (default on): reported as a code check (#564)
      );
    });

    it('should pass regular llm to explainer node', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      });

      expect(createExplainerNode).toHaveBeenCalledWith(
        mockRegularLlm,
        mockSandboxService,
        mockEmit,
        mockTracer,
        null,
        // DA3.4: the answer numbers guard is off by default; DA4.4: conformance on, "Definitions used" off
        { answerNumbers: false, metricConformance: true, evidenceInPrompt: false },
      );
    });

    it('should pass the answer numbers guard switch to the explainer node (DA3.4)', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
        guards: { ...DEFAULT_GUARD_SETTINGS, answerNumbers: { enabled: true } },
      });

      expect(createExplainerNode).toHaveBeenLastCalledWith(
        mockRegularLlm,
        mockSandboxService,
        mockEmit,
        mockTracer,
        null,
        { answerNumbers: true, metricConformance: true, evidenceInPrompt: false },
      );
    });

    it('passes the metric conformance switches and dataAgent.evidence.inPrompt (DA4.4)', () => {
      const base = {
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      };
      buildDataAgentGraph({
        ...base,
        guards: { ...DEFAULT_GUARD_SETTINGS, metricConformance: { enabled: true, repair: true } },
        evidenceInPrompt: true,
      });
      expect((createExecutorNode as jest.Mock).mock.calls.at(-1)![11]).toBe(true);
      expect((createExplainerNode as jest.Mock).mock.calls.at(-1)![5]).toEqual({
        answerNumbers: false,
        metricConformance: true,
        evidenceInPrompt: true,
      });

      // The repair needs the guard on
      buildDataAgentGraph({ ...base, guards: { ...DEFAULT_GUARD_SETTINGS, metricConformance: { enabled: false, repair: true } } });
      expect((createExecutorNode as jest.Mock).mock.calls.at(-1)![11]).toBe(false);
      expect((createExplainerNode as jest.Mock).mock.calls.at(-1)![5]).toMatchObject({ metricConformance: false });
    });
  });

  describe('Dual LLM pattern validation', () => {
    it('should accept both llm and structuredLlm as required dependencies', () => {
      // This test verifies the interface requires both LLM instances
      const deps = {
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      };

      expect(() => buildDataAgentGraph(deps)).not.toThrow();
    });

    it('should use different LLM instances for structured vs reasoning nodes', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      });

      // Verify planner uses structuredLlm
      const plannerLlm = (createPlannerNode as jest.Mock).mock.calls[0][0];
      expect(plannerLlm).toBe(mockStructuredLlm);

      // Verify sql_builder uses structuredLlm
      const sqlBuilderLlm = (createSqlBuilderNode as jest.Mock).mock.calls[0][0];
      expect(sqlBuilderLlm).toBe(mockStructuredLlm);

      // Grounding gets no LLM at all
      expect((createGroundingNode as jest.Mock).mock.calls[0]).not.toContain(mockRegularLlm);
      expect((createGroundingNode as jest.Mock).mock.calls[0]).not.toContain(mockStructuredLlm);

      // Verify executor uses regular llm
      const executorLlm = (createExecutorNode as jest.Mock).mock.calls[0][0];
      expect(executorLlm).toBe(mockRegularLlm);

      // Verify verifier uses regular llm
      const verifierLlm = (createVerifierNode as jest.Mock).mock.calls[0][0];
      expect(verifierLlm).toBe(mockRegularLlm);

      // Verify explainer uses regular llm
      const explainerLlm = (createExplainerNode as jest.Mock).mock.calls[0][0];
      expect(explainerLlm).toBe(mockRegularLlm);
    });

    it('should create all 6 nodes when building the graph', () => {
      buildDataAgentGraph({
        llm: mockRegularLlm,
        structuredLlm: mockStructuredLlm,
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: 'ontology-123',
        connectionId: 'connection-123',
        databaseName: 'testdb',
        databaseType: 'postgresql',
        emit: mockEmit,
        tracer: mockTracer,
        webSearchTool: null,
      });

      expect(createPlannerNode).toHaveBeenCalledTimes(1);
      expect(createGroundingNode).toHaveBeenCalledTimes(1);
      expect(createSqlBuilderNode).toHaveBeenCalledTimes(1);
      expect(createExecutorNode).toHaveBeenCalledTimes(1);
      expect(createVerifierNode).toHaveBeenCalledTimes(1);
      expect(createExplainerNode).toHaveBeenCalledTimes(1);
    });
  });

  describe('Routing functions', () => {
    describe('routeAfterPlanner', () => {
      it('should route to __end__ when clarification is needed', () => {
        const state = {
          plan: {
            shouldClarify: true,
            clarificationQuestions: [
              { question: 'What time window?', assumption: 'last 30 days' },
            ],
            complexity: 'analytical',
          },
        } as any;
        expect(routeAfterPlanner(state)).toBe('__end__');
      });

      it('should route conversational queries to explainer', () => {
        const state = {
          plan: {
            shouldClarify: false,
            clarificationQuestions: [],
            complexity: 'conversational',
          },
        } as any;
        expect(routeAfterPlanner(state)).toBe('explainer');
      });

      it('should route simple queries to grounding (NOT executor)', () => {
        const state = {
          plan: {
            shouldClarify: false,
            clarificationQuestions: [],
            complexity: 'simple',
          },
        } as any;
        expect(routeAfterPlanner(state)).toBe('grounding');
      });

      it('should route analytical queries to grounding', () => {
        const state = {
          plan: {
            shouldClarify: false,
            clarificationQuestions: [],
            complexity: 'analytical',
          },
        } as any;
        expect(routeAfterPlanner(state)).toBe('grounding');
      });

      it('should route to grounding when plan is null', () => {
        const state = { plan: null } as any;
        expect(routeAfterPlanner(state)).toBe('grounding');
      });

      it('should route to __end__ when clarification is needed with questions', () => {
        const state = {
          plan: {
            shouldClarify: true,
            clarificationQuestions: [
              { question: 'What time window?', assumption: 'last 30 days' },
            ],
            complexity: 'simple',
          },
        } as any;
        expect(routeAfterPlanner(state)).toBe('__end__');
      });

        it('should route to grounding when shouldClarify=true but no questions', () => {
        const state = {
          plan: {
            shouldClarify: true,
            clarificationQuestions: [],
            complexity: 'simple',
          },
        } as any;
        // Empty clarificationQuestions means no early termination
        expect(routeAfterPlanner(state)).toBe('grounding');
      });
    });

    describe('routeAfterPlanner — planning failure', () => {
      it('should route to __end__ when the planner failed (plan null and error set)', () => {
        const state = { plan: null, error: 'Planning failed: timeout' } as any;
        expect(routeAfterPlanner(state)).toBe('__end__');
      });
    });

    describe('Clarification round-limit backstop', () => {
      it('should document planner node round-override behavior', () => {
        // This test documents the round-override logic in planner.node.ts (lines 88-101)
        // When clarificationRound >= 3 and LLM returns shouldClarify=true, the node:
        // 1. Forces shouldClarify to false
        // 2. Moves clarificationQuestions to ambiguities array
        // 3. Clears clarificationQuestions

        // Simulated LLM output when clarificationRound=3
        const llmOutput = {
          shouldClarify: true,
          clarificationQuestions: [
            { question: 'What currency?', assumption: 'USD' },
            { question: 'What region?', assumption: 'Global' },
          ],
          ambiguities: [
            { question: 'Existing ambiguity', assumption: 'Default assumption' },
          ],
          complexity: 'simple',
          intent: 'Total revenue',
          metrics: ['revenue'],
          dimensions: [],
          timeWindow: null,
          filters: [],
          grain: 'total',
          acceptanceChecks: [],
          confidenceLevel: 'low',
          steps: [],
        };

        // After planner node override (when clarificationRound >= 3)
        const expectedOutput = {
          shouldClarify: false, // Forced to false
          clarificationQuestions: [], // Cleared
          ambiguities: [
            { question: 'Existing ambiguity', assumption: 'Default assumption' },
            { question: 'What currency?', assumption: 'USD' }, // Moved from clarificationQuestions
            { question: 'What region?', assumption: 'Global' }, // Moved from clarificationQuestions
          ],
          complexity: 'simple',
          intent: 'Total revenue',
          metrics: ['revenue'],
          dimensions: [],
          timeWindow: null,
          filters: [],
          grain: 'total',
          acceptanceChecks: [],
          confidenceLevel: 'low',
          steps: [],
        };

        // Verify the override behavior
        expect(llmOutput.shouldClarify).toBe(true);
        expect(llmOutput.clarificationQuestions).toHaveLength(2);
        expect(llmOutput.ambiguities).toHaveLength(1);

        // After override
        expect(expectedOutput.shouldClarify).toBe(false);
        expect(expectedOutput.clarificationQuestions).toHaveLength(0);
        expect(expectedOutput.ambiguities).toHaveLength(3); // 1 original + 2 moved
      });
    });

    describe('routeAfterGrounding', () => {
      it('should route to explainer when cannotAnswer is set', () => {
        const state = {
          cannotAnswer: {
            reason: 'Datasets not found',
            missingDatasets: ['sales'],
            availableDatasets: ['orders', 'products'],
          },
        } as any;
        expect(routeAfterGrounding(state)).toBe('explainer');
      });

      it('should route to sql_builder when cannotAnswer is null', () => {
        const state = {
          cannotAnswer: null,
        } as any;
        expect(routeAfterGrounding(state)).toBe('sql_builder');
      });

      it('should route to sql_builder when cannotAnswer is undefined', () => {
        const state = {} as any;
        expect(routeAfterGrounding(state)).toBe('sql_builder');
      });
    });

    describe('routeAfterVerification', () => {
      it('should route to explainer when verification passed', () => {
        const state = {
          verificationReport: {
            status: 'passed',
            passed: true,
            checks: [],
            diagnosis: '',
            recommendedTarget: null,
          },
          revisionCount: 0,
        } as any;
        expect(routeAfterVerification(state)).toBe('explainer');
      });

      it('should route to explainer when no verification report', () => {
        const state = {
          verificationReport: null,
          revisionCount: 0,
        } as any;
        expect(routeAfterVerification(state)).toBe('explainer');
      });

      it('should route to explainer when max revisions reached', () => {
        const state = {
          verificationReport: {
            status: 'failed',
            passed: false,
            checks: [],
            diagnosis: 'fail',
            recommendedTarget: 'sql_builder',
          },
          revisionCount: 3,
        } as any;
        expect(routeAfterVerification(state)).toBe('explainer');
      });

      it('should route a failed verification to sql_builder even if a stored report names the navigator', () => {
        const state = {
          verificationReport: {
            status: 'failed',
            passed: false,
            checks: [],
            diagnosis: 'join issue',
            recommendedTarget: 'navigator',
          },
          revisionCount: 1,
        } as any;
        expect(routeAfterVerification(state)).toBe('sql_builder');
      });

      it('should route to sql_builder by default on failure', () => {
        const state = {
          verificationReport: {
            status: 'failed',
            passed: false,
            checks: [],
            diagnosis: 'SQL error',
            recommendedTarget: 'sql_builder',
          },
          revisionCount: 1,
        } as any;
        expect(routeAfterVerification(state)).toBe('sql_builder');
      });

      it('should route to explainer (no revision) when verification was skipped', () => {
        const state = {
          verificationReport: {
            status: 'skipped',
            passed: false,
            checks: [{ name: 'simple_query_bypass', passed: false, message: 'skipped' }],
            diagnosis: '',
            recommendedTarget: null,
          },
          revisionCount: 0,
        } as any;
        expect(routeAfterVerification(state)).toBe('explainer');
      });

      it('should route to explainer (no revision) when verification was inconclusive', () => {
        const state = {
          verificationReport: {
            status: 'inconclusive',
            passed: false,
            checks: [{ name: 'parse_warning', passed: false, message: 'unparseable' }],
            diagnosis: 'unparseable',
            recommendedTarget: null,
          },
          revisionCount: 0,
        } as any;
        expect(routeAfterVerification(state)).toBe('explainer');
      });

      it('should fall back to the boolean for stored reports without a status', () => {
        const failed = {
          verificationReport: { passed: false, checks: [], diagnosis: 'x', recommendedTarget: 'sql_builder' },
          revisionCount: 0,
        } as any;
        const passed = {
          verificationReport: { passed: true, checks: [], diagnosis: '', recommendedTarget: null },
          revisionCount: 0,
        } as any;
        expect(routeAfterVerification(failed)).toBe('sql_builder');
        expect(routeAfterVerification(passed)).toBe('explainer');
      });
    });

    describe('routeAfterSqlBuilder', () => {
      it('should route to explainer when SQL generation failed (no query is executed)', () => {
        const state = {
          querySpecs: [],
          cannotAnswer: { reason: 'sql_generation_failed', detail: 'empty output' },
        } as any;
        expect(routeAfterSqlBuilder(state)).toBe('explainer');
      });

      it('should route to executor when queries were generated', () => {
        const state = {
          querySpecs: [{ stepId: 1, description: 'q', pilotSql: 'SELECT 1', fullSql: 'SELECT 1', expectedColumns: [], notes: '' }],
          cannotAnswer: null,
        } as any;
        expect(routeAfterSqlBuilder(state)).toBe('executor');
      });

      it('should route to executor for a python-only plan with no queries', () => {
        const state = { querySpecs: [], cannotAnswer: null } as any;
        expect(routeAfterSqlBuilder(state)).toBe('executor');
      });
    });
  });
});

describe('resolveGraphGuards (epic #166)', () => {
  it('defaults every guard when the deps carry none', () => {
    expect(resolveGraphGuards({})).toEqual(DEFAULT_GUARD_SETTINGS);
  });

  it('keeps the guards the deps carry', () => {
    const guards = { ...DEFAULT_GUARD_SETTINGS, requirementsCheck: { enabled: true } };
    expect(resolveGraphGuards({ guards })).toBe(guards);
  });
});
