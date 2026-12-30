/** The draft of "New semantic model" (#1340): the limit, saving, leaving, resuming, a draft that is gone, and a change from elsewhere. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { openedDraft } from '../../../../components/semantic-models/wizard/draftSession';
import { server } from '../../../mocks/server';
import {
  DRAFT_ID, click, draftStub, fail, findStep, ok, ref, renderRoutes, renderWizard, serveCatalog, stepGroup, type, type CatalogLog, type SeededDraft,
} from './fixtures';

vi.mock('../../../../components/semantic-models/runs/RunProgressView', () => ({ RunProgressView: () => <div data-testid="run-view" /> }));

const GONE = 'This draft no longer exists. It started a run, was deleted, or was not changed for 7 days.';
const nameField = () => screen.getByRole('textbox', { name: /model name/i });
const nextFromName = () => screen.getByRole('button', { name: /^Next: context$/ });
const wait = { timeout: 4000 };
const seed = (log: CatalogLog, id: string, over: SeededDraft = {}) => {
  const { parts = [], ...draft } = over;
  log.drafts.set(id, { draft: draftStub({ ...draft, id }), parts });
};
/** True when the browser would ask before closing the page. */
const asksBeforeClosing = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

afterEach(() => vi.restoreAllMocks());

describe('unfinished drafts', () => {
  async function opened(drafts: Record<string, SeededDraft>) {
    const log = serveCatalog();
    Object.entries(drafts).forEach(([id, over]) => seed(log, id, over));
    const view = renderRoutes({ draft: null });
    return { log, ...view };
  }

  it('offers the only one, and continues it at its step with everything', async () => {
    const { log, router } = await opened({ 'd-7': { name: 'Ventas', step: 'context', parts: [{ id: 'p', kind: 'text', title: '', text: 'Amounts are in cents.' }] } });
    const dialog = await screen.findByRole('dialog', { name: 'You have an unfinished model' });
    expect(dialog).toHaveTextContent('Ventas');
    expect(within(dialog).getByRole('button', { name: 'Continue your draft' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue your draft' }));
    await findStep('Context');
    expect(screen.getByRole('textbox', { name: 'Your notes' })).toHaveValue('Amounts are in cents.');
    expect(router.state.location.search).toBe('?draft=d-7');
    expect(log.made).toEqual([]);
  });

  it('lets the person pick among several', async () => {
    const { router } = await opened({ 'd-7': { name: 'Ventas', step: 'name' }, 'd-8': { name: '', step: 'name' } });
    const dialog = await screen.findByRole('dialog', { name: 'You have 2 unfinished models' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /Without a name/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue your draft' }));
    await findStep('Name');
    expect(router.state.location.search).toBe('?draft=d-8');
  });

  it('starts again with an empty "Name", keeping the old draft', async () => {
    const { log } = await opened({ 'd-7': { name: 'Ventas' } });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start again' }));
    await findStep('Name');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(nameField()).toHaveValue('');
    type('Model name *', 'Otra');
    fireEvent.click(nextFromName());
    await findStep('Context');
    expect([...log.drafts.keys()]).toEqual(['d-7', 'd-new-1']);
    expect(log.deleted).toEqual([]);
  });

  it('asks nothing when the address names the draft, as the link of a job does', async () => {
    const log = serveCatalog();
    seed(log, 'd-7', { name: 'Ventas', step: 'name' });
    const { router } = renderRoutes({ draft: null });
    await screen.findByRole('dialog');
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate('/semantic-models/new?draft=d-7'));
    await findStep('Name');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(nameField()).toHaveValue('Ventas');
  });

  describe('when the person already has as many as Knecta keeps', () => {
    const limit = () => fail(409, 'DRAFT_LIMIT', { maxDrafts: 10, oldest: { id: 'd-old', name: 'Compras', updatedAt: '2026-12-01T00:00:00Z' } });

    async function atLimit() {
      const log = serveCatalog();
      renderWizard({ draft: null });
      await findStep('Name');
      server.use(http.post('*/api/semantic-models/drafts', limit, { once: true }));
      type('Model name *', 'Ventas');
      fireEvent.click(nextFromName());
      return { log, dialog: await screen.findByRole('dialog', { name: 'You have 10 drafts' }) };
    }

    it('deletes the oldest after asking, then goes on', async () => {
      const { log, dialog } = await atLimit();
      expect(dialog).toHaveTextContent('The oldest is “Compras”');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete the oldest draft' }));
      await findStep('Context');
      expect(log.deleted).toEqual(['d-old']);
      expect(log.made).toEqual([{ name: 'Ventas', description: '', step: 'context' }]);
    });

    it('stays on "Name" and deletes nothing when refused', async () => {
      const { log, dialog } = await atLimit();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      stepGroup('Name');
      expect(nameField()).toHaveValue('Ventas');
      expect(log.deleted).toEqual([]);
      expect(log.made).toEqual([]);
    });
  });
});

describe('saving', () => {
  async function atName(over: SeededDraft = {}) {
    const log = serveCatalog();
    const view = renderRoutes({ draft: { name: 'Ventas', step: 'name', ...over } });
    await findStep('Name');
    return { log, ...view };
  }

  it('says that it saves, then that the draft is saved', async () => {
    const { log } = await atName();
    type('Model name *', 'Ventas 2');
    expect(screen.getByText('Saving the draft...')).toBeInTheDocument();
    expect(await screen.findByText(/Draft saved\. Knecta keeps it for 7 days/, {}, wait)).toBeInTheDocument();
    expect(log.saved).toEqual([{ name: 'Ventas 2' }]);
  });

  it('says that a save failed, keeps what was typed, and saves again on demand', async () => {
    const { log } = await atName();
    server.use(http.patch('*/api/semantic-models/drafts/:id', () => fail(500, undefined, undefined, 'The server is busy'), { once: true }));
    type('Model name *', 'Ventas 2');
    const alert = await screen.findByRole('alert', {}, wait);
    expect(alert).toHaveTextContent('Your last changes are not saved. The server is busy');
    expect(nameField()).toHaveValue('Ventas 2');
    expect(asksBeforeClosing()).toBe(true);
    fireEvent.click(within(alert).getByRole('button', { name: 'Save again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(log.saved).toEqual([{ name: 'Ventas 2' }]);
    expect(asksBeforeClosing()).toBe(false);
  });

  it('asks before the page is closed on an unsaved edit, and not once it is saved', async () => {
    await atName();
    expect(asksBeforeClosing()).toBe(false);
    type('Model name *', 'Ventas 2');
    expect(asksBeforeClosing()).toBe(true);
    await screen.findByText(/Draft saved/, {}, wait);
    expect(asksBeforeClosing()).toBe(false);
  });

  it('sends an edit still waiting when the person leaves for another page', async () => {
    const { log, router } = await atName();
    type('Model name *', 'Ventas 2');
    await act(() => router.navigate('/elsewhere'));
    await waitFor(() => expect(log.saved).toEqual([{ name: 'Ventas 2' }]));
    await waitFor(() => expect(openedDraft(DRAFT_ID)).toBeUndefined());
  });
});

describe('a draft that is gone', () => {
  it('says so when the address names it, and offers a new model', async () => {
    serveCatalog();
    const { router } = renderRoutes({ draft: null });
    await findStep('Name');
    await act(() => router.navigate('/semantic-models/new?draft=gone'));
    expect(await screen.findByText(GONE)).toBeInTheDocument();
    click('Start a new model');
    await findStep('Name');
    expect(router.state.location.search).toBe('');
    expect(screen.queryByText(GONE)).not.toBeInTheDocument();
  });

  it('says so when a save finds it gone, for instance started in another tab', async () => {
    const log = serveCatalog();
    renderWizard({ draft: { name: 'Ventas', step: 'name' } });
    await findStep('Name');
    log.drafts.clear();
    type('Model name *', 'Ventas 2');
    expect(await screen.findByRole('alert', {}, wait)).toHaveTextContent(GONE);
    expect(screen.getByRole('button', { name: 'Start a new model' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save again' })).not.toBeInTheDocument();
  });

  it('offers to try again when the draft cannot be read for another reason', async () => {
    serveCatalog();
    server.use(http.get('*/api/semantic-models/drafts/:id', () => fail(500), { once: true }));
    renderWizard();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await findStep('Tables');
  });
});

describe('two tabs on one draft', () => {
  it('reads what the other one saved when the draft is opened again, and never sends back what it did not change', async () => {
    const log = serveCatalog();
    const { router } = renderRoutes({ draft: { name: 'Ventas', step: 'name', selection: [ref('orders')], connectionIds: ['wh'] } });
    await findStep('Name');
    // The other tab chose another table
    log.drafts.get(DRAFT_ID)!.draft.selection = [ref('customers')];
    type('Model name *', 'Ventas 2');
    await screen.findByText(/Draft saved/, {}, wait);
    expect(log.saved).toEqual([{ name: 'Ventas 2' }]);
    expect(log.drafts.get(DRAFT_ID)!.draft.selection).toEqual([ref('customers')]);

    await act(() => router.navigate('/elsewhere'));
    await waitFor(() => expect(openedDraft(DRAFT_ID)).toBeUndefined());
    server.use(http.get('*/api/semantic-models/drafts/:id', () => ok(log.drafts.get(DRAFT_ID)!.draft)));
    await act(() => router.navigate(`/semantic-models/new?draft=${DRAFT_ID}`));
    await findStep('Name');
    expect(nameField()).toHaveValue('Ventas 2');
  });
});

describe('a draft with a connection that is not available any more (#1383)', () => {
  it('says so in place of the steps, and goes on without it only on request', async () => {
    const log = serveCatalog();
    renderWizard({ draft: { name: 'Ventas', step: 'tables', connectionIds: ['wh'], selection: [ref('orders')], unavailableConnections: 2 } });
    const alert = await screen.findByText('2 connections of this draft are not available');
    expect(alert.closest('[role="alert"]')).toHaveTextContent('Ask the owners to share them with you, or go on without them.');
    expect(screen.getByRole('button', { name: 'Next: tables' })).toBeDisabled();
    expect(log.saved).toEqual([]);
    click('Go on without them');
    await waitFor(() => expect(log.saved).toStrictEqual([{ connectionIds: ['wh'], selection: [ref('orders')], queryHistory: {} }]), wait);
    expect(screen.queryByText(/not available/)).not.toBeInTheDocument();
  });
});
