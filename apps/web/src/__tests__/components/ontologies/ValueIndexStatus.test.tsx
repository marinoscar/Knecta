import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { ValueIndexStatus } from '../../../components/ontologies/ValueIndexStatus';

const API = '*/api/ontologies/onto-1/values';

const status = (overrides: Record<string, unknown> = {}) => ({
  ontologyId: 'onto-1',
  enabled: true,
  state: 'idle',
  progress: null,
  lastRefreshedAt: new Date().toISOString(),
  fieldsIndexed: 4,
  fieldsSkipped: 6,
  valuesStored: 120,
  fields: [],
  ...overrides,
});

describe('ValueIndexStatus', () => {
  it('shows the indexed field count and last refresh', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status() })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh={false} />);
    expect(await screen.findByText('Values: 4 fields · just now')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh values' })).not.toBeInTheDocument();
  });

  it('shows the build progress while it runs', async () => {
    server.use(
      http.get(API, () =>
        HttpResponse.json({ data: status({ state: 'running', progress: { fieldsDone: 3, fieldsTotal: 10, startedAt: new Date().toISOString() } }) }),
      ),
    );
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    expect(await screen.findByText('Values: indexing 3/10')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh values' })).toBeDisabled();
  });

  it('starts a refresh for a writer', async () => {
    const refreshed = vi.fn();
    server.use(
      http.get(API, () => HttpResponse.json({ data: status() })),
      http.post(`${API}/refresh`, () => {
        refreshed();
        return HttpResponse.json({ data: status({ state: 'running', progress: { fieldsDone: 0, fieldsTotal: 0, startedAt: new Date().toISOString() } }) });
      }),
    );
    const user = userEvent.setup();
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    await user.click(await screen.findByRole('button', { name: 'Refresh values' }));
    await waitFor(() => expect(refreshed).toHaveBeenCalled());
    expect(await screen.findByText('Values: indexing')).toBeInTheDocument();
  });

  it('says when the index is switched off and offers no refresh', async () => {
    server.use(http.get(API, () => HttpResponse.json({ data: status({ enabled: false, lastRefreshedAt: null }) })));
    render(<ValueIndexStatus ontologyId="onto-1" canRefresh />);
    expect(await screen.findByText('Values: off')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh values' })).not.toBeInTheDocument();
  });
});
