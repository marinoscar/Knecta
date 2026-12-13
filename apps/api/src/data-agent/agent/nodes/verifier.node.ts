import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import { DataAgentStateType } from '../state';
import { VerificationReport, VerificationCheck } from '../types';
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

export function createVerifierNode(
  llm: any,
  sandboxService: SandboxService,
  emit: EmitFn,
  tracer: DataAgentTracer,
  webSearchTool: Record<string, unknown> | null = null,
) {
  // Bind web search (server-side) once at node creation time.
  const invoker = webSearchTool ? llm.bindTools([webSearchTool]) : llm;

  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    emit({ type: 'phase_start', phase: 'verifier', description: 'Verifying results' });

    try {
      const plan = state.plan!;
      const stepResults = state.stepResults || [];

      // Skip verification for simple queries with low risk of grain explosion:
      // 1. No join paths at all, OR
      // 2. Single-step query touching 1-2 datasets (Navigator may return extra join paths)
      const hasJoins = state.joinPlan && state.joinPlan.joinPaths.length > 0;
      const isSingleStepSimple = plan.complexity === 'simple'
        && plan.steps.length === 1
        && plan.steps[0].datasets.length <= 2;
      if ((plan.complexity === 'simple' && !hasJoins) || isSingleStepSimple) {
        const skippedReport: VerificationReport = {
          status: 'skipped',
          passed: false,
          checks: [{ name: 'simple_query_bypass', passed: false, message: 'Simple query — verification skipped' }],
          diagnosis: '',
          recommendedTarget: null,
        };
        emit({ type: 'phase_artifact', phase: 'verifier', artifact: skippedReport });
        emit({ type: 'phase_complete', phase: 'verifier' });
        return {
          verificationReport: skippedReport,
          currentPhase: 'verifier',
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        };
      }

      // Check if all steps errored — nothing to verify
      const hasResults = stepResults.some((r) => r.sqlResult || r.pythonResult);
      if (!hasResults) {
        const noSpecs = !state.querySpecs || state.querySpecs.length === 0;
        const diagnosis = noSpecs
          ? 'SQL Builder failed to generate any queries. Retry with simpler SQL or re-explore datasets.'
          : 'All execution steps failed to produce results. Check SQL syntax and table names.';
        const target: 'navigator' | 'sql_builder' = noSpecs ? 'navigator' : 'sql_builder';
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

      // Generate verification Python code
      const prompt = buildVerifierPrompt(plan, stepResults, webSearchTool !== null);
      const messages = [
        new SystemMessage('You are a Python code generator. Output ONLY executable Python code. No markdown fences. The code must print a JSON object as its last output line.'),
        new HumanMessage(prompt),
      ];
      const { response: codeResponse } = await tracer.trace<any>(
        { phase: 'verifier', purpose: 'verification_code', structuredOutput: false },
        messages,
        () => invoker.invoke(messages),
      );
      const nodeTokens = extractTokenUsage(codeResponse);

      let code = extractTextContent(codeResponse.content);
      code = code.replace(/^```(?:python)?\n?/m, '').replace(/\n?```\s*$/m, '').trim();

      let report: VerificationReport;

      if (code) {
        emit({ type: 'tool_start', phase: 'verifier', name: 'run_python', args: { code: code.substring(0, 200) + '...' } });
        const pyResult = await sandboxService.executeCode(code, 30);
        emit({ type: 'tool_end', phase: 'verifier', name: 'run_python', result: (pyResult.stdout || '').substring(0, 500) });

        // Parse the JSON output from the last line of stdout
        const stdout = pyResult.stdout || '';
        const lines = stdout.trim().split('\n');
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
          report = {
            status: passed ? 'passed' : 'failed',
            passed,
            checks,
            diagnosis: passed ? '' : checks.filter((c) => !c.passed).map((c) => c.message).join('; '),
            recommendedTarget: passed ? null : 'sql_builder',
          };
        } catch {
          // JSON parse failed — the checks were not evaluated (no revision)
          report = inconclusiveReport('parse_warning', 'Verification output could not be parsed; results were not verified');
        }
      } else {
        // No code generated — nothing was checked (no revision)
        report = inconclusiveReport('no_code', 'No verification code was generated; results were not verified');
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
