/**
 * `repair_model` (SMQ.9, #317): at most one pass, after the first
 * `verify_model` raised open findings with a suggested fix. One structured
 * call (phase `repair`) proposes edits; code applies them (`applyRepairEdits`):
 * only description, label, synonyms, instructions and `is_time` (only when it
 * agrees with the column's data type or detected date format, #511), each edit
 * checked against the structural validator and the Ossie schema, keys,
 * relationships and metric expressions never changed. An edit that is not
 * applied leaves its finding open. Every outcome is recorded (`repairs` on the
 * run report, evidence on the element). Logs hold keys, counts and reason
 * codes only.
 */
import { Logger } from '@nestjs/common';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { fallbackModelName } from '../../sources/run-sources';
import { AgentStateType } from '../state';
import { extractTokenUsage } from '../utils';
import { PhaseWindow, endsAllCalls } from '../../context/context-window';
import { promptOfCall } from '../../context/run-call-context';
import { tablesOfDatasets } from '../../context/sections/section-vocabulary';
import { invokeStructured } from './verify-model';
import { buildRepairPrompt, RepairPromptElement } from '../prompts/verify-prompt';
import { RepairOutputSchema, RepairRecord, applyRepairEdits, markRepaired } from '../verify/repair-edits';
import { VerifyFinding, buildElementIndex, isRepairable } from '../verify/verify-findings';
import { datasetsOfElements } from '../../elements/element-datasets';
import type { RunRepairsReport } from '../report/run-report';
import { datasetLabel } from '../osi/knecta-extensions';

const logger = new Logger('RepairModel');

/** Most elements one repair call is asked about; the rest stay open (`repair_limit`). */
export const MAX_REPAIR_ELEMENTS = 40;

type Obj = Record<string, any>;

/** What the repair call sees of an element: only the properties it may change. */
function currentValues(fragment: Obj, kind: string): Record<string, unknown> {
  const ctx = fragment.ai_context;
  const out: Record<string, unknown> = { description: fragment.description ?? null };
  if (kind === 'dataset') out.label = datasetLabel(fragment) ?? null;
  if (kind === 'field') out.label = fragment.label ?? null;
  out.synonyms = ctx && typeof ctx === 'object' && Array.isArray(ctx.synonyms) ? ctx.synonyms : [];
  out.instructions = typeof ctx === 'string' ? ctx : ctx?.instructions ?? null;
  if (kind === 'field') out.is_time = fragment.dimension?.is_time ?? null;
  return out;
}

/** Route after a repair: verify again only when an edit was applied. */
export function routeAfterRepair(state: AgentStateType): 'verify_model' | 'persist_model' {
  return (state.repairs?.applied ?? 0) > 0 ? 'verify_model' : 'persist_model';
}

export function createRepairModelNode(
  llm: BaseChatModel,
  runId: string,
  emitProgress: (event: object) => void,
  /** The model of the `repair` phase and its context window. */
  window?: PhaseWindow,
) {
  return async (state: AgentStateType) => {
    const findings = state.verifyFindings ?? [];
    const doc = state.semanticModel as Obj;
    const index = buildElementIndex(doc);

    // One entry per element: its open findings with a suggested fix
    const byElement = new Map<string, VerifyFinding[]>();
    for (const f of findings.filter(isRepairable)) {
      const id = `${f.elementKind}:${f.elementKey}`;
      byElement.set(id, [...(byElement.get(id) ?? []), f]);
    }
    const ids = [...byElement.keys()];
    const asked = ids.slice(0, MAX_REPAIR_ELEMENTS);
    const overLimit: RepairRecord[] = ids.slice(MAX_REPAIR_ELEMENTS).map((id) => {
      const f = byElement.get(id)![0];
      return { elementKey: f.elementKey, elementKind: f.elementKind, status: 'not_applied', fields: [], reason: 'repair_limit' };
    });
    const targets = asked.flatMap((id) => byElement.get(id)!);

    const elements: RepairPromptElement[] = asked.map((id) => {
      const first = byElement.get(id)![0];
      const element = index.resolve(first.elementKey);
      return {
        elementKey: first.elementKey,
        kind: first.elementKind,
        current: element ? currentValues(element.fragment as Obj, first.elementKind) : {},
        findings: byElement.get(id)!.map((f) => ({ elementKey: f.elementKey, kind: f.kind, message: f.message, suggestedFix: f.suggestedFix })),
      };
    });

    let tokensUsed = state.tokensUsed;
    let report: RunRepairsReport;
    let semanticModel = state.semanticModel;
    let updated = findings;
    const tables = tablesOfDatasets(datasetsOfElements(doc, elements.map(({ kind, elementKey }) => ({ kind, key: elementKey }))), state.sources ?? []);
    try {
      const { prompt, context } = promptOfCall(state, { step: 'verify_and_save', phase: 'repair', tables }, (instructions) =>
        buildRepairPrompt({ modelName: state.modelName || fallbackModelName(state.sources), elements, instructions }),
      );
      const { candidate, raw } = await invokeStructured(llm, RepairOutputSchema, 'repair_model', prompt, {
        phase: 'repair',
        ...window,
        context,
      });
      const usage = extractTokenUsage(raw ?? {});
      tokensUsed = {
        prompt: tokensUsed.prompt + usage.prompt,
        completion: tokensUsed.completion + usage.completion,
        total: tokensUsed.total + usage.total,
      };
      if (candidate == null) throw Object.assign(new Error('invalid repair answer'), { name: 'InvalidResponse' });
      const result = applyRepairEdits(doc, candidate, index, targets, state.tableProfiles ?? []);
      const records = [...result.records, ...overLimit];
      semanticModel = result.document;
      updated = markRepaired(findings, records);
      report = {
        attempted: true,
        ran: true,
        applied: records.filter((r) => r.status === 'applied').length,
        notApplied: records.filter((r) => r.status === 'not_applied').length,
        dropped: result.dropped,
        items: records,
      };
    } catch (err: any) {
      if (endsAllCalls(err)) throw err;
      const reason = err?.name === 'InvalidResponse' ? 'invalid_response' : 'repair_error';
      logger.warn(`Repair call of run ${runId} failed (${err?.name ?? 'Error'}); findings stay open`);
      const records: RepairRecord[] = [
        ...asked.map((id) => {
          const f = byElement.get(id)![0];
          return { elementKey: f.elementKey, elementKind: f.elementKind, status: 'not_applied' as const, fields: [], reason: 'repair_error' as const };
        }),
        ...overLimit,
      ];
      report = { attempted: true, ran: false, skippedReason: reason, applied: 0, notApplied: records.length, dropped: 0, items: records };
    }
    emitProgress({ type: 'token_update', tokensUsed });

    const reasons: Record<string, number> = {};
    for (const r of report.items) if (r.reason) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
    logger.log(
      `Repair of run ${runId}: ${report.applied} applied, ${report.notApplied} not applied ${JSON.stringify(reasons)}, ${report.dropped} dropped`,
    );

    return {
      semanticModel,
      verifyFindings: updated,
      repairs: report,
      repairAttempted: true,
      tokensUsed,
    };
  };
}
