/** #648: verified queries of an ontology whose semantic model reads several connections. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import { render, mockUser } from '../../../__tests__/utils/test-utils';
import { VerifiedQueriesPanel } from '../VerifiedQueriesPanel';
import type { VerifiedQuery } from '../../../types';

const base: VerifiedQuery = {
  id: 'vq-1', ontologyId: 'ont-1', question: 'Invoices by region', sql: 'SELECT region FROM invoices', notes: null, sourceMessageId: null, createdByUserId: 'u1',
  status: 'active', lastValidatedAt: null, lastValidationError: null, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
};
const SOURCES = [
  { key: 'crm', connectionId: 'c-1', connectionName: 'Sales warehouse', dbType: 'postgresql', databaseName: 'crm' },
  { key: 'erp', connectionId: 'c-1', connectionName: 'Sales warehouse', dbType: 'postgresql', databaseName: 'erp' },
  { key: 'lake', connectionId: 'c-2', connectionName: 'Billing lake', dbType: 's3', databaseName: null },
];

let items: VerifiedQuery[];
let modelReads: number;
let sent: { method: string; body: unknown }[];
/** The answers to writes, in order; the last one repeats. */
let answers: Response[];

const refused = (code: string, sourceKeys: string[]) =>
  HttpResponse.json({ code, message: 'Refused by the server', details: { sourceKeys } }, { status: 422 });
const AMBIGUOUS = 'VERIFIED_QUERY_SOURCE_AMBIGUOUS';

beforeEach(() => {
  items = [base];
  modelReads = 0;
  sent = [];
  answers = [];
  const write = async ({ request }: { request: Request }) => {
    const text = await request.text();
    sent.push({ method: request.method, body: text ? JSON.parse(text) : null });
    return (answers.length > 1 ? answers.shift()! : answers[0]).clone() as never;
  };
  server.use(
    http.get('*/api/ontologies/:id/verified-queries', () => HttpResponse.json({ data: { items, total: items.length } })),
    http.get('*/api/semantic-models/:id', () => {
      modelReads += 1;
      return HttpResponse.json({ data: { id: 'sm-1', name: 'Model', sources: SOURCES } });
    }),
    http.post('*/api/ontologies/:id/verified-queries', write),
    http.patch('*/api/ontologies/:id/verified-queries/:qid', write),
    http.post('*/api/ontologies/:id/verified-queries/:qid/validate', write),
  );
});

function show(permissions = ['semantic_models:read']) {
  const onNotify = vi.fn();
  render(<VerifiedQueriesPanel ontologyId="ont-1" semanticModelId="sm-1" canWrite onNotify={onNotify} />, { wrapperOptions: { user: { ...mockUser, permissions } } });
  return { user: userEvent.setup(), onNotify };
}
const press = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => user.click((await screen.findAllByRole('button', { name }))[0]);

async function fillNew(user: ReturnType<typeof userEvent.setup>) {
  await press(user, /add verified query/i);
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText(/^question/i), 'Invoices');
  await user.type(within(dialog).getByLabelText(/^sql/i), 'SELECT 1');
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  return dialog;
}
async function choose(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, option: RegExp) {
  await user.click(within(dialog).getByRole('combobox', { name: /connection/i }));
  await user.click(await screen.findByRole('option', { name: option }));
}

describe('verified queries over one connection', () => {
  it('names no connection, offers no choice and reads no model', async () => {
    const { user } = show();
    answers = [HttpResponse.json({ data: base })];
    await press(user, /edit invoices/i);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', body: { question: base.question, sql: base.sql, notes: null } }]));
    expect(screen.queryByText(/^Connection:/)).not.toBeInTheDocument();
    expect(modelReads).toBe(0);
  });

  it('validates without a body', async () => {
    const { user, onNotify } = show();
    answers = [HttpResponse.json({ data: { validation: { ok: true, stage: 'dry_run', method: 'explain' }, item: base } })];
    await press(user, /validate invoices/i);
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith('The query passed the dry run', 'success'));
    expect(sent).toEqual([{ method: 'POST', body: null }]);
    expect(modelReads).toBe(0);
  });
});

