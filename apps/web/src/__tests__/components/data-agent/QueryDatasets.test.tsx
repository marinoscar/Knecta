/**
 * The Data Agent over a query dataset (#674): the refusal when its query can no
 * longer be read, the line under a statement that reads one, and its source in
 * the join graph. The query text is never on the screen.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import type React from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import { EvidenceReceipt } from '../../../components/data-agent/EvidenceReceipt';
import { JoinGraphDialog } from '../../../components/data-agent/JoinGraphDialog';
import { SqlQueriesSection } from '../../../components/data-agent/SqlQueriesSection';
import { datasetQueryFixPath, datasetQueryRefusalText, sourceRefusalOf } from '../../../components/data-agent/answerSources';
import {
  buildCopyAllText, buildSqlQueriesView, entriesFromExecutedQueries, queryDatasetsNote, queryDatasetsOfStatement,
} from '../../../components/data-agent/executedQueries';
import { extractLiveExecutedQueries, joinPlanToGraph, type JoinPlanData } from '../../../components/data-agent/insightsUtils';
import { unansweredReasonText } from '../../../components/data-agent/researchView';
import type { DataAgentStreamEvent, DataChatMessage, Evidence, ExecutedQuery, SharedEvidence } from '../../../types';
import { cyInstances, lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('@uiw/react-codemirror', () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));
vi.mock('@mui/x-charts', () => ({ BarChart: () => <div />, LineChart: () => <div />, PieChart: () => <div />, ScatterChart: () => <div /> }));
vi.mock('react-syntax-highlighter', () => {
  const Pre = ({ children }: { children?: React.ReactNode }) => <pre>{children}</pre>;
  return { Prism: Pre, Light: Object.assign(Pre, { registerLanguage: () => undefined }) };
});
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({ oneDark: {} }));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const SQL = 'SELECT region, SUM(total) AS revenue FROM active_orders GROUP BY region';
const NOTE_ONE = 'Reads the table from a query: active_orders. Its query is added by Knecta when the statement runs.';
const NOTE_TWO = 'Reads the tables from a query: active_orders, top_customers. Their queries are added by Knecta when the statement runs.';

function q(overrides: Partial<ExecutedQuery> = {}): ExecutedQuery {
  return {
    id: 'q1', stepId: 1, subQuestionId: null, findingId: null, kind: 'answer', origin: 'model', engine: 'warehouse', dialect: 'postgresql',
    sql: SQL, runnableOnSource: true, rowCount: 4, truncated: false, durationMs: 120, executedAt: '2026-12-24T10:00:00.000Z', ...overrides,
  };
}

const evidence: Evidence = {
  concepts: [], path: [], mappings: [], metrics: [], datasets: ['active_orders'], columns: [], joins: [], filters: [], timeWindow: null, grain: null,
  queries: [{ queryId: 'q1', sql: SQL, engine: 'warehouse', rowCount: 4, truncated: false, executedAt: '2026-12-24T10:00:00Z' }],
  checks: [], caveats: [], source: 'parsed_sql',
};

const refusal = (missingDatasets?: string[]): DataChatMessage =>
  ({
    id: 'm-1', chatId: 'c-1', role: 'assistant', status: 'complete', createdAt: '2026-12-24T10:00:00.000Z',
    content: 'I cannot answer this question.',
    metadata: { cannotAnswer: { reason: 'dataset_query_refused', detail: 'The query of a table cannot be read.', ...(missingDatasets ? { missingDatasets } : {}) } },
  }) as DataChatMessage;

describe('a query dataset that cannot be read', () => {
  it('is a refusal with its own words', () => {
    expect(sourceRefusalOf('dataset_query_refused')?.title).toBe('A table from a query cannot be read');
    expect(unansweredReasonText('dataset_query_refused')).toMatch(/built from a query that can no longer be read/);
  });

  it('names the dataset and who can fix it', () => {
    expect(datasetQueryRefusalText({ reason: 'dataset_query_refused', missingDatasets: ['active_orders'] })).toBe(
      'Cannot answer: the query behind the table active_orders is not read-only any more, or cannot run as written. Nothing was run. Someone with edit rights must fix it in the semantic model.',
    );
    expect(datasetQueryRefusalText({ reason: 'dataset_query_refused', missingDatasets: ['active_orders', 'top_customers', 'active_orders'] })).toMatch(
      /the queries behind the tables active_orders, top_customers are .* must fix them in the semantic model\.$/,
    );
    expect(datasetQueryRefusalText({ reason: 'dataset_query_refused' })).toMatch(/the query behind a table this question needs is/);
  });

  it('says nothing for another reason', () => {
    expect(datasetQueryRefusalText({ reason: 'no_matching_data', missingDatasets: ['orders'] })).toBeNull();
    expect(datasetQueryRefusalText(undefined)).toBeNull();
  });

  it('leads to the one dataset, else to the datasets', () => {
    expect(datasetQueryFixPath('m-1', ['active_orders'])).toBe('/semantic-models/m-1/datasets?dataset=active_orders');
    expect(datasetQueryFixPath('m-1', ['a', 'b'])).toBe('/semantic-models/m-1/datasets');
    expect(datasetQueryFixPath('m-1', undefined)).toBe('/semantic-models/m-1/datasets');
  });

  it('shows the sentence under the answer, with the way to the dataset for someone who may edit', () => {
    render(<ChatMessage message={refusal(['active_orders'])} checkModelId="m-1" />);
    const note = within(screen.getByTestId('source-refusal'));
    expect(note.getByText('A table from a query cannot be read')).toBeInTheDocument();
    expect(note.getByTestId('dataset-query-refusal')).toHaveTextContent('the query behind the table active_orders is not read-only any more');
    expect(note.getByRole('link', { name: 'Open the table' })).toHaveAttribute('href', '/semantic-models/m-1/datasets?dataset=active_orders');
  });

  it('gives no link to a reader who may not edit the model', () => {
    render(<ChatMessage message={refusal(['active_orders'])} />);
    expect(screen.getByTestId('dataset-query-refusal')).toHaveTextContent('Someone with edit rights must fix it in the semantic model.');
    expect(screen.queryByRole('link', { name: 'Open the table' })).not.toBeInTheDocument();
  });
});

describe('a statement that reads a query dataset', () => {
  it('words the line for one and for several, and for none', () => {
    expect(queryDatasetsNote(['active_orders'])).toBe(NOTE_ONE);
    expect(queryDatasetsNote(['active_orders', ' top_customers ', 'active_orders', ''])).toBe(NOTE_TWO);
    expect(queryDatasetsNote([])).toBeNull();
    expect(queryDatasetsNote(undefined)).toBeNull();
  });

  it('keeps the names on the entry, and none on a statement over tables', () => {
    const [withQuery, plain] = entriesFromExecutedQueries([q({ queryDatasets: ['active_orders'] }), q({ id: 'q2', sql: 'SELECT 1' })]);
    expect(withQuery.queryDatasets).toEqual(['active_orders']);
    expect(plain).not.toHaveProperty('queryDatasets');
  });

  it('shows the line under the SQL in the Insights panel', () => {
    const entries = entriesFromExecutedQueries([q({ queryDatasets: ['active_orders', 'top_customers'] }), q({ id: 'q2', stepId: 2, sql: 'SELECT 1' })]);
    render(<SqlQueriesSection view={buildSqlQueriesView(entries)} entries={entries} />);
    const [first, second] = screen.getAllByTestId('sql-query-entry');
    expect(within(first).getByTestId('query-datasets-note')).toHaveTextContent(NOTE_TWO);
    expect(within(second).queryByTestId('query-datasets-note')).not.toBeInTheDocument();
  });

  it('says it in Copy all, as a comment above the statement', () => {
    const text = buildCopyAllText(entriesFromExecutedQueries([q({ queryDatasets: ['active_orders'] })]));
    expect(text).toBe(`-- 1. Step 1\n-- ${NOTE_ONE}\n${SQL};`);
    expect(buildCopyAllText(entriesFromExecutedQueries([q()]))).toBe(`-- 1. Step 1\n${SQL};`);
  });

  it('reads the names from the stream, whole entry or bare event', () => {
    const whole = { type: 'tool_end', name: 'query_database', stepId: 1, queryId: 'q1', executedQuery: q({ queryDatasets: ['active_orders'] }) };
    const bare = { type: 'tool_end', name: 'query_database', stepId: 2, queryId: 'q2', sql: SQL, queryDatasets: ['top_customers'] };
    const live = extractLiveExecutedQueries([whole, bare] as unknown as DataAgentStreamEvent[]);
    expect(live.map((e) => e.queryDatasets)).toEqual([['active_orders'], ['top_customers']]);
  });

  it('finds the names of a receipt statement by its id, else by its text', () => {
    const executed = [q({ queryDatasets: ['active_orders'] })];
    expect(queryDatasetsOfStatement({ queryId: 'q1', sql: 'another text' }, executed)).toEqual(['active_orders']);
    expect(queryDatasetsOfStatement({ sql: SQL }, [{ sql: SQL, queryDatasets: ['active_orders'] }])).toEqual(['active_orders']);
    expect(queryDatasetsOfStatement({ queryId: 'q9', sql: 'SELECT 2' }, executed)).toEqual([]);
    expect(queryDatasetsOfStatement({ queryId: 'q1', sql: SQL }, undefined)).toEqual([]);
  });

  it('shows the line under the SQL of the evidence receipt', async () => {
    render(<EvidenceReceipt evidence={evidence} executedQueries={[q({ queryDatasets: ['active_orders'] })]} />);
    await userEvent.click(screen.getByRole('button', { name: /how this was answered/i }));
    expect(within(screen.getByRole('region', { name: 'SQL' })).getByTestId('query-datasets-note')).toHaveTextContent(NOTE_ONE);
  });

  it('shows it for a shared answer, whose statements have no ids', async () => {
    const shared: SharedEvidence = { ...evidence, queries: [{ sql: SQL, engine: 'warehouse', rowCount: 4, truncated: false }], verifiedQuery: undefined };
    render(<EvidenceReceipt evidence={shared} executedQueries={[{ sql: SQL, queryDatasets: ['active_orders'] }]} />);
    await userEvent.click(screen.getByRole('button', { name: /how this was answered/i }));
    expect(screen.getByTestId('query-datasets-note')).toHaveTextContent(NOTE_ONE);
  });

  it('adds nothing to a receipt over tables', async () => {
    render(<EvidenceReceipt evidence={evidence} executedQueries={[q()]} />);
    await userEvent.click(screen.getByRole('button', { name: /how this was answered/i }));
    expect(screen.queryByTestId('query-datasets-note')).not.toBeInTheDocument();
  });

  it('shows it under the answer in the chat', async () => {
    const message = {
      id: 'm-2', chatId: 'c-1', role: 'assistant', status: 'complete', createdAt: '2026-12-24T10:00:00.000Z', content: 'Revenue by region.',
      metadata: { evidence, executedQueries: [q({ queryDatasets: ['active_orders'] })] },
    } as DataChatMessage;
    render(<ChatMessage message={message} />);
    await userEvent.click(screen.getByRole('button', { name: /how this was answered|details/i }));
    expect(await screen.findByTestId('query-datasets-note')).toHaveTextContent(NOTE_ONE);
  });

  it('shows it in the Details of an answer card', async () => {
    const message = {
      id: 'm-3', chatId: 'c-1', role: 'assistant', status: 'complete', createdAt: '2026-12-24T10:00:00.000Z', content: 'Revenue by region.',
      metadata: {
        evidence,
        executedQueries: [q({ queryDatasets: ['active_orders'] })],
        // Stored rows make it a card: the receipt then sits under "How I read your question"
        stepResults: [{ stepId: 1, description: 'Revenue by region', strategy: 'sql', sqlResult: { rowCount: 1, columns: ['region'], data: '', rows: [['Permian']] } }],
      },
    } as unknown as DataChatMessage;
    render(<ChatMessage message={message} />);
    const reading = within(screen.getByTestId('how-i-read'));
    await userEvent.click(reading.getByRole('button', { name: /details/i }));
    expect(reading.getByTestId('query-datasets-note')).toHaveTextContent(NOTE_ONE);
  });
});

describe('a query dataset in the join graph', () => {
  const joinPlan: JoinPlanData = {
    relevantDatasets: [
      { name: 'active_orders', description: 'Orders not cancelled', source: '', sourceKind: 'query', sourceTables: ['public.orders', 'public.order_status'] },
      { name: 'customers', description: 'Customer accounts', source: 'public.customers' },
    ],
    joinPaths: [],
    notes: '',
  };

  it('carries the kind and the tables it reads, and nothing new for a table', () => {
    const [query, table] = joinPlanToGraph(joinPlan).nodes;
    expect(query.properties).toMatchObject({ source: '', sourceKind: 'query', sourceTables: ['public.orders', 'public.order_status'] });
    expect(table.properties).not.toHaveProperty('sourceKind');
    expect(table.properties.source).toBe('public.customers');
  });

  it('shows the Query chip and what it reads in the detail pane, never a blank source', async () => {
    resetCytoscapeMock();
    render(<JoinGraphDialog joinPlan={joinPlan} open onClose={() => {}} />);
    await waitFor(() => expect(cyInstances.length).toBeGreaterThan(0));
    const cy = lastCy();
    await waitFor(() => expect(cy.nodeIds()).toHaveLength(2));
    const id = cy.store.find((el) => el.group === 'nodes' && el.data.name === 'active_orders')!.data.id as string;
    act(() => cy.tapNode(id));
    const source = within(await screen.findByTestId('dataset-source'));
    expect(source.getByText('Query')).toBeInTheDocument();
    expect(within(source.getByRole('list', { name: 'Tables the query reads' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['public.orders', 'public.order_status']);
    expect(screen.queryByText('undefined')).not.toBeInTheDocument();
  });
});
