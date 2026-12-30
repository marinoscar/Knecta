/**
 * The screens of a person who reaches little (#1385): the page of an address
 * that leads nowhere, a chat whose ontology is no longer shared, and the page
 * of one answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));

vi.mock('@mui/x-charts', () => ({}));

import { DeleteOntologyBody } from '../../components/ontologies/deletion/DeleteOntologyBody';
import ConnectDataPage from '../../pages/ConnectDataPage';
import DataAgentPage from '../../pages/DataAgentPage';
import DataImportDetailPage from '../../pages/DataImportDetailPage';
import OntologyAnswerPage from '../../pages/OntologyAnswerPage';
import OntologyDetailPage from '../../pages/OntologyDetailPage';
import SemanticModelDetailPage from '../../pages/SemanticModelDetailPage';
import { MODELS } from '../helpers/models';
import { server } from '../mocks/server';
import { mockUser, render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';

const VIEWER = ['connections:read', 'semantic_models:read', 'ontologies:read', 'data_imports:read', 'data_agent:read', 'data_agent:write'];
const data = (body: unknown) => HttpResponse.json({ data: body });
const refused = (status: number, code: string, message: string) => HttpResponse.json({ statusCode: status, code, message }, { status });

function open(route: string, permissions = VIEWER) {
  return render(
    <Routes>
      <Route path="/agent" element={<DataAgentPage />} />
      <Route path="/agent/:chatId" element={<DataAgentPage />} />
      <Route path="/semantic-models/:id" element={<SemanticModelDetailPage />} />
      <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
      <Route path="/ontologies/:id/connect" element={<ConnectDataPage />} />
      <Route path="/ontologies/:id/answers/:messageId" element={<OntologyAnswerPage />} />
      <Route path="/data-imports/:id" element={<DataImportDetailPage />} />
    </Routes>,
    { wrapperOptions: { route, user: { ...mockUser, id: 'sofia', displayName: 'Sofía Ramírez', permissions } } },
  );
}

// jsdom has no scrolling
Element.prototype.scrollIntoView = vi.fn();

let restore: () => void;
beforeEach(() => {
  window.localStorage.clear();
  restore = mockViewportWidth(1440);
});
afterEach(() => restore());

describe('an address that leads nowhere', () => {
  it.each([
    ['/ontologies/', '*/api/ontologies/:id', 'ontologies'],
    ['/semantic-models/', '*/api/semantic-models/:id', 'semantic models'],
    ['/data-imports/', '*/api/data-imports/:id', 'data imports'],
  ])('%s: the same page for an unknown id and for an item that is not shared', async (path, api, list) => {
    const texts: (string | null)[] = [];
    for (const [id, message] of [['unknown', 'There is no such item'], ['not-shared', 'Not found']]) {
      server.use(http.get(api, () => refused(404, 'NOT_FOUND', message)));
      const { container } = open(path + id);
      expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: `Go to ${list}` })).toBeInTheDocument();
      texts.push(container.textContent);
      cleanup();
    }
    expect(texts[0]).toBe(texts[1]);
    expect(texts[0]).toContain('This page doesn’t exist, or you don’t have access to it. If someone sent you the link, ask them to share it with you.');
  });

  it.each(['/ontologies/x/connect', '/ontologies/x/answers/a-1'])('%s: the page of the ontology', async (path) => {
    server.use(http.get('*/api/ontologies/x', () => refused(404, 'NOT_FOUND', 'Ontology not found')));
    open(path, [...VIEWER, 'ontologies:write']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
  });

  it('another failure stays an error that can be tried again', async () => {
    server.use(http.get('*/api/ontologies/x', () => refused(500, 'INTERNAL', 'The server failed')));
    open('/ontologies/x');
    expect(await screen.findByRole('alert')).toHaveTextContent('The server failed');
    expect(screen.queryByText('Page not found')).not.toBeInTheDocument();
  });
});

