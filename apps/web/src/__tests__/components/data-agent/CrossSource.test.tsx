/** Answers over several connections (#649): what is named, what is hidden, and the refusals. */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import type React from 'react';
import { fireEvent, screen, within, waitFor } from '@testing-library/react';
import { render, mockUser } from '../../utils/test-utils';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import { ChatView } from '../../../components/data-agent/ChatView';
import { AgentInsightsPanel } from '../../../components/data-agent/AgentInsightsPanel';
import { ConnectionNames } from '../../../components/data-agent/ConnectionNames';
import { readingRows } from '../../../components/data-agent/HowIReadQuestion';
import { tableSteps } from '../../../components/data-agent/answerCard';
import {
  SOURCE_REFUSAL_TEXT, connectionsRead, matchText, namesConnections, partsOf, relationshipCheckPath, sourceRefusalOf,
} from '../../../components/data-agent/answerSources';
import { buildCopyAllText, entriesFromExecutedQueries, kindLabelOf } from '../../../components/data-agent/executedQueries';
import { buildProgressFeed } from '../../../components/data-agent/progressFeed';
import { extractEarlyResults } from '../../../components/data-agent/StepResultPreview';
import { unansweredReasonText } from '../../../components/data-agent/researchView';
import { savableSqlOf } from '../../../components/data-agent/verifiedQuery';
import type { DataAgentStreamEvent, DataChat, DataChatMessage } from '../../../types';
import { combine, crossSourceMessage, queries, refusalMessage } from '../../fixtures/crossSourceMessage';
import { report, research, researchMessage } from '../../fixtures/researchMessage';

vi.mock('@mui/x-charts', () => ({ BarChart: () => <div />, LineChart: () => <div />, PieChart: () => <div />, ScatterChart: () => <div /> }));
vi.mock('react-syntax-highlighter', () => {
  const Pre = ({ children }: { children?: React.ReactNode }) => <pre>{children}</pre>;
  return { Prism: Pre, Light: Object.assign(Pre, { registerLanguage: () => undefined }) };
});
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({ oneDark: {} }));
vi.mock('../../../components/data-agent/ChartPanel', () => ({ ChartPanel: () => <div data-testid="chart" /> }));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const link = combine.links[0];
const CODES = Object.keys(SOURCE_REFUSAL_TEXT);
const names: Record<string, string> = { finanzas: 'Finanzas', ventas: 'Ventas Warehouse' };
const named = (ui: React.ReactNode) => <ConnectionNames nameOf={(k) => names[k] ?? k}>{ui}</ConnectionNames>;

/** The same answer of a model with one connection: none of the new fields. */
const oneConnection = {
  ...crossSourceMessage,
  metadata: {
    ...crossSourceMessage.metadata, sourcesUsed: undefined, crossSource: undefined, plan: undefined,
    stepResults: [{ ...crossSourceMessage.metadata!.stepResults![2], combine: undefined }],
    executedQueries: [{ ...queries[0], stepId: 1, sourceKey: undefined }],
    evidence: { ...crossSourceMessage.metadata!.evidence!, queries: [{ ...crossSourceMessage.metadata!.evidence!.queries[0], sourceKey: undefined }] },
  },
} as DataChatMessage;

