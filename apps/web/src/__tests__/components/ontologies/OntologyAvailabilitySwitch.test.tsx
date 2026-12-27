import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { OntologyAvailabilitySwitch } from '../../../components/ontologies/OntologyAvailabilitySwitch';

const ontology = (dataAgentEnabled?: boolean) => ({
  id: 'onto-1',
  name: 'Sales ontology',
  description: null,
  semanticModelId: 'sm-1',
  status: 'ready',
  nodeCount: 3,
  relationshipCount: 2,
  errorMessage: null,
  createdByUserId: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  ...(dataAgentEnabled === undefined ? {} : { dataAgentEnabled }),
});

const SWITCH = { name: 'Available in the Data Agent: Sales ontology' };

/** Records PATCH bodies and answers with the ontology as changed. */
function mockPatch() {
  const bodies: unknown[] = [];
  server.use(
    http.patch('*/api/ontologies/onto-1', async ({ request }) => {
      const body = (await request.json()) as { dataAgentEnabled: boolean };
      bodies.push(body);
      return HttpResponse.json({ data: ontology(body.dataAgentEnabled) });
    }),
  );
  return bodies;
}

describe('OntologyAvailabilitySwitch', () => {
  it('shows On with the switch checked, and treats a missing field as on', () => {
    render(<OntologyAvailabilitySwitch ontology={ontology()} canWrite />);
    expect(screen.getByRole('switch', SWITCH)).toBeChecked();
    expect(screen.getByText('On')).toBeInTheDocument();
  });

  it('shows Off for a switched-off ontology', () => {
    render(<OntologyAvailabilitySwitch ontology={ontology(false)} canWrite />);
    expect(screen.getByRole('switch', SWITCH)).not.toBeChecked();
    expect(screen.getByText('Off')).toBeInTheDocument();
  });

  it('is disabled without ontologies:write', () => {
    render(<OntologyAvailabilitySwitch ontology={ontology(true)} canWrite={false} />);
    expect(screen.getByRole('switch', SWITCH)).toBeDisabled();
  });

  it('asks before switching off, and changes nothing on Cancel', async () => {
    const bodies = mockPatch();
    const user = userEvent.setup();
    render(<OntologyAvailabilitySwitch ontology={ontology(true)} canWrite />);

    await user.click(screen.getByRole('switch', SWITCH));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Switch off "Sales ontology" for the Data Agent\?/)).toBeInTheDocument();
    expect(within(dialog).getByText(/stay readable but cannot take new questions/)).toBeInTheDocument();
    expect(within(dialog).getByText(/hosted AI apps connected over MCP will not see it/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bodies).toEqual([]);
    expect(screen.getByRole('switch', SWITCH)).toBeChecked();
    expect(screen.getByText('On')).toBeInTheDocument();
  });

  it('switches off after confirmation and reports the updated ontology', async () => {
    const bodies = mockPatch();
    const onChanged = vi.fn();
    const user = userEvent.setup();
    render(<OntologyAvailabilitySwitch ontology={ontology(true)} canWrite onChanged={onChanged} />);

    await user.click(screen.getByRole('switch', SWITCH));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Switch off' }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ dataAgentEnabled: false })));
    expect(bodies).toEqual([{ dataAgentEnabled: false }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('switch', SWITCH)).not.toBeChecked();
    expect(screen.getByText('Off')).toBeInTheDocument();
  });

  it('switches on without asking', async () => {
    const bodies = mockPatch();
    const user = userEvent.setup();
    render(<OntologyAvailabilitySwitch ontology={ontology(false)} canWrite />);

    await user.click(screen.getByRole('switch', SWITCH));
    await waitFor(() => expect(bodies).toEqual([{ dataAgentEnabled: true }]));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('On')).toBeInTheDocument();
  });

  it('goes back and reports the error when the API refuses', async () => {
    server.use(
      http.patch('*/api/ontologies/onto-1', () =>
        HttpResponse.json({ message: 'Forbidden', code: 'FORBIDDEN' }, { status: 403 }),
      ),
    );
    const onError = vi.fn();
    const user = userEvent.setup();
    render(<OntologyAvailabilitySwitch ontology={ontology(false)} canWrite onError={onError} />);

    await user.click(screen.getByRole('switch', SWITCH));
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Forbidden'));
    expect(screen.getByRole('switch', SWITCH)).not.toBeChecked();
    expect(screen.getByText('Off')).toBeInTheDocument();
  });

  it('works on an ontology without a semantic model (#1232)', async () => {
    server.use(http.patch('*/api/ontologies/:id', () => HttpResponse.json({ data: { ...ontology(true), semanticModelId: null } })));
    render(<OntologyAvailabilitySwitch ontology={{ ...ontology(false), semanticModelId: null }} canWrite />);
    await userEvent.setup().click(screen.getByRole('switch', SWITCH));
    await waitFor(() => expect(screen.getByText('On')).toBeInTheDocument());
  });
});