const TIMES = { createdAt: '2026-12-28T10:00:00Z', updatedAt: '2026-12-28T10:05:00Z' };
const chat = (ontologyAccess: 'ok' | 'none', messages: object[] = [], lastAnswer: object | null = null) => ({
  id: 'ch-1', name: 'Operating costs by quarter', ontologyId: 'o-1', ownerId: 'sofia', ontologyAccess, lastAnswer, ...TIMES,
  ontology: { id: 'o-1', name: 'Finance', status: 'ready', datasetCount: 6 }, messages,
});
const ANSWER = [
  { id: 'm-1', chatId: 'ch-1', role: 'user', content: 'What were our operating costs by quarter?', status: 'complete', metadata: null, ...TIMES },
  {
    id: 'm-2', chatId: 'ch-1', role: 'assistant', content: 'The third quarter was the highest.', status: 'complete', ...TIMES,
    metadata: { followUps: [{ kind: 'drill', question: 'Operating costs by cost center' }] },
  },
];
const NOTICE = /You no longer have access to this ontology\. You can read this chat, but not ask new questions\./;

function chatApi(state: { access: 'ok' | 'none' }, publicLinks?: { enabled: boolean }, messages: object[] = ANSWER) {
  server.use(
    http.get('*/api/data-agent/chats', () => data({ items: [chat(state.access)], total: 1, page: 1, pageSize: 20, totalPages: 1 })),
    http.get('*/api/data-agent/chats/ch-1', () => data(chat(state.access, messages))),
    http.get('*/api/data-agent/features', () => data({ webSearch: { enabled: false }, suggestions: { enabled: true }, ...(publicLinks && { publicLinks }) })),
    http.get('*/api/data-agent/preferences', () => data([])),
    http.get('*/api/llm/models', () => data({ models: MODELS, available: true })),
  );
}

