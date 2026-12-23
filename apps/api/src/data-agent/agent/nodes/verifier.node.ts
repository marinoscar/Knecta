import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import { DataAgentStateType } from '../state';
import { VerificationReport, VerificationCheck, StepResultData } from '../types';
import { CodeCheckResult, reconcileTotals, runCodeChecks } from '../verification/checks';
import { checkEmptyResultProbe } from '../verification/empty-result-check';
import { EmitFn } from '../graph';
import { buildVerifierPrompt } from '../prompts/verifier.prompt';
import { SandboxService } from '../../../sandbox/sandbox.service';
import { extractTokenUsage } from '../utils/token-tracker';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { extractTextContent } from '../utils/content-extractor';

/** A report for checks that could not be evaluated. It does not trigger a revision. */
function inconclusiveReport(checkName: string, message: string): VerificationReport {
  return {
    status: 'inconclusive',
    passed: false,
    checks: [{ name: checkName, passed: false, message }],
    diagnosis: message,
    recommendedTarget: null,
  };
}

/**
 * Acceptance checks the code checks already decide (row count, grain or
 * uniqueness, nulls in keys, double counting, truncation). Only the rest go to
 * the LLM-written Python.
 */
const COVERED_BY_CODE = [
  /\brow[\s_-]*count\b|\b(non[\s-]?empty|not empty|at least one row|returns? (any |some )?rows?|rows? > ?0|more than (zero|0) rows)\b/i,
  /\b(grain|unique|uniqueness|duplicates?|duplicated|one row per|distinct (combination|row))/i,
  /\bnull(s)?\b.*\b(key|group|dimension|id)s?\b|\b(key|group|dimension|id)s?\b.*\bnulls?\b/i,
  /\b(double[\s-]?count|fan[\s-]?out|join explosion|multipl(y|ied) rows|inflat)/i,
  /\b(truncat|row cap|row limit)/i,
];

export function uncoveredAcceptanceChecks(checks: string[]): string[] {
  return checks.filter((c) => !COVERED_BY_CODE.some((re) => re.test(c)));
}

/** JSON for the sandbox: bigint and dates become strings. */
function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Date ? v.toISOString() : v));
}

/**
 * Python that writes each step's full result to a file in the sandbox and
 * defines `RESULT_FILES` (step id → path) before the generated code runs.
 */
export function buildResultFilesPrelude(resultData: Record<number, StepResultData>): string {
  const entries = Object.entries(resultData).map(([id, d]) => {
    const b64 = Buffer.from(toJson({ columns: d.columns, rows: d.rows }), 'utf8').toString('base64');
    return `    ${Number(id)}: '${b64}',`;
  });
  return [
    'import base64 as _kb64, json, os as _kos, tempfile as _ktmp',
    "_KDIR = _kos.path.join(_ktmp.gettempdir(), 'knecta_results')",
    '_kos.makedirs(_KDIR, exist_ok=True)',
    'RESULT_FILES = {}',
    'for _sid, _data in {',
    ...entries,
    '}.items():',
    "    _p = _kos.path.join(_KDIR, 'step_%d.json' % _sid)",
    "    with open(_p, 'w') as _f:",
    "        _f.write(_kb64.b64decode(_data).decode('utf-8'))",
    '    RESULT_FILES[_sid] = _p',
    '',
    '',
  ].join('\n');
}

/** Code checks for every step with a structured result (DA2.8). Check messages start with the step. */
export function runStepCodeChecks(state: DataAgentStateType): CodeCheckResult[] {
  const resultData = state.resultData ?? {};
  const grounded = new Map((state.joinPlan?.steps ?? []).map((g) => [g.stepId, g]));
  const results: CodeCheckResult[] = [];
  for (const r of state.stepResults ?? []) {
    const data = resultData[r.stepId];
    if (!data) continue;
    const spec = state.querySpecs?.find((q) => q.stepId === r.stepId);
    const classification = grounded.get(r.stepId)?.fanOut?.classification ?? 'safe';
    const reconcile = r.reconcile?.row
      ? reconcileTotals(data.columns, data.rows, r.reconcile.columns, r.reconcile.row)
      : undefined;
    const checks = runCodeChecks({
      columns: data.columns,
      rows: data.rows,
      groupByColumns: spec?.groupByColumns ?? [],
      truncated: data.truncated,
      classification,
      reconcile,
      reconcileError: r.reconcile?.error,
    });
    // DA3.2: the empty-result probe's outcome, when the Executor probed the step's filters
    if (r.emptyResultProbe) checks.push(checkEmptyResultProbe(r.emptyResultProbe));
    for (const c of checks) {
      results.push({ ...c, stepId: r.stepId, source: 'code', message: `Step ${r.stepId}: ${c.message}` });
    }
  }
  return results;
}

