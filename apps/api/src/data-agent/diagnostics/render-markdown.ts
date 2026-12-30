import {
  isRedacted,
  type BundleText,
  type DiagnosticBundle,
  type DiagnosticCallStructure,
  type DiagnosticDecisions,
  type DiagnosticErrorInfo,
  type DiagnosticLlmCall,
} from './bundle.types';

/**
 * Markdown rendering of a diagnostic bundle (DIAG.2, #516). Pure, and
 * rendered from the bundle object only: whatever a level removed from the
 * bundle is absent here too. A redacted text renders as `_[redacted: reason]_`.
 *
 * Order: title and summary, question, signals, timeline, grounding, plan,
 * steps (SQL), executed queries, SQL errors, checks and caveats, research, feedback,
 * review (when there is one), tool calls, model calls (prompts and responses collapsed), answer,
 * redaction notes.
 */

const dash = '—';

function t(value: BundleText | null | undefined): string {
  if (value === null || value === undefined || value === '') return dash;
  return isRedacted(value) ? `_[redacted: ${value.reason}]_` : value;
}

/** A value inside a table cell: one line, pipes escaped. */
function cell(value: BundleText | number | boolean | null | undefined): string {
  if (value === null || value === undefined || value === '') return dash;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return t(value).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function table(headers: string[], rows: Array<Array<BundleText | number | boolean | null | undefined>>): string[] {
  if (rows.length === 0) return [];
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
    '',
  ];
}

/** A fence longer than any backtick run inside the text, so the text cannot close it. */
function fence(text: string, language = ''): string[] {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const marks = '`'.repeat(longest + 1);
  return [`${marks}${language}`, text, marks, ''];
}

function sqlBlock(label: string, sql: BundleText | null): string[] {
  if (sql === null) return [];
  if (isRedacted(sql)) return [`**${label}:** ${t(sql)}`, ''];
  return [`**${label}:**`, '', ...fence(sql, 'sql')];
}

function bullets(label: string, items: BundleText[]): string[] {
  if (items.length === 0) return [];
  return [`**${label}:**`, '', ...items.map((i) => `- ${t(i)}`), ''];
}

/** `unknown_column, code 42703, names orders.amount` (DIAG2.2); empty without an error. */
function errorInfoText(info: DiagnosticErrorInfo | null): string {
  if (!info) return '';
  return `${info.category}${info.engineCode ? `, code ${info.engineCode}` : ''}${info.identifiers.length ? `, names ${info.identifiers.join(', ')}` : ''}`;
}

/** The error text with its description. */
function errorText(error: BundleText, info: DiagnosticErrorInfo | null): string {
  return `${t(error)}${info ? ` (${errorInfoText(info)})` : ''}`;
}