describe('answerSources', () => {
  it('names the connections only when more than one was read', () => {
    expect(connectionsRead(crossSourceMessage.metadata)).toEqual(['finanzas', 'ventas']);
    expect(connectionsRead({ sourcesUsed: [{ sourceKey: 'ventas', label: 'ventas' }] })).toEqual([]);
    expect(connectionsRead(oneConnection.metadata)).toEqual([]);
    expect(namesConnections([oneConnection])).toBe(false);
    expect(namesConnections([refusalMessage])).toBe(true);
  });

  it('reads them from the join and the queries of a shared answer, which has no sourcesUsed', () => {
    expect(connectionsRead({ ...crossSourceMessage.metadata, sourcesUsed: undefined, crossSource: undefined })).toEqual(['finanzas', 'ventas']);
  });

  it('says how many keys matched, and what has no match', () => {
    expect(matchText(link)).toBe('405 of 412 keys of invoices matched customers; 7 rows of invoices have no match');
    expect(matchText({ ...link, matchedKeys: 412, unmatchedRows: 0 })).toBe('412 of 412 keys of invoices matched customers');
    expect(matchText({ ...link, unmatchedRows: 1, toFiltered: true })).toContain('1 row of invoices has no match, as expected with a filter on customers');
    expect(matchText({ ...link, fromKeys: 0, matchedKeys: 0, unmatchedRows: 0 })).toBe('no key was read from invoices, so nothing matched');
  });

  it('finds the relationship to check, else the list', () => {
    expect(relationshipCheckPath('m-1', refusalMessage.metadata)).toBe('/semantic-models/m-1/relationships?element=invoices_to_customers');
    expect(relationshipCheckPath('m-1')).toBe('/semantic-models/m-1/relationships');
  });

  it.each(CODES)('words the refusal %s for the answer and for Deep research', (code) => {
    const words = sourceRefusalOf(code)!.words;
    expect(words).not.toContain('_');
    expect(unansweredReasonText(code)).toBe(words);
  });

  it('leaves every other reason alone', () => {
    expect(sourceRefusalOf('no_matching_data')).toBeNull();
    expect(sourceRefusalOf('constructor')).toBeNull();
    expect(sourceRefusalOf(undefined)).toBeNull();
  });
});

describe('the answer', () => {
  it('shows one table and no chart or row of a part', () => {
    expect(tableSteps(crossSourceMessage).map((s) => s.stepId)).toEqual([1]);
    render(<ChatMessage message={crossSourceMessage} />);
    expect(screen.getAllByTestId('result-table')).toHaveLength(1);
    expect(screen.queryByTestId('chart')).not.toBeInTheDocument();
    expect(screen.queryByText(/PART-ROW/)).not.toBeInTheDocument();
  });

  it('names the connections by the model, else by the labels it stored', () => {
    const { unmount } = render(<ChatMessage message={crossSourceMessage} />);
    expect(screen.getByTestId('connections-read')).toHaveTextContent('2 connections: finanzas (SQL Server), ventas (Snowflake)');
    unmount();
    render(named(<ChatMessage message={crossSourceMessage} />));
    expect(screen.getByTestId('connections-read')).toHaveTextContent('2 connections: Finanzas, Ventas Warehouse');
  });

  it('says in the evidence where each query ran and how the join matched', () => {
    render(named(<ChatMessage message={crossSourceMessage} />));
    fireEvent.click(screen.getByRole('button', { name: /^details/i }));
    expect(screen.getByText(/Joined in Knecta: 405 of 412 keys/)).toBeInTheDocument();
    expect(screen.getByText(/^Finanzas · 412/)).toBeInTheDocument();
    expect(screen.getByText(/^Ventas Warehouse · 9/)).toBeInTheDocument();
    expect(screen.getByText(/^Joined in Knecta · 2/)).toBeInTheDocument();
  });

  it('claims a join only when one ran', () => {
    const evidence = crossSourceMessage.metadata!.evidence!;
    expect(readingRows(evidence, ['A', 'B']).at(-1)).toEqual({ label: 'Connections', content: 'A, B, joined in Knecta' });
    expect(readingRows({ ...evidence, queries: evidence.queries.slice(0, 2) }, ['A', 'B']).at(-1)).toEqual({ label: 'Connections', content: 'A, B' });
  });

  it('adds nothing to an answer of one connection', () => {
    render(<ChatMessage message={oneConnection} />);
    fireEvent.click(screen.getByRole('button', { name: /^details/i }));
    expect(screen.queryByTestId('connections-read')).not.toBeInTheDocument();
    expect(screen.queryByText(/Joined in Knecta|^Connections$/)).not.toBeInTheDocument();
  });

  it('is not offered as a verified query', () => {
    expect(savableSqlOf(crossSourceMessage)).toBeNull();
    const ran = { ...oneConnection.metadata, toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: 'SELECT 1' } }] };
    expect(savableSqlOf({ ...oneConnection, metadata: ran } as DataChatMessage)).toBe('SELECT 1');
    expect(savableSqlOf({ ...oneConnection, metadata: { ...ran, crossSource: true } } as DataChatMessage)).toBeNull();
  });
});