describe('a chat whose ontology is no longer shared', () => {
  it('stays readable, says so in place of the question box, and asks nothing', async () => {
    chatApi({ access: 'none' });
    open('/agent/ch-1');
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByText('The third quarter was the highest.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /question|message/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Operating costs by cost center')).not.toBeInTheDocument();
    // The name stays as text, and what does not ask stays
    expect(screen.queryByRole('link', { name: 'Finance' })).not.toBeInTheDocument();
    expect(screen.getByText(/Asking Finance/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Insights' })).toBeInTheDocument();
    expect(await within(screen.getByRole('navigation', { name: 'Conversations' })).findByText('No access')).toBeInTheDocument();
  });

  it('shows a question back with nothing to answer', async () => {
    const question = { ...ANSWER[1], content: '', status: 'clarification_needed', metadata: { clarificationQuestions: [{ question: 'Which year?', assumption: 'This year' }] } };
    chatApi({ access: 'none' }, undefined, [ANSWER[0], question]);
    open('/agent/ch-1');
    expect(await screen.findByText(/Which year\?/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Proceed with assumptions' })).not.toBeInTheDocument();
  });

  it('shows the notice at the next question when access goes while the chat is open', async () => {
    const user = userEvent.setup();
    chatApi({ access: 'ok' }, { enabled: true });
    server.use(http.post('*/api/data-agent/chats/ch-1/messages', () => refused(403, 'ONTOLOGY_ACCESS_REMOVED', 'You no longer have access')));
    open('/agent/ch-1');
    expect(await screen.findByRole('link', { name: 'Finance' })).toBeInTheDocument();
    const box = await screen.findByPlaceholderText(/ask/i);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Share' })).toBeInTheDocument();

    await user.type(box, 'And by month?{Enter}');
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(box).not.toBeInTheDocument();
    expect(screen.getByText('The third quarter was the highest.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Finance' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Conversations' })).getByText('No access')).toBeInTheDocument();
  });

  describe('with a model that was taken away and others to choose from', () => {
    const modelNotice = { code: 'model_unavailable', from: 'GPT', to: 'Claude Sonnet' };
    const withModelNotice = (access: 'ok' | 'none') => {
      chatApi({ access });
      server.use(http.get('*/api/data-agent/chats/ch-1', () => data({ ...chat(access, ANSWER), model: { id: 'm-sonnet', name: 'Claude Sonnet' }, modelNotice })));
    };
    const expectOnlyTheAccessNotice = () => {
      expect(screen.queryByTestId('model-notice')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Model:/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: /question|message/i })).not.toBeInTheDocument();
    };

    it('offers no model and says nothing about models', async () => {
      withModelNotice('none');
      let listed = 0;
      server.use(
        http.get('*/api/llm/models', () => {
          listed += 1;
          return data({ models: MODELS, available: true });
        }),
      );
      open('/agent/ch-1');
      expect(await screen.findByText(NOTICE)).toBeInTheDocument();
      // Read once for the page and once for the notice
      await waitFor(() => expect(listed).toBe(2));
      expectOnlyTheAccessNotice();
    });

    it('takes both away when a question is refused', async () => {
      const user = userEvent.setup();
      withModelNotice('ok');
      server.use(http.post('*/api/data-agent/chats/ch-1/messages', () => refused(403, 'ONTOLOGY_ACCESS_REMOVED', 'You no longer have access')));
      open('/agent/ch-1');
      expect(await screen.findByTestId('model-notice')).toHaveTextContent('GPT is no longer available to you. New questions use Claude Sonnet.');
      expect(await screen.findByRole('button', { name: 'Model: Claude Sonnet' })).toBeInTheDocument();

      await user.type(screen.getByPlaceholderText(/ask/i), 'And by month?{Enter}');
      expect(await screen.findByText(NOTICE)).toBeInTheDocument();
      expectOnlyTheAccessNotice();
    });
  });

  it('has no Share while public links are off', async () => {
    chatApi({ access: 'ok' }, { enabled: false });
    open('/agent/ch-1');
    expect(await screen.findByRole('link', { name: 'Finance' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument());
  });
});

describe('the page of one answer', () => {
  const MANAGER = [...VIEWER, 'ontologies:write'];
  const REFUSAL = /You need permission to manage this ontology/;
  const ontology = (level: string) => ({ id: 'o-1', name: 'Finance', status: 'ready', semanticModelId: 'm-1', access: { level, owner: null }, ...TIMES });

  it('says nothing about permission while the ontology is read', async () => {
    server.use(
      http.get('*/api/ontologies/o-1', async () => {
        await delay(40);
        return data(ontology('edit'));
      }),
      http.get('*/api/ontologies/o-1/answers/a-1', () => refused(404, 'ANSWER_NOT_FOUND', 'No such answer')),
    );
    let flashed = false;
    const observer = new MutationObserver(() => {
      if (REFUSAL.test(document.body.textContent ?? '')) flashed = true;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    open('/ontologies/o-1/answers/a-1', MANAGER);
    expect(document.body).not.toHaveTextContent(REFUSAL);
    await waitFor(() => expect(screen.queryAllByRole('link', { name: /Review/ }).length).toBeGreaterThan(0));
    observer.disconnect();
    expect(flashed).toBe(false);
  });

  it('is closed to someone who may only use the ontology, and asks for no answer', async () => {
    let asked = false;
    server.use(
      http.get('*/api/ontologies/o-1', () => data(ontology('use'))),
      http.get('*/api/ontologies/o-1/answers/a-1', () => {
        asked = true;
        return refused(403, 'ACCESS_LEVEL_REQUIRED', 'x');
      }),
    );
    open('/ontologies/o-1/answers/a-1', MANAGER);
    expect(await screen.findByText(REFUSAL)).toBeInTheDocument();
    expect(asked).toBe(false);
  });
});

describe('deleting an ontology whose semantic model is not shared', () => {
  it('does not promise a new ontology from the model', async () => {
    server.use(http.get('*/api/ontologies/o-1/deletion/preview', () => refused(500, 'INTERNAL', 'x')));
    render(<DeleteOntologyBody ontology={{ id: 'o-1', name: 'Finance', semanticModel: { hidden: true } }} />);
    expect(await screen.findByText(/The semantic model it was built from, its connections and the data/)).toBeInTheDocument();
    expect(screen.queryByText(/create a new ontology/)).not.toBeInTheDocument();
  });
});
