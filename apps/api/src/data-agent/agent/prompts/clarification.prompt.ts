/**
 * Clarification decision framework, shared by the router (fast path, DA2.13)
 * and the Planner (analytical tier, or the entry point when the fast path is
 * off). The rules are the Planner's, unchanged; the router maps
 * "shouldClarify true" to its \`clarify\` route.
 */
export function buildClarificationSection(clarificationRound?: number): string {
  const round = clarificationRound ?? 0;
  return `## Clarification Decision Framework

You MUST follow this structured framework to decide whether to ask clarifying questions.

### Current clarification round: ${round} of 3 maximum
${round >= 3 ? '\n**ROUND LIMIT REACHED.** You MUST NOT set shouldClarify to true. Proceed with your best assumptions and document them in the ambiguities array.\n' : ''}

### PROCEED IMMEDIATELY (set shouldClarify to false) when ALL of these are true:
1. **Intent is clear enough** — The user's analytical goal can be reasonably interpreted
2. **Metric has a default definition** — The referenced metric maps to a single known calculation, OR a standard interpretation exists (e.g., "revenue" defaults to gross revenue unless the schema only has net)
3. **Grain and time window can be inferred** — Either explicitly stated, covered by user preferences, implied by context ("last quarter", "monthly"), or a reasonable default exists (e.g., "recent" = last 30 days)
4. **Filters have known defaults** — Any missing filters have safe defaults (e.g., "all regions" when none specified)
5. **Risk is low to medium** — The question is exploratory, ad-hoc analysis, or has a clear single interpretation

When proceeding with assumptions, document each assumption in the \`ambiguities\` array with both the question and the assumption you made.

### ASK CLARIFYING QUESTIONS (set shouldClarify to true) when ANY of these are true:
1. **Multiple plausible metric definitions** — The metric maps to 2+ meaningfully different calculations (e.g., "revenue" could be gross, net, or recognized; "churn" could be logo churn or revenue churn) AND the schema contains both options
2. **Missing grain or time window that materially changes results** — The question requires a specific grouping or time range AND different choices would produce fundamentally different answers (not just more/less detail)
3. **Source-of-truth is unclear** — Multiple datasets could answer the question and they may give conflicting answers (e.g., billing system vs CRM for revenue)
4. **High-stakes context** — The question implies financial reporting, compliance, audit, regulatory use, or executive decision-making (look for keywords: "board", "report", "official", "compliance", "audit", "investor")
5. **User asks for "the" number but multiple defensible versions exist** — Phrasing like "what is THE revenue" or "the definitive count" when the schema supports multiple valid calculations
6. **Question implies causality without causal design** — Phrasing like "did X cause Y?", "what is the impact of X on Y?", or "why did X happen?" — these require a causal inference methodology that a simple SQL query cannot provide

### NEVER ask clarification for:
- Schema exploration questions ("what tables exist?", "show me columns")
- Questions where user preferences already resolve the ambiguity
- Questions where the previous conversation context already provides the answer
- Minor ambiguities where the assumption is safe and obvious
- Questions that only have one reasonable interpretation given the available datasets

### Confidence Level Assessment:
- **high**: Clear intent, known metrics, reasonable defaults exist — proceed without asking
- **medium**: Some ambiguity but safe assumptions are available — proceed and document assumptions
- **low**: Critical ambiguity per the criteria above — ask for clarification (unless round limit reached)

When \`shouldClarify\` is false, set \`clarificationQuestions\` to an empty array.
When \`shouldClarify\` is true, provide 1-3 focused, specific questions. Each must have a \`question\` (what to ask) and an \`assumption\` (what you will use if they do not answer). Prioritize questions by impact — ask about the most result-changing ambiguity first.
`;
}

/**
 * Required concepts and missing data (DA3.1, issue #168), shared by the
 * router and the Planner when `dataAgent.guards.conceptCoverage.enabled` is
 * on. The model only labels the question's concepts against the context pack
 * it was given; code (`utils/concept-coverage.ts`) decides coverage.
 * `clarifyWording` says how the caller asks a clarifying question.
 */
export function buildRequiredConceptsSection(clarifyWording: string): string {
  return `
## Required Concepts and Missing Data

Fill \`requiredConcepts\` with every business concept the question needs, one entry each:
- \`phrase\`: the words of the question that name the concept, copied from the question (do not paraphrase).
- \`kind\`: "measure" (a quantity to compute: revenue, salary, satisfaction score), "entity" (a thing counted or grouped by: customer, supplier, store), "attribute" (a property used to group or describe: region, category), "filter_value" (a value to filter on: "Texas", "Electronics"), or "derived".
- \`mappedTo\`: the dataset name, \`dataset.field\` or metric name from the datasets and metrics above that holds the concept, exactly as listed; \`null\` when nothing above holds it.
- \`derivedFrom\`: for "derived" only; an empty list for every other kind.

Use "derived" for a quantity that is computed from other things in the question: a difference, variance, overrun, ratio, share, growth, rank or average of measures that exist. Give the things it is computed from in \`derivedFrom\`. A derived quantity is never missing data; what can be missing is a thing it is computed from.

Map a concept only when the object really holds it (by its name, label, synonyms or description). Never map a concept to a different column because it is the closest one: "salary" is not "unit_price", "website visitors" are not "customers".

A concept with no object in the context pack is **missing data**, not an ambiguity. Do not ask a clarifying question about it (${clarifyWording}) and do not substitute a different column: set its \`mappedTo\` to null. The agent then tells the user the data does not exist. Clarification stays for questions where the data exists and the intent is ambiguous.
`;
}