describe('the queries and Insights', () => {
  const entries = entriesFromExecutedQueries(queries, {
    parts: partsOf(crossSourceMessage.metadata!.plan!.steps), combines: [{ stepId: 1, combine }], evidence: crossSourceMessage.metadata!.evidence,
  });

  it('labels parts and the join, with the keys', () => {
    expect(entries.map(kindLabelOf)).toEqual(['Read for the join', 'Read for the join', 'Joined in Knecta']);
    expect(entries[0].label).toBe('Read invoices for step 1');
    expect(entries[2].joinedOn).toEqual([`invoices.customer_id = customers.id: ${matchText(link)}`]);
    const text = buildCopyAllText(entries, (k) => names[k]);
    expect(text).toContain('(connection Finanzas)');
    expect(text).toContain('(joined in Knecta)');
  });

  it('keeps the Combine label of a combine over one connection', () => {
    const [entry] = entriesFromExecutedQueries([{ ...queries[2], subQuestionId: 'sq1', stepId: null }], {});
    expect(kindLabelOf(entry)).toBe('Combine');
    expect(entry).not.toHaveProperty('joined');
  });

  it('lists one step in the plan', () => {
    render(named(<AgentInsightsPanel messages={[crossSourceMessage]} streamEvents={[]} isStreaming={false} onClose={() => {}} />));
    expect(screen.getAllByText('Customers by overdue balance').length).toBeGreaterThan(0);
    expect(screen.queryByText('Read from connection finanzas')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('query-connection').map((e) => e.textContent)).toEqual(['Finanzas', 'Ventas Warehouse']);
    expect(screen.getByTestId('query-joined-on')).toHaveTextContent('405 of 412 keys');
  });
});

describe('while streaming', () => {
  const events = [
    { type: 'phase_artifact', phase: 'grounding', artifact: { steps: [{ stepId: 2, sourceKey: 'finanzas', partOf: 1, datasets: ['invoices'] }, { stepId: 3, sourceKey: 'ventas', partOf: 1, datasets: ['customers'] }, { stepId: 1 }] } },
    { type: 'step_start', stepId: 2, description: 'Read from connection finanzas' },
    { type: 'step_result', stepId: 2, columns: [{ name: 'k', label: 'k', type: 'string' }], rows: [['PART']], rowCount: 1 },
    { type: 'step_start', stepId: 1, description: 'Customers by overdue balance' },
    { type: 'tool_start', name: 'combine_findings', stepId: 1 },
    { type: 'step_result', stepId: 1, columns: [{ name: 'k', label: 'k', type: 'string' }], rows: [['ANSWER']], rowCount: 1 },
  ] as unknown as DataAgentStreamEvent[];

  it('shows a part as a read, never as a step', () => {
    const text = JSON.stringify(buildProgressFeed(events, { connectionName: (k) => names[k] }).activity);
    expect(text).toContain('Reading from Finanzas');
    expect(text).toContain('Joining the results in Knecta');
    expect(text).toContain('Working on step 1');
    expect(text).not.toContain('Working on step 2');
  });

  it('previews no result of a part', () => {
    expect(extractEarlyResults(events).map((r) => r.stepId)).toEqual([1]);
  });
});

