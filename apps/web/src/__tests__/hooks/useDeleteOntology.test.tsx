import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useDeleteOntology } from '../../hooks/useDeleteOntology';
import { deleteOntology, getOntologyDeletionPreview, updateOntology } from '../../services/api';
import type { Ontology, OntologyDeletionPreview } from '../../types';
import { ConfirmProvider } from '../../ui';
import { deletionPreview, ontologyDeletion } from '../helpers/ontologyDeletion';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';

vi.mock('../../services/api', async (original) => ({
  ...(await original<typeof import('../../services/api')>()),
  deleteOntology: vi.fn(),
  updateOntology: vi.fn(),
  getOntologyDeletionPreview: vi.fn(),
}));

const ontology = { id: 'o-1', name: 'Upstream operations', status: 'ready', dataAgentEnabled: true, semanticModel: { name: 'Upstream operations', status: 'ready' } } as Ontology;
const handlers = { onStarted: vi.fn(), onSwitchedOff: vi.fn(), onError: vi.fn() };

function Asker({ canWrite, target }: { canWrite: boolean; target: Ontology }) {
  const { askToDelete } = useDeleteOntology({ canWrite, ...handlers });
  return <button onClick={() => void askToDelete(target)}>Ask</button>;
}

async function ask({ canWrite = true, target = ontology } = {}) {
  render(
    <ConfirmProvider>
      <Asker canWrite={canWrite} target={target} />
    </ConfirmProvider>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
  return screen.findByRole('dialog', { name: `Delete “${target.name}”?` });
}
const confirmButton = () => screen.getByRole('button', { name: 'Delete ontology' });
const field = () => screen.getByRole('textbox', { name: 'Type Upstream operations to confirm' });

describe('useDeleteOntology', () => {
  let restore: () => void = () => undefined;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOntologyDeletionPreview).mockResolvedValue(deletionPreview());
    vi.mocked(deleteOntology).mockResolvedValue({ ...ontology, status: 'deleting', deletion: ontologyDeletion() });
    vi.mocked(updateOntology).mockResolvedValue({ ...ontology, dataAgentEnabled: false });
  });
  afterEach(() => {
    restore();
    restore = () => undefined;
  });

  it('says what goes and what stays, with numbers', async () => {
    const dialog = await ask();
    const list = await within(dialog).findByRole('list', { name: 'Deleted for good' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '47 chats of 9 peopleWith their answers and feedback. 6 shared links stop working.',
      '386 business concepts124 added or reviewed by people',
      '23 verified queriesThe approved examples the Data Agent learns from',
      '412 tables, 13,640 fields and 10 metrics in the data graph',
      '58 check-upsThe Ontology Doctor history, and the values kept for search',
    ]);
    expect(dialog).toHaveTextContent('The semantic model “Upstream operations”, its connections and the data in your warehouse.');
    // The title and the consequences reach a screen reader with the dialog.
    expect(dialog).toHaveAccessibleDescription(/This cannot be undone.*47 chats of 9 people/);
  });

  it('enables Delete only for the exact name, without the spaces around it', async () => {
    await ask();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(confirmButton()).toBeDisabled();
    await userEvent.type(field(), 'upstream operations');
    expect(confirmButton()).toBeDisabled();
    await userEvent.clear(field());
    await userEvent.type(field(), '  Upstream operations ');
    expect(confirmButton()).toBeEnabled();
    await userEvent.click(confirmButton());
    await waitFor(() => expect(handlers.onStarted).toHaveBeenCalledWith(expect.objectContaining({ status: 'deleting' })));
    expect(deleteOntology).toHaveBeenCalledWith('o-1');
  });

  it('also accepts a name stored with a space at its end', async () => {
    const dialog = await ask({ target: { ...ontology, name: 'Pozos ' } }).catch(() => screen.findByRole('dialog'));
    await userEvent.type(within(dialog).getByRole('textbox'), 'Pozos');
    expect(confirmButton()).toBeEnabled();
  });

  it('works while the counts load', async () => {
    let answer: (p: OntologyDeletionPreview) => void = () => undefined;
    vi.mocked(getOntologyDeletionPreview).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const dialog = await ask();
    expect(within(dialog).getByRole('status', { name: 'Counting what will be deleted' })).toBeInTheDocument();
    await userEvent.type(field(), ontology.name);
    expect(confirmButton()).toBeEnabled();
    answer(deletionPreview());
    // What was typed stays when the counts arrive.
    expect(await within(dialog).findByText('chats of 9 people')).toBeInTheDocument();
    expect(field()).toHaveValue(ontology.name);
  });

  it('works when the counts cannot be loaded: the same things, no numbers', async () => {
    vi.mocked(getOntologyDeletionPreview).mockRejectedValue(new Error('down'));
    const dialog = await ask();
    expect(await within(dialog).findByText(/The counts could not be loaded/)).toBeInTheDocument();
    const list = within(dialog).getByRole('list', { name: 'Deleted for good' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(list.textContent).not.toMatch(/\d/);
    await userEvent.type(field(), ontology.name);
    await userEvent.click(confirmButton());
    await waitFor(() => expect(deleteOntology).toHaveBeenCalledTimes(1));
  });

  it('works when the graph could not be counted', async () => {
    vi.mocked(getOntologyDeletionPreview).mockResolvedValue(deletionPreview({ graph: null }));
    const dialog = await ask();
    expect(await within(dialog).findByText('Its size could not be read')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('can take several minutes');
  });

  it('works when there is nothing on it', async () => {
    vi.mocked(getOntologyDeletionPreview).mockResolvedValue(
      deletionPreview({
        chats: { count: 0, people: 0, yours: 0, activeShares: 0 },
        concepts: { count: 0, byPeople: 0 },
        verifiedQueries: 0,
        graph: { datasets: 0, fields: 0, metrics: 0, relationships: 0 },
        checkups: 0,
      }),
    );
    const dialog = await ask();
    expect(await within(dialog).findByText(/Only the ontology itself/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('list')).not.toBeInTheDocument();
  });

  it('"Switch off instead" switches it off and deletes nothing', async () => {
    await ask();
    await userEvent.click(screen.getByRole('button', { name: 'Switch off instead' }));
    await waitFor(() => expect(handlers.onSwitchedOff).toHaveBeenCalledWith(expect.objectContaining({ dataAgentEnabled: false })));
    expect(updateOntology).toHaveBeenCalledWith('o-1', { dataAgentEnabled: false });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleteOntology).not.toHaveBeenCalled();
  });

  it.each([
    ['without ontologies:write', { canWrite: false }],
    ['when it is off already', { target: { ...ontology, dataAgentEnabled: false } }],
  ])('does not offer to switch it off %s', async (_name, options) => {
    await ask(options);
    expect(screen.queryByRole('button', { name: 'Switch off instead' })).not.toBeInTheDocument();
  });

  it('Escape cancels', async () => {
    await ask();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleteOntology).not.toHaveBeenCalled();
  });

  it('works on a phone', async () => {
    restore = mockViewportWidth(360);
    await ask();
    await userEvent.type(field(), ontology.name);
    expect(confirmButton()).toBeEnabled();
  });

  it('says why it was refused, and that the screen is out of date', async () => {
    vi.mocked(deleteOntology).mockRejectedValue(Object.assign(new Error('Conflict'), { status: 409, code: 'ONTOLOGY_BUILDING' }));
    await ask();
    await userEvent.type(field(), ontology.name);
    await userEvent.click(confirmButton());
    await waitFor(() => expect(handlers.onError).toHaveBeenCalledWith('A build of this ontology is running. You can delete it when the build ends.', true));
    expect(handlers.onStarted).not.toHaveBeenCalled();
  });
});
