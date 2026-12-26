// What the Insights tab derives from the API's counts (ANS.8, #979): rates,
// the "too few to judge" rule, the weakest dataset, the words of a topic and
// the "What to do next" lines with their links. Pure, no React.
import type { AnswerInsights, InsightsDataset, InsightsTopic, InsightsWeek } from '../../types/answers';
import { SOURCE_REFUSAL_TEXT } from '../data-agent/answerSources';
import { UNANSWERED_REASON_TEXT } from '../data-agent/researchView';
import { percentText } from './format';
import { ANSWERS_PATH } from './paths';
import { LIST_FILTER_KEYS, type ListFilters } from './useAnswersAddress';

/** Below this many rated answers a rate says nothing yet. */
export const MIN_RATED = 5;
/** The most weeks the chart shows, the newest: more columns cannot be told apart. */
export const MAX_CHART_WEEKS = 52;

export const TOO_FEW = 'too few to judge';

interface Rated {
  rated: number;
  helpful: number;
}

/** "78%"; the counts instead when fewer than five answers were rated. */
export function helpfulRate({ rated, helpful }: Rated): { text: string; note: string | null } {
  if (rated === 0) return { text: 'No ratings', note: null };
  if (rated < MIN_RATED) return { text: `${helpful} of ${rated}`, note: TOO_FEW };
  return { text: percentText(helpful, rated)!, note: null };
}

/**
 * The dataset with the lowest helpful rate among those with at least five
 * rated answers; with the same rate, the one with more ratings. Null when no
 * dataset has enough ratings, or all of them are helpful.
 */
export function weakestDataset(datasets: readonly InsightsDataset[]): InsightsDataset | null {
  let weakest: InsightsDataset | null = null;
  for (const d of datasets) {
    if (d.rated < MIN_RATED || d.helpful >= d.rated) continue;
    const less = weakest ? d.helpful * weakest.rated - weakest.helpful * d.rated : -1;
    if (less < 0 || (less === 0 && d.rated > weakest!.rated)) weakest = d;
  }
  return weakest;
}

const sentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** Deep research codes whose words in the report also read well on their own. */
const RESEARCH_REASONS = [
  'no_tool_call',
  'tool_budget_exhausted',
  'cannot_combine',
  'dependency_failed',
  'dependency_not_run',
  'no_result',
  'refused',
  'maxSubQuestions',
  'maxQueries',
  'maxLlmCalls',
  'maxDurationSeconds',
  'maxConceptToolCalls',
] as const;

/** Reason codes of a refusal without a missing concept (`refusalTopics` of the API). */
const REASON_TOPICS: Record<string, string> = {
  no_matching_data: 'Nothing in the ontology matches',
  no_data_yet: 'A concept with no data mapped yet',
  no_data_for_period: 'No data for the period asked',
  no_datasets: 'No dataset fits the question',
  no_join_path: 'The datasets are not joined by a relationship',
  join_check_failed: 'A join that is not a declared relationship',
  sql_generation_failed: 'No query that works could be written',
  source_changed: 'The source data has changed',
  read_only: 'Asked to change data, which can only be read',
  llm_timeout: 'The AI model took too long',
  ...Object.fromEntries(RESEARCH_REASONS.map((code) => [code, sentence(UNANSWERED_REASON_TEXT[code])])),
  clarification_not_available: 'Needs a clarification, which Deep research cannot ask for',
  enough_evidence: 'The research ended before this part',
  not_run: 'The research ended before a query was run',
  user: 'The person stopped the research',
  // The limit of a run: its name must not suggest a price
  budgetUsd: 'The limit of the run was reached',
  other: 'Another reason',
  ...Object.fromEntries(Object.entries(SOURCE_REFUSAL_TEXT).map(([code, { title }]) => [code, title])),
};