describe('a refusal between connections', () => {
  it('sends someone with rights to the relationship check', () => {
    render(named(<ChatMessage message={refusalMessage} checkModelId="m-1" />));
    const note = within(screen.getByTestId('source-refusal'));
    expect(note.getByText('Connections: Finanzas, Ventas Warehouse')).toBeInTheDocument();
    expect(note.getByRole('link', { name: 'Check the relationship' })).toHaveAttribute('href', '/semantic-models/m-1/relationships?element=invoices_to_customers');
  });

  it('says who can do it to everyone else', () => {
    render(<ChatMessage message={refusalMessage} />);
    expect(screen.getByText(/Someone who can edit the semantic model/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Check the relationship' })).not.toBeInTheDocument();
  });

  it('adds no note to another refusal', () => {
    render(<ChatMessage message={{ ...refusalMessage, metadata: { cannotAnswer: { reason: 'no_matching_data' } } } as DataChatMessage} checkModelId="m-1" />);
    expect(screen.queryByTestId('source-refusal')).not.toBeInTheDocument();
  });

  it.each([[['semantic_models:read', 'semantic_models:write'], true], [['semantic_models:read'], false]])('links with %j: %s', async (permissions, linked) => {
    server.use(http.get('*/api/semantic-models/m-1', () => HttpResponse.json({ data: { id: 'm-1', access: { level: 'edit', owner: null } } })));
    const chat = { id: 'ch-1', name: 'Overdue', ontologyId: 'o-1', ownerId: 'user-1', createdAt: '2026-12-24T10:00:00Z', updatedAt: '2026-12-24T10:00:00Z', ontology: { id: 'o-1', name: 'Sales', status: 'ready', semanticModelId: 'm-1' } } as unknown as DataChat;
    render(
      <ChatView chat={chat} messages={[refusalMessage]} streamEvents={[]} isStreaming={false} insightsPanelOpen={false} sidebarOpen={false}
        onRename={vi.fn()} onDelete={vi.fn()} onToggleInsightsPanel={vi.fn()} onToggleSidebar={vi.fn()} />,
      { wrapperOptions: { user: { ...mockUser, permissions } } },
    );
    if (linked) expect(await screen.findByRole('link', { name: 'Check the relationship' })).toBeInTheDocument();
    else expect(screen.queryByRole('link', { name: 'Check the relationship' })).not.toBeInTheDocument();
  });

  it('offers no check to someone who may only use the model (#1385)', async () => {
    let read = false;
    server.use(http.get('*/api/semantic-models/m-1', () => { read = true; return HttpResponse.json({ data: { id: 'm-1', access: { level: 'use', owner: null } } }); }));
    const chat = { id: 'ch-1', name: 'Overdue', ontologyId: 'o-1', ownerId: 'user-1', createdAt: '2026-12-24T10:00:00Z', updatedAt: '2026-12-24T10:00:00Z', ontology: { id: 'o-1', name: 'Sales', status: 'ready', semanticModelId: 'm-1' } } as unknown as DataChat;
    render(
      <ChatView chat={chat} messages={[refusalMessage]} streamEvents={[]} isStreaming={false} insightsPanelOpen={false} sidebarOpen={false}
        onRename={vi.fn()} onDelete={vi.fn()} onToggleInsightsPanel={vi.fn()} onToggleSidebar={vi.fn()} />,
      { wrapperOptions: { user: { ...mockUser, permissions: ['semantic_models:read', 'semantic_models:write'] } } },
    );
    await waitFor(() => expect(read).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('link', { name: 'Check the relationship' })).not.toBeInTheDocument();
  });

  it('is a gap of a Deep research report, with the way to the check', () => {
    const unanswered = [{ question: 'Who owes us?', reason: 'connection_link_not_checked' }];
    const message = { ...researchMessage, metadata: { ...researchMessage.metadata, research: { ...research, report: { ...report, unanswered } } } } as DataChatMessage;
    render(<ChatMessage message={message} checkModelId="m-1" />);
    expect(screen.getByText(/no check or person has confirmed/)).toBeInTheDocument();
    expect(within(screen.getByTestId('report-unchecked-link-help')).getByRole('link')).toHaveAttribute('href', '/semantic-models/m-1/relationships');
  });
});