function duration(ms: number | null): string {
  if (ms === null) return dash;
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

function details(summary: string, text: BundleText): string[] {
  if (isRedacted(text)) return [`- ${summary}: ${t(text)}`, ''];
  return ['<details>', `<summary>${summary} (${text.length} characters)</summary>`, '', ...fence(text), '</details>', ''];
}

function costText(cost: DiagnosticBundle['outcome']['cost']): string {
  if (cost.usd === null) return 'not known';
  return `$${cost.usd.toFixed(4)}${cost.known ? '' : ' (lower bound: a model has no price)'}`;
}

/** `metadata.diagnostics.context.versions` (DIAG2.1): what the answer was grounded on. */
function versionRows(value: unknown): Array<[string, string]> {
  if (!value || typeof value !== 'object') return [];
  const v = value as Record<string, unknown>;
  const show = (x: unknown) => (typeof x === 'string' || typeof x === 'number' ? String(x) : 'not known');
  return [
    ['Semantic model', `${show(v.semanticModelId)} (version ${show(v.semanticModelVersion)})`],
    ['Ontology built from', show(v.ontologySourceModelHash)],
    ['Ontology out of date', typeof v.ontologyOutOfDate === 'boolean' ? (v.ontologyOutOfDate ? 'yes' : 'no') : 'not known'],
    ['Business layer version', show(v.businessLayerVersion)],
    ['Graph version', show(v.graphVersion)],
  ];
}

/** Why the pack holds what it holds and what it left out (DIAG2.1). */
function decisionsSection(title: string, d: DiagnosticDecisions): string[] {
  const out = [title, ''];
  out.push(
    `Limits: datasets ${d.caps.maxDatasets ?? dash}, concepts ${d.caps.maxConcepts ?? dash}, ` +
      `datasets added by concepts ${d.caps.maxConceptDatasets ?? dash}`,
    '',
  );
  out.push(
    ...table(
      ['Chosen dataset', 'Role', 'Score', 'Reasons', 'Matched fields'],
      d.datasets.map((x) => [x.name, x.role, x.score, x.reasons.join(', '), x.matchedFields.join(', ')]),
    ),
  );
  out.push(
    ...table(['Left out dataset', 'Rank', 'Score', 'Reason'], d.omittedDatasets.map((x) => [x.name, x.rank, x.score, x.reason])),
  );
  out.push(
    ...table(
      ['Matched concept', 'Score', 'Matched by', 'Status', 'Maps to', 'In pack'],
      d.concepts.map((x) => [x.name, x.score, x.source, x.status, x.mapsTo.join(', '), x.inPack]),
    ),
  );
  if ((d.matchedConceptCount ?? 0) > d.concepts.length) {
    out.push(`Concepts matched: ${d.matchedConceptCount}, the best ${d.concepts.length} shown`, '');
  }
  if (typeof d.timeRangeCount === 'number') out.push(`Time fields with a known date range: ${d.timeRangeCount}`, '');
  out.push(...table(['Matched metric', 'Score', 'Matched by'], d.metrics.map((x) => [x.name, x.score, x.source])));
  if (d.trimming) {
    out.push(
      `Schema tokens: ${d.trimming.estimatedTokensBefore ?? dash} before trimming, ${d.trimming.estimatedTokensAfter ?? dash} after, ` +
        `budget ${d.trimming.budgetTokens ?? dash}; trimmed: ${d.trimming.trimmedDatasets.join(', ') || 'none'}`,
      '',
    );
  }
  return out;
}

export function renderBundleMarkdown(bundle: DiagnosticBundle): string {
  const out: string[] = [];
  const h = bundle.header;
  const o = bundle.outcome;
  const context = h.context ?? {};

  out.push(`# Data Agent diagnostics: message ${h.ids.messageId}`, '');
  out.push(
    ...table(
      ['Field', 'Value'],
      [
        ['Outcome', `${o.outcome} (status ${o.status})`],
        ['Mode', o.mode],
        ['Tier', o.tier === null ? null : `${o.tier}${o.escalated ? ' (escalated)' : ''}`],
        ['Duration', duration(o.durationMs)],
        ['LLM calls', o.llmCalls],
        ['Tokens', `${o.tokens.total} (prompt ${o.tokens.prompt}, completion ${o.tokens.completion})`],
        ['Cost', costText(o.cost)],
        ['Commit', typeof context.commit === 'string' ? context.commit : 'not recorded'],
        ['Model', h.answerModel?.name ?? null],
        ['Provider', typeof context.provider === 'string' ? context.provider : null],
        ['Level', h.level],
        ['Bundle schema', h.schemaVersion],
        ['Chat', h.ids.chatId],
        ['Ontology', h.ids.ontologyId],
        ['User', h.ids.userId],
        ['Answered at', h.createdAt],
        ['Generated at', h.generatedAt],
        ...versionRows(context.versions),
      ],
    ),
  );
  if (h.context === null) out.push('_The run context was not recorded for this message (it predates diagnostics)._', '');

  out.push('## Question', '', t(bundle.question.text), '');

  if (o.error !== null || o.failedPhase !== null) {
    out.push(`**Error:** ${o.error === null ? dash : errorText(o.error, o.errorInfo)}${o.failedPhase ? ` (phase ${o.failedPhase})` : ''}`, '');
  }
  if (o.cannotAnswer) {
    out.push(`**Cannot answer:** ${t(o.cannotAnswer.reason)}`, '');
    if (o.cannotAnswer.detail !== null) out.push(`Detail: ${errorText(o.cannotAnswer.detail, o.cannotAnswer.detailErrorInfo)}`, '');
    out.push(...bullets('Missing concepts', o.cannotAnswer.missingConcepts));
    out.push(...bullets('Missing datasets', o.cannotAnswer.missingDatasets));
    out.push(...bullets('Missing joins', o.cannotAnswer.missingJoins));
    out.push(...bullets('Connections', o.cannotAnswer.sourceKeys ?? []));
    out.push(...bullets('Concepts with no data yet', o.cannotAnswer.concepts));
    out.push(...bullets('Broken elements', (o.cannotAnswer.changedElements ?? []).map((e) => `${e.name} (${e.kind ?? dash}, ${e.findingCode ?? dash})`)));
  }
  if (o.clarificationQuestions.length > 0) {
    out.push('**Clarification questions:**', '');
    for (const q of o.clarificationQuestions) {
      out.push(`- ${t(q.question)}${q.assumption !== null ? ` (assumption: ${t(q.assumption)})` : ''}`);
      for (const option of q.options) out.push(`  - ${t(option.label)}: ${t(option.interpretation)}`);
    }
    out.push('');
  }
  if (o.escalationReason !== null) out.push(`**Escalation reason:** ${errorText(o.escalationReason, o.escalationErrorInfo)}`, '');
  if (o.routingViolations.length > 0) {
    out.push('**Simple tier check violations:**', '');
    o.routingViolations.forEach((v, i) => out.push(`- ${errorText(v, o.routingViolationsErrorInfo[i] ?? null)}`));
    out.push('');
  }

  // ── Signals ──
  out.push('## Signals', '');
  if (bundle.signals.length === 0) out.push('None recorded.', '');
  else out.push(...table(['Signal', 'Phase', 'Step', 'Name', 'Count'], bundle.signals.map((s) => [s.code, s.phase, s.stepId, s.name, s.count ?? 1])));

  // ── Timeline ──
  out.push('## Timeline', '');
  if (bundle.timeline.phases.length === 0) out.push('No phase timing recorded.', '');
  else {
    out.push(
      ...table(
        ['Phase', 'Start', 'Duration', 'LLM calls', 'LLM time', 'Events'],
        bundle.timeline.phases.map((p) => [p.phase, duration(p.startMs), duration(p.durationMs), p.llmCalls, duration(p.llmMs), p.events]),
      ),
    );
  }
  if (bundle.timeline.events.length > 0) {
    out.push('<details>', `<summary>Activity events (${bundle.timeline.events.length})</summary>`, '');
    out.push(
      ...table(
        ['At', 'Phase', 'Kind', 'Sub-question', 'Detail'],
        bundle.timeline.events.map((e) => [duration(e.atMs), e.phase, e.kind, e.subQuestionId, `\`${JSON.stringify(e.detail)}\``]),
      ),
    );
    out.push('</details>', '');
  }

  // ── Grounding ──
  out.push('## Grounding', '');
  const d = bundle.grounding.discovery;
  if (!d && !bundle.grounding.joinPlan) out.push('No grounding recorded.', '');
  if (d) {
    out.push(
      `Retrieval mode: ${d.retrievalMode ?? dash}; join status: ${d.joinStatus ?? dash}; pack trimmed: ${d.trimmed ?? dash}; ` +
        `datasets with schema: ${d.datasetsWithYaml ?? dash}; preferences loaded: ${d.preferencesLoaded ?? dash}`,
      '',
    );
    out.push(...table(['Pack dataset', 'Table', 'Role', 'Trimmed'], d.packDatasets.map((p) => [p.name, p.source, p.role, p.trimmed])));
    out.push(...table(['Matched dataset', 'Score'], d.matchedDatasets.map((m) => [m.name, m.score])));
    out.push(...table(['Retrieval hit', 'Type', 'Source', 'Score'], d.retrieval.map((x) => [x.node, x.type, x.source, x.score])));
    const timings = Object.entries(d.timings);
    if (timings.length > 0) out.push(`Timings: ${timings.map(([k, v]) => `${k} ${v} ms`).join(', ')}`, '');
    out.push(...bullets('Warnings', d.warnings));
    if (bundle.grounding.decisions) out.push(...decisionsSection('### Grounding decisions', bundle.grounding.decisions));
    else out.push('_The grounding decisions were not recorded for this message._', '');
  }
  const jp = bundle.grounding.joinPlan;
  if (jp) {
    out.push('### Join plan', '');
    out.push(...table(['Dataset', 'Table'], jp.datasets.map((x) => [x.name, x.source])));
    for (const s of jp.steps) {
      out.push(`**Step ${s.stepId ?? dash}** (${s.status ?? dash}): ${s.datasets.join(', ') || dash}${s.bridgeDatasets.length ? `; bridges: ${s.bridgeDatasets.join(', ')}` : ''}`, '');
      for (const e of s.tree) out.push(`- ${e.relationship ?? dash}: ${e.from ?? dash}(${e.fromColumns.join(', ')}) → ${e.to ?? dash}(${e.toColumns.join(', ')})`);
      if (s.tree.length > 0) out.push('');
      if (s.alternatives > 0) out.push(`Alternatives: ${s.alternatives}${s.alternativesTruncated ? ' (truncated)' : ''}`, '');
      if (s.relationshipsUsed.length > 0) out.push(`Relationships used: ${s.relationshipsUsed.join(', ')} (check: ${s.joinCheckSource ?? dash})`, '');
      if (s.joinCheckReason !== null) out.push(`Join check reason: ${t(s.joinCheckReason)}`, '');
      if (s.droppedDatasets.length > 0) out.push(`Dropped datasets: ${s.droppedDatasets.join(', ')}`, '');
      if (s.disconnected.length > 0) out.push(`Not connected: ${s.disconnected.map((p) => p.join(' / ')).join('; ')}`, '');
      if (s.fanOut) out.push(`Fan-out: ${s.fanOut.classification ?? dash} (measures: ${s.fanOut.measureDatasets.join(', ') || dash})`, '');
      out.push(...bullets('Warnings', s.warnings));
    }
    for (const p of jp.joinPaths) out.push(`- Path: ${p.datasets.join(' → ')}`);
    if (jp.joinPaths.length > 0) out.push('');
    if (jp.notes !== null) out.push(`Notes: ${t(jp.notes)}`, '');
    out.push(...bullets('Warnings', jp.warnings));
  }
  if (bundle.grounding.verifiedExamples.length > 0) {
    out.push(...table(['Verified example', 'Score'], bundle.grounding.verifiedExamples.map((e) => [e.id, e.score])));
  }
  if (bundle.grounding.verifiedQueryUsed) {
    out.push(`Verified query used: ${bundle.grounding.verifiedQueryUsed.id} (${t(bundle.grounding.verifiedQueryUsed.question)})`, '');
  }

  // ── Plan ──
  const plan = bundle.plan;
  if (plan) {
    out.push('## Plan', '');
    out.push(
      ...table(
        ['Field', 'Value'],
        [
          ['Complexity', plan.complexity],
          ['Intent', plan.intent],
          ['Confidence', plan.confidenceLevel],
          ['Follow-up of', plan.followUpOf],
          ['Time window', plan.timeWindow],
          ['Grain', plan.grain],
          ['Steps', plan.stepCount],
        ],
      ),
    );
    out.push(...bullets('Metrics', plan.metrics), ...bullets('Dimensions', plan.dimensions), ...bullets('Filters', plan.filters));
    out.push(...bullets('Acceptance checks', plan.acceptanceChecks));
    if (plan.ambiguities.length > 0) {
      out.push(...table(['Ambiguity', 'Assumption'], plan.ambiguities.map((a) => [a.question, a.assumption])));
    }
    if (plan.requiredConcepts.length > 0) {
      out.push(...table(['Required concept', 'Kind', 'Mapped to'], plan.requiredConcepts.map((c) => [c.phrase, c.kind, c.mappedTo])));
    }
  }

  // ── Steps ──
  out.push('## Steps', '');
  if (bundle.steps.length === 0) out.push('No step ran.', '');
  for (const s of bundle.steps) {
    out.push(`### Step ${s.stepId ?? dash}${s.strategy ? ` (${s.strategy})` : ''}`, '', t(s.description), '');
    out.push(
      `Rows: ${s.rowCount ?? dash}${s.truncated ? ` (cut at the row cap${s.rowCap !== null ? ` of ${s.rowCap}` : ''})` : ''}; ` +
        `columns: ${s.columns.map((c) => c.name).join(', ') || dash}; repaired: ${s.repaired ? 'yes' : 'no'}` +
        `${s.failedStage ? `; failed at: ${s.failedStage}` : ''}`,
      '',
    );
    if (s.error !== null) out.push(`**Error:** ${errorText(s.error, s.errorInfo)}`, '');
    if (s.firstErrorInfo) out.push(`**Error of the first attempt:** ${errorInfoText(s.firstErrorInfo)}`, '');
    out.push(...sqlBlock('SQL that ran', s.sql.executed));
    out.push(...sqlBlock('SQL as generated (before the repair)', s.sql.original));
    if (s.sql.repaired !== null && JSON.stringify(s.sql.repaired) !== JSON.stringify(s.sql.executed)) {
      out.push(...sqlBlock('Repaired SQL', s.sql.repaired));
    }
    out.push(...sqlBlock('Reconcile SQL', s.sql.reconcile));
    if (s.repairSuggestions.length > 0) out.push(`Names suggested to the repair: ${s.repairSuggestions.join(', ')}`, '');
    if (s.reconcile) out.push(`Reconcile: columns ${s.reconcile.columns.join(', ') || dash}; row returned: ${s.reconcile.returnedRow ? 'yes' : 'no'}${s.reconcile.error !== null ? `; error: ${errorText(s.reconcile.error, s.reconcile.errorInfo)}` : ''}`, '');
    if (s.python) out.push(`Python: ${s.python.stdoutChars} characters of output, ${s.python.charts} chart(s)`, '');
    if (s.chart) out.push(`Chart: ${s.chart.type ?? dash}`, '');
    out.push(...bullets('Chart notes', s.chartCaveats));
    if (s.metricRepair) out.push(`Metric repair: ${s.metricRepair.metrics.join(', ') || dash} (${s.metricRepair.outcome ?? dash})`, '');
    const p = s.emptyResultProbe;
    if (p) {
      out.push(
        `Empty-result probe: ${p.outcome ?? dash}; filters probed: ${p.filters ?? dash}; unmatched: ${p.unmatched.join(', ') || dash}; ` +
          `unparsed: ${p.unparsed ?? dash}; over the cap: ${p.overCap ?? dash}; probe errors: ${p.probeErrors.join(', ') || dash}` +
          `${p.changes.length ? `; literal changed on: ${p.changes.map((c) => `${c.column ?? dash} ${c.operator ?? ''}`.trim()).join(', ')}` : ''}`,
        '',
      );
      if (p.reason !== null) out.push(`Probe reason: ${t(p.reason)}`, '');
      out.push(...sqlBlock('SQL before the empty-result repair', p.originalSql));
      out.push(...sqlBlock('SQL after the empty-result repair', p.repairedSql));
    }
  }

  // ── Queries ──
  if (bundle.queries.length > 0) {
    out.push('## Executed queries', '');
    for (const q of bundle.queries) {
      const where = [q.stepId !== null ? `step ${q.stepId}` : null, q.subQuestionId, q.findingId].filter(Boolean).join(', ');
      out.push(
        `### ${q.id ?? dash}: ${q.kind ?? dash} (${q.origin ?? dash}, ${q.engine ?? dash}/${q.dialect ?? dash}${q.sourceKey ? `, ${q.sourceKey}` : ''})${where ? ` — ${where}` : ''}`,
        '',
        `Rows: ${q.rowCount ?? dash}${q.truncated ? ' (truncated)' : ''}; duration: ${duration(q.durationMs)}; at: ${q.executedAt ?? dash}`,
        '',
      );
      if (q.purpose) out.push(`Purpose: ${t(q.purpose)}`, '');
      if (q.error !== null) out.push(`**Error:** ${errorText(q.error, q.errorInfo)}`, '');
      out.push(...sqlBlock('SQL', q.sql), ...sqlBlock('Standalone SQL', q.standaloneSql));
    }
  }

  // ── SQL errors ──
  if (bundle.sqlErrors.length > 0) {
    out.push('## SQL errors recorded during the run', '');
    out.push(
      ...table(
        ['Statement', 'Step', 'Sub-question', 'Query', 'Attempt', 'Stage', 'Engine', 'Category', 'Code', 'Names'],
        bundle.sqlErrors.map((e) => [
          e.kind,
          e.stepId,
          e.subQuestionId,
          e.queryId,
          e.attempt,
          e.stage,
          e.engine,
          e.category,
          e.engineCode,
          e.identifiers.join(', '),
        ]),
      ),
    );
  }

  // ── Checks ──
  out.push('## Checks and caveats', '');
  const v = bundle.checks.verification;
  if (v) {
    out.push(`**Verification:** ${v.status ?? dash}`, '');
    out.push(...table(['Check', 'Step', 'Outcome', 'Source', 'Message'], v.checks.map((c) => [c.name, c.stepId, c.outcome ?? (c.passed === null ? null : c.passed ? 'passed' : 'failed'), c.source, c.message])));
  } else out.push('**Verification:** not recorded', '');

  const g = bundle.checks.guards;
  const guardRows: Array<Array<BundleText | number | boolean | null>> = [];
  if (g.conceptCoverage) guardRows.push(['conceptCoverage', `checked: ${g.conceptCoverage.checked ?? dash}; missing: ${g.conceptCoverage.missing.map(t).join(', ') || dash}; no data yet: ${g.conceptCoverage.noDataYet.join(', ') || dash}; unresolved: ${g.conceptCoverage.unresolved ?? dash}; reclassified: ${g.conceptCoverage.reclassified ?? dash}; second look: ${g.conceptCoverage.retried ? `${g.conceptCoverage.retried.recovered ?? dash} of ${g.conceptCoverage.retried.phrases ?? dash} found${g.conceptCoverage.retried.failed ? ' (failed)' : ''}` : dash}`]);
  if (g.ambiguousDate) guardRows.push(['ambiguousDate', `checked: ${g.ambiguousDate.checked ?? dash}; time intent: ${g.ambiguousDate.timeIntent ?? dash}; candidates: ${g.ambiguousDate.candidates.join(', ') || dash}; resolved by: ${g.ambiguousDate.resolvedBy ?? dash}; clarified: ${g.ambiguousDate.clarified ?? dash}`]);
  if (g.competingMeasures) guardRows.push(['competingMeasures', `checked: ${g.competingMeasures.checked ?? dash}; measures: ${g.competingMeasures.phrases ?? dash}; candidates: ${g.competingMeasures.candidates.join(', ') || dash}; resolved by: ${g.competingMeasures.resolvedBy ?? dash}; clarified: ${g.competingMeasures.clarified ?? dash}${g.competingMeasures.assumed !== null ? `; assumed: ${g.competingMeasures.assumed}` : ''}${g.competingMeasures.reason !== null ? `; reason: ${g.competingMeasures.reason}` : ''}`]);
  if (g.requirements) guardRows.push(['requirementsCheck', `extracted: ${g.requirements.extracted ?? dash}; dropped: ${g.requirements.dropped ?? dash}; sent back: ${g.requirements.sentBack ?? dash}`]);
  if (g.answerNumbers) guardRows.push(['answerNumbers', `${g.answerNumbers.outcome ?? dash}; cited: ${g.answerNumbers.cited ?? dash}; supported: ${g.answerNumbers.supported ?? dash}`]);
  if (g.metricConformance) guardRows.push(['metricConformance', `checked: ${g.metricConformance.checked ?? dash}; verbatim: ${g.metricConformance.verbatim ?? dash}; adapted: ${g.metricConformance.adapted.join(', ') || dash}${g.metricConformance.reason !== null ? `; reason: ${t(g.metricConformance.reason)}` : ''}`]);
  if (g.sourceChanges) guardRows.push(['sourceChanges', `checked: ${g.sourceChanges.checked ?? dash}; matched: ${g.sourceChanges.matched.join(', ') || dash}; findings: ${g.sourceChanges.findingCodes.join(', ') || dash}; Doctor run: ${g.sourceChanges.runId ?? dash}; age (hours): ${g.sourceChanges.ageHours ?? dash}${g.sourceChanges.reason !== null ? `; reason: ${g.sourceChanges.reason}` : ''}`]);
  if (g.datasetsOnly) guardRows.push(['datasetsOnly', `checked: ${g.datasetsOnly.checked ?? dash}; statements: ${g.datasetsOnly.statements ?? dash}; refused: ${g.datasetsOnly.refusedStatements ?? dash}; inconclusive: ${g.datasetsOnly.inconclusive ?? dash}`]);
  if (g.periodCoverage) {
    guardRows.push(['periodCoverage', `${g.periodCoverage.overlap ?? dash}${g.periodCoverage.reason !== null ? `; reason: ${g.periodCoverage.reason}` : ''}`]);
    for (const f of g.periodCoverage.filters) {
      guardRows.push(['periodCoverage', `${f.subQuestionId !== null ? `${f.subQuestionId}, ` : ''}${f.dataset ?? dash}.${f.field ?? dash}: ${f.overlap ?? dash}${f.assumed ? ' (period not named in the question)' : ''}; requested: ${t(f.requested)}; data covers: ${t(f.covered)}${f.reason !== null ? `; reason: ${f.reason}` : ''}`]);
    }
  }
  for (const f of g.fanOut) guardRows.push(['fanOut', `step ${f.stepId ?? dash}: ${f.classification ?? dash}; ${f.reasons.map(t).join('; ') || dash}`]);
  out.push(...table(['Guard', 'Outcome'], guardRows));
  if (g.requirements && g.requirements.checked.length > 0) {
    out.push(...table(['Requirement', 'Phrase', 'Value', 'Outcome'], g.requirements.checked.map((c) => [c.kind, c.phrase, c.value, c.outcome])));
  }

  const e = bundle.checks.evidence;
  if (e) {
    out.push('### Evidence', '');
    out.push(`Source: ${e.source ?? dash}; datasets: ${e.datasets.join(', ') || dash}; time window: ${t(e.timeWindow)}; grain: ${t(e.grain)}`, '');
    if (e.columns.length > 0) out.push(`Columns: ${e.columns.join(', ')}`, '');
    out.push(...table(['Join', 'From', 'To', 'On'], e.joins.map((j) => [j.relationship, j.from, j.to, j.on])));
    out.push(...table(['Metric', 'Usage', 'Expression'], e.metrics.map((m) => [m.name, m.usage, m.expression])));
    out.push(...table(['Filter column', 'Operator', 'Value', 'Resolved from'], e.filters.map((f) => [f.column, f.operator, f.value, f.resolvedFrom])));
    out.push(...table(['Concept', 'Dataset', 'Fields'], e.mappings.map((m) => [m.concept, m.dataset, m.fields.join(', ')])));
    out.push(...table(['Evidence check', 'Outcome', 'Detail'], e.checks.map((c) => [c.name, c.outcome, c.detail])));
    if (e.verifiedQuery) out.push(`Verified query: ${e.verifiedQuery.id ?? dash}`, '');
  }
  const lineage = bundle.checks.dataLineage;
  if (lineage) {
    out.push(`**Lineage** (${lineage.source ?? dash}): datasets ${lineage.datasets.join(', ') || dash}; rows ${lineage.rowCount ?? dash}; time window ${t(lineage.timeWindow)}; grain ${t(lineage.grain)}`, '');
    out.push(...bullets('Lineage filters', lineage.filters));
  }
  if (bundle.checks.caveats.length === 0) out.push('**Caveats:** none', '');
  else out.push(...bullets('Caveats', bundle.checks.caveats));

  // ── Research ──
  const research = bundle.research;
  if (research) {
    out.push('## Research', '');
    out.push(`Scope outcome: ${research.scopeOutcome ?? dash}`, '');
    if (research.clarificationResolved) out.push(`Clarification resolved: ${research.clarificationResolved}`, '');
    if (research.periodDropped) out.push('Period dropped: the question names no period', '');
    if (research.periodSource) out.push(`Period source: ${research.periodSource}`, '');
    if (research.brief) {
      const b = research.brief;
      out.push(`Interpretation: ${t(b.interpretation)}`, '', `Population: ${t(b.population)}; time scope: ${t(b.timeScope)}; concept tool calls: ${b.toolCalls ?? dash}`, '');
      out.push(...table(['Concept', 'Role', 'Status', 'Source'], b.concepts.map((c) => [c.name, c.role, c.status, c.source])));
      out.push(...bullets('No data yet', b.noData), ...bullets('Assumptions', b.assumptions));
    }
    out.push(
      ...table(
        ['Sub-question', 'Text', 'Depends on', 'Datasets', 'Finding', 'Status', 'Rows', 'Reason'],
        research.subQuestions.map((s) => [
          s.id,
          s.text,
          s.dependsOn.join(', '),
          s.located?.datasets.join(', ') ?? null,
          s.finding?.id ?? null,
          s.finding?.status ?? (s.dropped ? 'dropped' : s.located?.notAnswerable ? 'not_answerable' : null),
          s.finding?.rowCount ?? null,
          s.finding?.reason ?? s.located?.notAnswerable?.reason ?? s.dropped?.reason ?? null,
        ]),
      ),
    );
    for (const s of research.subQuestions) {
      const checks = [
        ...(s.finding?.checks ?? []).map((c) => [s.id, c.name, c.outcome, c.detail]),
        ...(s.corroboration?.totalCheck ? [[s.id, 'total_check', s.corroboration.totalCheck.outcome, s.corroboration.totalCheck.detail]] : []),
        ...(s.corroboration?.secondRoute ? [[s.id, 'second_route', s.corroboration.secondRoute.outcome, s.corroboration.secondRoute.detail]] : []),
      ];
      if (s.finding?.statement) out.push(`**${s.finding.id ?? s.id}:** ${t(s.finding.statement)}`, '');
      out.push(...table(['Sub-question', 'Check', 'Outcome', 'Detail'], checks));
      if (s.investigation) {
        const i = s.investigation;
        out.push(
          `Investigation of ${s.id}: ${i.mode ?? dash}${i.fallback ? `, fallback ${i.fallback}` : ''}${i.crossSource ? `, several connections ${i.crossSource}` : ''}; ` +
            `tool calls ${i.toolCalls ?? dash} (retrieve ${i.retrieves ?? dash}, probe ${i.probes ?? dash}, submit ${i.submits ?? dash}); rejected: ${i.rejected.join(', ') || dash}`,
          '',
        );
      }
      if (s.decisions) out.push(...decisionsSection(`### Grounding decisions of ${s.id}`, s.decisions));
    }
    out.push(...table(['Reflection after', 'Decision', 'Reason', 'Added', 'Dropped', 'Fallback'], research.reflections.map((x) => [x.afterSubQuestionIds.join(', '), x.decision, x.reason, x.added.join(', '), x.dropped.join(', '), x.fallback])));
    const budget = Object.entries(research.budget);
    if (budget.length > 0) out.push(`Budget: ${budget.map(([k, val]) => `${k} ${val}`).join(', ')}`, '');
    const limits = Object.entries(research.limits);
    if (limits.length > 0) out.push(`Limits: ${limits.map(([k, val]) => `${k} ${val}`).join(', ')}`, '');
    if (research.report) {
      const rep = research.report;
      out.push(`Report: writer ${rep.writer ?? dash}; stopped by ${rep.stoppedBy ?? 'nothing (ran to the end)'}; slots placed ${rep.slots.placed ?? dash}, unknown ${rep.slots.unknown ?? dash}`, '');
      out.push(...table(['Could not answer', 'Reason'], rep.unanswered.map((u) => [u.what, u.reason])));
      out.push(...bullets('Report assumptions', rep.assumptions));
      if (rep.outsideContext !== null) out.push(`Outside context: ${t(rep.outsideContext)}`, '');
    }
  }

  // ── Feedback ──
  out.push('## Feedback', '');
  if (bundle.feedback.length === 0) out.push('No feedback.', '');
  else out.push(...table(['Rating', 'Reason', 'Comment', 'Review requested', 'Review status', 'At'], bundle.feedback.map((f) => [f.rating, f.reason, f.comment, f.reviewRequested, f.reviewStatus, f.updatedAt ?? f.createdAt])));

  // ── Review ──
  if (bundle.review) {
    const review = bundle.review;
    out.push('## Review', '');
    out.push(
      ...table(
        ['Cause', 'Expected outcome', 'Expected datasets', 'Expected concepts', 'Traces kept', 'At'],
        [
          [
            review.rootCause,
            review.expectedOutcome,
            review.expectedDatasets.join(', '),
            review.expectedConcepts.join(', '),
            review.tracesKept,
            review.reviewedAt,
          ],
        ],
      ),
    );
    out.push(...sqlBlock('Corrected SQL', review.correctedSql));
    if (review.note !== null) out.push(...(isRedacted(review.note) ? [`**Note:** ${t(review.note)}`, ''] : ['**Note:**', '', ...fence(review.note)]));
  }

  // ── Tool calls ──
  if (bundle.toolCalls.length > 0) {
    out.push('## Tool calls', '');
    out.push(...table(['Phase', 'Step', 'Tool', 'Rows', 'Arguments'], bundle.toolCalls.map((c) => [c.phase, c.stepId, c.name, c.rowCount, c.args])));
  }

  // ── Model calls ──
  out.push('## Model calls', '');
  if (!Array.isArray(bundle.llmCalls)) {
    const when = bundle.llmCalls.purgedAt ? ` on ${bundle.llmCalls.purgedAt}` : '';
    const after = bundle.llmCalls.retentionDays ? ` after ${bundle.llmCalls.retentionDays} days` : '';
    out.push(`The traces of this message were deleted${when}${after} (retention): prompts and responses are no longer stored.`, '');
  } else if (bundle.llmCalls.length === 0) {
    out.push('No model call.', '');
  } else {
    out.push(
      ...table(
        ['#', 'Phase', 'Purpose', 'Model', 'Tokens', 'Duration', 'Error'],
        bundle.llmCalls.map((c) => [c.callIndex, c.phase, c.purpose, c.model, c.tokens.total, duration(c.durationMs), c.error]),
      ),
    );
    for (const c of bundle.llmCalls) out.push(...renderCall(c));
  }

  // ── Answer ──
  out.push('## Answer', '');
  const answer = bundle.answer.text;
  if (answer === null) out.push('No answer text.', '');
  else if (isRedacted(answer)) out.push(`${t(answer)} (${bundle.answer.chars} characters)`, '');
  else out.push(...details('Answer text', answer));

  // ── Redaction ──
  out.push('## Redaction', '', `Level: ${bundle.redaction.level}`, '');
  const counts = Object.entries(bundle.redaction.counts).filter(([, n]) => n > 0);
  if (counts.length > 0) out.push(...table(['Redacted', 'Count'], counts.map(([k, n]) => [k, n])));
  out.push(...bundle.redaction.notes.map((n) => `- ${n}`), '');

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function renderCall(c: DiagnosticLlmCall): string[] {
  const out: string[] = [];
  out.push(
    `### Call ${c.callIndex ?? dash}: ${c.phase}${c.purpose ? ` / ${c.purpose}` : ''}${c.stepId !== null ? ` (step ${c.stepId})` : ''}`,
    '',
    `${c.provider ?? dash} / ${c.model ?? dash}; temperature ${c.temperature ?? dash}; reasoning ${c.reasoningEffort ?? dash}; ` +
      `structured ${c.structuredOutput ?? dash}; tokens ${c.tokens.prompt} + ${c.tokens.completion} = ${c.tokens.total}; ` +
      `${duration(c.durationMs)}${c.timeToFirstTokenMs !== null ? `, first token ${duration(c.timeToFirstTokenMs)}` : ''}; started ${c.startedAt ?? dash}`,
    '',
  );
  if (c.error !== null) out.push(`**Error:** ${errorText(c.error, c.errorInfo)}`, '');
  c.promptMessages.forEach((m, i) => out.push(...details(`Prompt ${i + 1} (${m.role})`, m.content)));
  out.push(...details('Response', c.responseContent));
  for (const call of c.toolCalls) out.push(...details(`Tool call ${call.name}`, call.args));
  if (c.reasoningSummary !== null) out.push(...details('Reasoning summary', c.reasoningSummary));
  if (c.structure) out.push(...structureLines(c.structure));
  return out;
}

/** What a removed prompt or reply looked like (DIAG2.2). */
function structureLines(s: DiagnosticCallStructure): string[] {
  const out = [
    `Structure: template ${s.template ?? 'not known'}; prompt ${s.promptChars} characters ` +
      `(${s.messages.map((m) => `${m.role} ${m.chars}`).join(', ') || dash}); reply ${s.replyChars} characters, ${s.reply.format}`,
    '',
  ];
  if (s.reply.headings.length > 0) out.push(`Reply headings: ${s.reply.headings.map((h) => h.replace(/^#+ /, '')).join('; ')}`, '');
  if (s.reply.shape !== null) out.push(`Reply shape: \`${JSON.stringify(s.reply.shape)}\``, '');
  if (s.checks) {
    out.push(`Acceptance checks requested: ${s.checks.requested}`, '');
    out.push(...table(['Check result', 'Outcome'], s.checks.results.map((c) => [c.name, c.outcome])));
  }
  const fixed = s.messages.flatMap((m, i) => [
    ...(m.headings.length + m.instructions.length > 0 ? [`[${i + 1} ${m.role}]`] : []),
    ...m.headings,
    ...m.instructions,
  ]);
  if (fixed.length > 0) out.push(...details('Fixed template text in the prompt', fixed.join('\n')));
  return out;
}

/** One bundle per line (JSONL), for an export of many answers. */
export function renderBundlesJsonl(bundles: readonly DiagnosticBundle[]): string {
  return bundles.map((b) => JSON.stringify(b)).join('\n') + (bundles.length > 0 ? '\n' : '');
}