export function createVerifierNode(
  llm: any,
  sandboxService: SandboxService,
  emit: EmitFn,
  tracer: DataAgentTracer,
  webSearchTool: Record<string, unknown> | null = null,
) {
  // Bind web search (server-side) once at node creation time.
  const invoker = webSearchTool ? llm.bindTools([webSearchTool]) : llm;

  /** The LLM-written Python check over the full results (written to files in the sandbox). */
  const runLlmVerification = async (
    state: DataAgentStateType,
    acceptanceChecks: string[],
    codeChecks: VerificationCheck[],
  ): Promise<{ report: VerificationReport; tokens: { prompt: number; completion: number; total: number } }> => {
    const plan = state.plan!;
    const stepResults = state.stepResults || [];
    const resultData = state.resultData ?? {};
    const resultFiles: Record<number, string> = {};
    for (const id of Object.keys(resultData)) resultFiles[Number(id)] = `step_${id}.json`;
    const prompt = buildVerifierPrompt(plan, stepResults, webSearchTool !== null, {
      acceptanceChecks,
      resultFiles,
      codeCheckSummary: codeChecks.filter((c) => c.outcome !== 'not_applicable').map((c) => c.message),
    });
    const messages = [
      new SystemMessage('You are a Python code generator. Output ONLY executable Python code. No markdown fences. The code must print a JSON object as its last output line.'),
      new HumanMessage(prompt),
    ];
    const { response: codeResponse } = await tracer.trace<any>(
      { phase: 'verifier', purpose: 'verification_code', structuredOutput: false },
      messages,
      () => invoker.invoke(messages),
    );
    const tokens = extractTokenUsage(codeResponse);

    let code = extractTextContent(codeResponse.content);
    code = code.replace(/^```(?:python)?\n?/m, '').replace(/\n?```\s*$/m, '').trim();
    if (!code) {
      return { report: inconclusiveReport('no_code', 'No verification code was generated; results were not verified'), tokens };
    }

    emit({ type: 'tool_start', phase: 'verifier', name: 'run_python', args: { code: code.substring(0, 200) + '...' } });
    const pyResult = await sandboxService.executeCode(buildResultFilesPrelude(resultData) + code, 30);
    emit({ type: 'tool_end', phase: 'verifier', name: 'run_python', result: (pyResult.stdout || '').substring(0, 500) });

    const lines = (pyResult.stdout || '').trim().split('\n');
    const lastLine = lines[lines.length - 1] || '';
    try {
      const parsed = JSON.parse(lastLine);
      if (!parsed || typeof parsed !== 'object' || !('passed' in parsed)) {
        throw new Error('Verification output has no "passed" field');
      }
      const checks: VerificationCheck[] = (parsed.checks || []).map((c: any) => ({
        name: c.name || 'unknown',
        passed: Boolean(c.passed),
        message: c.message || '',
      }));
      const passed = Boolean(parsed.passed);
      return {
        report: {
          status: passed ? 'passed' : 'failed',
          passed,
          checks,
          diagnosis: passed ? '' : checks.filter((c) => !c.passed).map((c) => c.message).join('; '),
          recommendedTarget: passed ? null : 'sql_builder',
        },
        tokens,
      };
    } catch {
      // JSON parse failed — the checks were not evaluated (no revision)
      return {
        report: inconclusiveReport('parse_warning', 'Verification output could not be parsed; results were not verified'),
        tokens,
      };
    }
  };

  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    emit({ type: 'phase_start', phase: 'verifier', description: 'Verifying results' });

    try {
      const plan = state.plan!;
      const stepResults = state.stepResults || [];

      // Check if all steps errored — nothing to verify
      const hasResults = stepResults.some((r) => r.sqlResult || r.pythonResult);
      if (!hasResults) {
        const noSpecs = !state.querySpecs || state.querySpecs.length === 0;
        const diagnosis = noSpecs
          ? 'SQL Builder failed to generate any queries. Retry with simpler SQL using only the listed joins.'
          : 'All execution steps failed to produce results. Check SQL syntax and table names.';
        // Grounding is deterministic: every revision regenerates the SQL
        const target = 'sql_builder' as const;
        const failReport: VerificationReport = {
          status: 'failed',
          passed: false,
          checks: [{ name: 'no_results', passed: false, message: 'No execution results to verify' }],
          diagnosis,
          recommendedTarget: target,
        };
        emit({ type: 'phase_artifact', phase: 'verifier', artifact: failReport });
        emit({ type: 'phase_complete', phase: 'verifier' });
        return {
          verificationReport: failReport,
          currentPhase: 'verifier',
          revisionCount: state.revisionCount + 1,
          revisionDiagnosis: failReport.diagnosis,
          revisionTarget: target,
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        };
      }

      // ── Code checks (DA2.8): every tier, full result, no LLM call ──
      const codeChecks = runStepCodeChecks(state);
      const codeFailures = codeChecks.filter((c) => c.outcome === 'failed');
      let nodeTokens = { prompt: 0, completion: 0, total: 0 };
      let report: VerificationReport;

      if (codeFailures.length > 0) {
        report = {
          status: 'failed',
          passed: false,
          checks: codeChecks,
          diagnosis: codeFailures.map((c) => c.message).join('\n'),
          recommendedTarget: 'sql_builder',
        };
      } else {
        // ── LLM-written Python: analytical tier only, for acceptance checks code does not cover ──
        const remaining = plan.complexity === 'analytical' ? uncoveredAcceptanceChecks(plan.acceptanceChecks ?? []) : [];
        if (remaining.length === 0) {
          report = codeChecks.length > 0
            ? { status: 'passed', passed: true, checks: codeChecks, diagnosis: '', recommendedTarget: null }
            : inconclusiveReport('no_query_result', 'No query result to check; results were not verified');
        } else {
          let llm: VerificationReport;
          try {
            const llmOutcome = await runLlmVerification(state, remaining, codeChecks);
            nodeTokens = llmOutcome.tokens;
            llm = llmOutcome.report;
          } catch (llmError) {
            // The code checks stand; the acceptance checks were not evaluated (no revision)
            const msg = llmError instanceof Error ? llmError.message : String(llmError);
            llm = inconclusiveReport('error_bypass', `Verification error; acceptance checks were not verified: ${msg}`);
          }
          report = {
            ...llm,
            checks: [...codeChecks, ...llm.checks.map((c) => ({ ...c, source: 'llm' as const }))],
          };
        }
      }

      emit({ type: 'phase_artifact', phase: 'verifier', artifact: report });
      emit({ type: 'token_update', phase: 'verifier', tokensUsed: nodeTokens });
      emit({ type: 'phase_complete', phase: 'verifier' });

      const stateUpdate: Partial<DataAgentStateType> = {
        verificationReport: report,
        currentPhase: 'verifier',
        tokensUsed: nodeTokens,
      };

      if (report.status === 'failed') {
        stateUpdate.revisionCount = state.revisionCount + 1;
        stateUpdate.revisionDiagnosis = report.diagnosis;
        stateUpdate.revisionTarget = report.recommendedTarget;
      }

      return stateUpdate;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      // On error the answer is not blocked, but it is not reported as verified either
      const errorReport = inconclusiveReport('error_bypass', `Verification error; results were not verified: ${msg}`);
      emit({ type: 'phase_artifact', phase: 'verifier', artifact: errorReport });
      emit({ type: 'phase_complete', phase: 'verifier' });
      return {
        verificationReport: errorReport,
        currentPhase: 'verifier',
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      };
    }
  };
}