describe('verified queries over several connections', () => {
  it('names the connections of SQL that reads more than one, and offers no choice', async () => {
    const { user } = show();
    answers = [refused('VERIFIED_QUERY_CROSS_SOURCE', ['crm', 'lake'])];
    const dialog = await fillNew(user);
    expect(await within(dialog).findByText(/several connections: Sales warehouse \(crm\) and Billing lake\. A verified query reads one connection/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/several connections/);
  });

  it('says the reason once, at the Connection field, which takes the focus', async () => {
    const { user } = show();
    answers = [refused(AMBIGUOUS, ['erp', 'lake'])];
    const dialog = await fillNew(user);
    const field = await within(dialog).findByRole('combobox', { name: /connection/i });
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAccessibleDescription(/does not tell which connection/);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getAllByText(/does not tell which connection/)).toHaveLength(1);
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();

    // Refused again: the focus comes back
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() => expect(field).toHaveFocus());

    // Answered: the reason goes
    await choose(user, dialog, /Billing lake/);
    expect(within(dialog).queryByText(/does not tell which connection/)).not.toBeInTheDocument();
    expect(field).not.toHaveAttribute('aria-invalid');
  });

  it('asks for the connection of ambiguous SQL by name, and sends the answer', async () => {
    const { user, onNotify } = show();
    answers = [refused(AMBIGUOUS, ['erp', 'lake']), HttpResponse.json({ data: { ...base, id: 'new', question: 'Invoices', sourceKey: 'lake' } }, { status: 201 })];
    const dialog = await fillNew(user);
    expect(await within(dialog).findByText(/does not tell which connection/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('combobox', { name: /connection/i }));
    await screen.findByRole('option', { name: /Billing lake/ });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a connection', 'Sales warehouse (erp)Database erp', 'Billing lake']);
    await user.click(screen.getByRole('option', { name: 'Billing lake' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith('Verified query saved', 'success'));
    expect(sent.map((s) => s.body)).toEqual([
      { question: 'Invoices', sql: 'SELECT 1', notes: null },
      { question: 'Invoices', sql: 'SELECT 1', notes: null, sourceKey: 'lake' },
    ]);
    expect((await screen.findAllByText('Connection: Billing lake')).length).toBeGreaterThan(0);
  });

  it('shows the stored connection, and an edit can change or clear it', async () => {
    items = [{ ...base, sourceKey: 'lake' }];
    const { user } = show();
    expect((await screen.findAllByText('Connection: Billing lake')).length).toBeGreaterThan(0);
    answers = [HttpResponse.json({ data: { ...base, sourceKey: 'crm' } }), HttpResponse.json({ data: { ...base, sourceKey: null } })];

    await press(user, /edit invoices/i);
    let dialog = await screen.findByRole('dialog');
    await choose(user, dialog, /\(crm\)/);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ sourceKey: 'crm' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await press(user, /edit invoices/i);
    dialog = await screen.findByRole('dialog');
    await choose(user, dialog, /Let the SQL tell/);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toMatchObject({ sourceKey: null });
    await waitFor(() => expect(screen.queryByText(/^Connection:/)).not.toBeInTheDocument());
  });

  it('sends the stored connection again with changed SQL, and not without', async () => {
    items = [{ ...base, sourceKey: 'lake' }];
    const { user } = show();
    answers = [HttpResponse.json({ data: { ...base, sourceKey: 'lake' } })];
    for (const text of ['', ' LIMIT 5']) {
      await press(user, /edit invoices/i);
      const dialog = await screen.findByRole('dialog');
      if (text) await user.type(within(dialog).getByLabelText(/^sql/i), text);
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
    expect(sent.map((s) => s.body)).toEqual([
      { question: base.question, sql: base.sql, notes: null },
      { question: base.question, sql: `${base.sql} LIMIT 5`, notes: null, sourceKey: 'lake' },
    ]);
  });

  it('drops a connection that the API refuses and offers the ones it names', async () => {
    items = [{ ...base, sourceKey: 'lake' }];
    const { user } = show();
    answers = [refused('VERIFIED_QUERY_SOURCE_INVALID', ['crm'])];
    await press(user, /edit invoices/i);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/does not hold the tables of the SQL/)).toBeInTheDocument();
    expect(within(dialog).getByRole('combobox', { name: /connection/i })).toHaveTextContent('Choose a connection');
    await choose(user, dialog, /\(crm\)/);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toMatchObject({ sourceKey: 'crm' });
  });

  it('asks for the connection when it validates, and checks on it', async () => {
    const { user, onNotify } = show();
    answers = [refused(AMBIGUOUS, ['crm', 'lake']), HttpResponse.json({ data: { validation: { ok: true, stage: 'dry_run', method: 'explain' }, item: { ...base, sourceKey: 'lake' } } })];
    await press(user, /validate invoices/i);
    const dialog = await screen.findByRole('dialog', { name: 'Choose the connection' });
    expect(within(dialog).getByRole('button', { name: 'Check on this connection' })).toBeDisabled();
    await choose(user, dialog, /Billing lake/);
    await user.click(within(dialog).getByRole('button', { name: 'Check on this connection' }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith('The query passed the dry run', 'success'));
    expect(sent.map((s) => s.body)).toEqual([null, { sourceKey: 'lake' }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('asks for the connection when it enables a query', async () => {
    items = [{ ...base, status: 'disabled' }];
    const { user } = show();
    answers = [refused(AMBIGUOUS, ['crm', 'lake']), HttpResponse.json({ data: { ...base, sourceKey: 'lake' } })];
    await press(user, /enable invoices/i);
    const dialog = await screen.findByRole('dialog', { name: 'Choose the connection' });
    await choose(user, dialog, /Billing lake/);
    await user.click(within(dialog).getByRole('button', { name: 'Check on this connection' }));
    await waitFor(() => expect(sent.map((s) => s.body)).toEqual([{ status: 'active' }, { status: 'active', sourceKey: 'lake' }]));
  });

  it('reads the list again after a check found several connections, which disabled the query', async () => {
    const { user, onNotify } = show();
    answers = [refused('VERIFIED_QUERY_CROSS_SOURCE', ['crm', 'lake'])];
    await screen.findAllByText('Active');
    items = [{ ...base, status: 'disabled', lastValidationError: 'reads several' }];
    await press(user, /validate invoices/i);
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith(expect.stringMatching(/several connections: Sales warehouse \(crm\) and Billing lake/), 'error'));
    expect((await screen.findAllByText('Disabled')).length).toBeGreaterThan(0);
  });

  it('shows the source keys to a reader who may not read the model', async () => {
    items = [{ ...base, sourceKey: 'lake' }];
    show([]);
    expect((await screen.findAllByText('Connection: lake')).length).toBeGreaterThan(0);
    expect(modelReads).toBe(0);
  });
});
