import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { NewChatDialog } from '../../../components/data-agent/NewChatDialog';

const ontology = (id: string, name: string, dataAgentEnabled: boolean) => ({
  id,
  name,
  description: null,
  semanticModelId: 'sm-1',
  status: 'ready',
  nodeCount: 3,
  relationshipCount: 2,
  errorMessage: null,
  createdByUserId: null,
  dataAgentEnabled,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
});

/** The API answers with both ontologies, as an API that ignored the filter would. */
function mockOntologies() {
  const queries: URLSearchParams[] = [];
  server.use(
    http.get('*/api/ontologies', ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      const items = [ontology('onto-1', 'Sales ontology', true), ontology('onto-2', 'Knecta fixture', false)];
      return HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 100, totalPages: 1 } });
    }),
  );
  return queries;
}

describe('NewChatDialog — ontology picker', () => {
  it('asks the API for available ontologies and lists only those', async () => {
    const queries = mockOntologies();
    const user = userEvent.setup();
    render(<NewChatDialog open onClose={vi.fn()} onCreated={vi.fn()} />);

    await waitFor(() => expect(queries).toHaveLength(1));
    expect(queries[0].get('dataAgentEnabled')).toBe('true');
    expect(queries[0].get('status')).toBe('ready');

    await user.click(await screen.findByRole('combobox', { name: /Select Ontology/ }));
    expect(await screen.findByRole('option', { name: /Sales ontology/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Knecta fixture/ })).not.toBeInTheDocument();
  });

  it('says so when no ontology is available', async () => {
    server.use(
      http.get('*/api/ontologies', () =>
        HttpResponse.json({ data: { items: [ontology('onto-2', 'Knecta fixture', false)], total: 1, page: 1, pageSize: 100, totalPages: 1 } }),
      ),
    );
    render(<NewChatDialog open onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(await screen.findByText(/No ontologies are available in the Data Agent/)).toBeInTheDocument();
  });
});