/** A topic in words; a code this build does not know reads as words ("new_code" → "New code"). */
export function topicText({ topic, kind }: Pick<InsightsTopic, 'topic' | 'kind'>): string {
  if (kind === 'concept') return topic;
  if (Object.prototype.hasOwnProperty.call(REASON_TOPICS, topic)) return REASON_TOPICS[topic];
  const words = topic.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words ? sentence(words) : 'Another reason';
}

/** "24 Nov" for a Monday; a UTC day, so it is written in UTC. */
export function weekText(weekStart: string): string {
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${weekStart}T00:00:00Z`));
}

/** The weeks the chart and its table show. */
export const chartWeeks = (weekly: readonly InsightsWeek[]): readonly InsightsWeek[] => weekly.slice(-MAX_CHART_WEEKS);

/** 7374800 → "7.4 million". */
export const largeNumberText = (value: number): string =>
  value < 10_000 ? value.toLocaleString() : new Intl.NumberFormat(undefined, { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 1 }).format(value);

/** The Answers list with these filters only, on the ontology and period of the address. */
export function listLink(params: URLSearchParams, filters: ListFilters): string {
  const next = new URLSearchParams(params);
  for (const key of [...LIST_FILTER_KEYS, 'page']) next.delete(key);
  next.set('tab', 'answers');
  for (const [key, value] of Object.entries(filters)) if (value) next.set(key, value);
  return `${ANSWERS_PATH}?${next}`;
}

export interface NextStep {
  key: 'verify' | 'reviews' | 'weakest' | 'topic';
  title: string;
  detail: string;
  link: { label: string; to: string };
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** What the weakest dataset already has; nothing when it cannot be told. */
function verifiedClause(queries: number | null): string {
  if (queries === null) return '';
  return queries === 0 ? ', and it has no verified query' : `, and it has ${count(queries, 'verified query', 'verified queries')}`;
}

/** At most four lines, most useful first. A line whose number is zero is left out. */
export function nextSteps(insights: AnswerInsights, at: { params: URLSearchParams; ontologyId: string; semanticModelId?: string }): NextStep[] {
  const { toVerify, openReviews } = insights.totals;
  const ontology = `/ontologies/${encodeURIComponent(at.ontologyId)}`;
  const steps: NextStep[] = [];
  if (toVerify > 0) {
    steps.push({
      key: 'verify',
      title: `Verify ${count(toVerify, 'helpful answer', 'helpful answers')}`,
      detail: 'Each one becomes an example for similar questions.',
      link: { label: 'Open the list', to: listLink(at.params, { rating: 'up', verified: 'no' }) },
    });
  }
  if (openReviews > 0) {
    steps.push({
      key: 'reviews',
      title: `Review ${count(openReviews, 'open request', 'open requests')}`,
      detail: 'People asked for a second look at these answers.',
      // The list has no filter for open requests; the ontology's Review tab opens on them
      link: { label: 'Open the requests', to: `${ontology}?section=review` },
    });
  }
  const weakest = weakestDataset(insights.datasets);
  if (weakest) {
    steps.push({
      key: 'weakest',
      title: `Add verified queries for ${weakest.dataset}`,
      detail: `${(weakest.rated - weakest.helpful).toLocaleString()} of its ${weakest.rated.toLocaleString()} rated answers were not right${verifiedClause(weakest.verifiedQueries)}.`,
      link: { label: 'Open verified queries', to: `${ontology}?section=verified` },
    });
  }
  // A reason names no data that could be added
  const topic = insights.cannotAnswer.find((t) => t.kind === 'concept' && t.questions > 0);
  if (topic) {
    steps.push({
      key: 'topic',
      title: `Add data for “${topic.topic}”`,
      detail: `${count(topic.questions, 'question', 'questions')} from ${count(topic.people, 'person', 'people')} had no data to use.`,
      link: at.semanticModelId
        ? { label: 'Open the semantic model', to: `/semantic-models/${encodeURIComponent(at.semanticModelId)}/datasets` }
        : { label: 'Open the glossary', to: `${ontology}?section=glossary` },
    });
  }
  return steps;
}
