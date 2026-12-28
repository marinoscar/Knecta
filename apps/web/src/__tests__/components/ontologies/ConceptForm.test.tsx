/** The concept form (BF.4, #1231) against the compose routes, through the opener every screen uses. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { ConceptFormProvider, useConceptForm } from '../../../components/ontologies/business/conceptForm/ConceptFormProvider';
import { hiddenSentence } from '../../../components/ontologies/business/conceptForm/conceptFormModel';
import type { ConceptFormView } from '../../../services/businessOntology';

const supplier: ConceptFormView = {
  name: 'Supplier',
  displayName: 'Supplier',
  domain: 'Procurement',
  description: 'A company approved to sell to us.',
  synonyms: ['vendor', 'provider'],
  attributes: [
    { name: 'supplier_number', displayName: 'Supplier number', valueKind: 'text', description: 'Given at approval', identifier: true, mapped: true },
    { name: 'approved_on', displayName: 'Approved on', valueKind: 'date', description: null, identifier: false, mapped: false },
  ],
  relationships: [{ name: 'holds', verb: 'holds', concept: 'Contract', conceptDisplayName: 'Contract', description: null }],
  notShown: [],
  layerVersion: 7,
};
const CONCEPTS = [
  { name: 'Contract', displayName: 'Contract' },
  { name: 'RiskAssessment', displayName: 'Risk assessment' },
];

let writes: { method: string; path: string; ifMatch: string | null; body: any }[];
/** Answers of the next writes, in order; then a plain success. */
let answers: (() => Response)[];
let read: ConceptFormView;
let layerVersion: number;
let requests: string[];
const onSaved = vi.fn();
const onOpenYaml = vi.fn();

const refuse = (status: number, body: object) => () => HttpResponse.json(body, { status });
const stale = refuse(409, { code: 'CONFLICT', message: 'The business model changed since it was read', details: { reason: 'stale' } });
const problems = (...list: { path: string; message: string }[]) => refuse(422, { code: 'UNPROCESSABLE_ENTITY', message: 'Not valid', details: { problems: list } });

beforeEach(() => {
  writes = [];
  answers = [];
  read = supplier;
  layerVersion = 7;
  requests = [];
  onSaved.mockReset();
  onOpenYaml.mockReset();
  const write = async ({ request }: { request: Request }) => {
    const body = (await request.json()) as any;
    writes.push({ method: request.method, path: new URL(request.url).pathname.split('/business/')[1], ifMatch: request.headers.get('If-Match'), body });
    const answer = answers.shift();
    if (answer) return answer();
    const created = body.relationships.filter((r: any) => r.createIfMissing).map((r: any) => r.concept);
    return HttpResponse.json(
      { data: { ...supplier, displayName: body.displayName, name: body.displayName.replace(/ /g, ''), layerVersion: layerVersion + 1,
        relationships: body.relationships.map((r: any) => ({ name: 'r', verb: r.verb, concept: r.concept.replace(/ /g, ''), conceptDisplayName: r.concept, description: null })),
        createdConcepts: created.map((c: string) => c.replace(/ /g, '')) } },
      { status: request.method === 'POST' ? 201 : 200 },
    );
  };
  server.use(
    http.get('*/api/ontologies/:id/business/domains', () => HttpResponse.json({ data: { layerVersion, domains: [{ name: 'Finance', concepts: 1 }, { name: 'Procurement', concepts: 5 }], unassigned: 0 } })),
    http.get('*/api/ontologies/:id/business/concepts', ({ request }) => {
      const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
      const items = CONCEPTS.filter((c) => c.displayName.toLowerCase().includes(q));
      return HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 } });
    }),
    http.post('*/api/ontologies/:id/business/concepts/compose', write),
    http.put('*/api/ontologies/:id/business/concepts/:name/compose', write),
    http.get('*/api/ontologies/:id/business/concepts/:name/compose', () => HttpResponse.json({ data: read })),
  );
  server.events.removeAllListeners();
  server.events.on('request:start', ({ request }) => requests.push(`${request.method} ${new URL(request.url).pathname}`));
});

function Screen() {
  const { openNew, openEdit } = useConceptForm({ onSaved, onOpenYaml });
  return (
    <>
      <button onClick={openNew}>New concept</button>
      <button onClick={() => openEdit('Supplier', 'partial')}>Edit Supplier</button>
      <output data-testid="path">{useLocation().pathname}</output>
    </>
  );
}

async function open(button: string): Promise<{ user: UserEvent; form: HTMLElement }> {
  const user = userEvent.setup();
  render(
    <ConceptFormProvider ontologyId="onto-1">
      <Screen />
    </ConceptFormProvider>,
  );
  await user.click(screen.getByRole('button', { name: button }));
  const form = await screen.findByRole('dialog', { name: button });
  await within(form).findByRole('textbox', { name: 'Name' });
  return { user, form };
}
const nameField = (form: HTMLElement) => within(form).getByRole('textbox', { name: 'Name' });
const save = (user: UserEvent, form: HTMLElement) => user.click(within(form).getByRole('button', { name: 'Save concept' }));

describe('New concept', () => {
  it('creates a supplier with the keyboard only', async () => {
    const { user, form } = await open('New concept');
    expect(nameField(form)).toHaveFocus();
    await user.keyboard('Supplier{Tab}Proc');
    await user.keyboard('{Enter}'); // the domain found
    await user.tab();
    await user.keyboard('A company approved to sell to us.{Tab}vendor, provider, Vendor{Tab}');
    await user.keyboard('Supplier number{Tab}{Tab} '); // name, kind, identifier
    await user.tab(); // remove
    await user.tab(); // add attribute
    await user.keyboard('{Enter}');
    const names = () => within(form).getAllByRole('textbox', { name: 'Attribute name' });
    await waitFor(() => expect(names()[1]).toHaveFocus());
    await user.keyboard('Approved on{Tab}{Enter}');
    await screen.findByRole('option', { name: 'Date' });
    await user.keyboard('Date{Enter}');
    await user.tab(); // identifier
    await user.tab(); // remove
    await user.tab(); // add attribute
    await user.tab();
    expect(within(form).getByRole('textbox', { name: 'How they connect' })).toHaveFocus();
    await user.keyboard('holds{Tab}contr');
    await screen.findByRole('option', { name: 'Contract' });
    await user.keyboard('{Enter}');
    within(form).getByRole('button', { name: 'Save concept' }).focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      method: 'POST',
      path: 'concepts/compose',
      ifMatch: '"7"',
      body: {
        displayName: 'Supplier',
        domain: 'Procurement',
        description: 'A company approved to sell to us.',
        synonyms: ['vendor', 'provider'],
        attributes: [
          { displayName: 'Supplier number', valueKind: 'text', identifier: true },
          { displayName: 'Approved on', valueKind: 'date', identifier: false },
        ],
        relationships: [{ verb: 'holds', concept: 'Contract' }],
      },
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ created: true, another: false })));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  }, 20000);

  it.each([
    ['Text', 'text'],
    ['Whole number', 'integer'],
    ['Decimal', 'decimal'],
    ['Yes/No', 'boolean'],
    ['Date', 'date'],
    ['Date and time', 'datetime'],
  ])('sends the kind of value %s as %s', async (label, kind) => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Invoice');
    await user.type(within(form).getByRole('textbox', { name: 'Attribute name' }), 'Detail');
    await user.click(within(form).getByRole('combobox', { name: /^Kind of value of Detail/ }));
    await user.click(await screen.findByRole('option', { name: label }));
    await save(user, form);
    await waitFor(() => expect(writes[0]?.body.attributes).toEqual([{ displayName: 'Detail', valueKind: kind, identifier: false }]));
    expect(writes[0].body.relationships).toEqual([]);
  });

  it('offers Create only when no concept has the name, and says what was created too', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Supplier');
    await user.type(within(form).getByRole('textbox', { name: 'How they connect' }), 'works at');
    const picker = within(form).getByRole('combobox', { name: 'Connected concept' });
    await user.type(picker, 'contract');
    await screen.findByRole('option', { name: 'Contract' });
    expect(screen.queryByRole('option', { name: /^Create/ })).not.toBeInTheDocument();
    await user.clear(picker);
    await user.type(picker, 'Supplier');
    expect(await screen.findByText(/Save this concept first/)).toBeInTheDocument();
    await user.clear(picker);
    await user.type(picker, 'Contact person');
    await user.click(await screen.findByRole('option', { name: 'Create "Contact person"' }));
    expect(within(form).getByText('New concept, created with only its name')).toBeInTheDocument();
    await save(user, form);
    await waitFor(() => expect(writes[0]?.body.relationships).toEqual([{ verb: 'works at', concept: 'Contact person', createIfMissing: true }]));
    expect(await screen.findByText(/Supplier is saved\. Contact person was created too\./)).toBeInTheDocument();
  });

  it('takes a new domain that was typed and left', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Site');
    await user.type(within(form).getByRole('combobox', { name: 'Domain' }), 'Places');
    await user.tab();
    await save(user, form);
    await waitFor(() => expect(writes[0]?.body.domain).toBe('Places'));
  });

  it.each([
    ['Enter', (user: UserEvent) => user.keyboard('{Enter}')],
    ['the mouse', async (user: UserEvent) => user.click(await screen.findByRole('option', { name: 'Add “Places” as a new domain' }))],
  ])('takes a domain named after "New domain…" with %s', async (_how, take) => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Site');
    const domain = within(form).getByRole('combobox', { name: 'Domain' });
    await user.click(domain);
    await user.click(await screen.findByRole('option', { name: 'New domain…' }));
    expect(domain).toHaveValue('');
    await user.type(domain, 'Places');
    await take(user);
    expect(domain).toHaveValue('Places');
    await save(user, form);
    await waitFor(() => expect(writes[0]?.body.domain).toBe('Places'));
  });

  it('says what is missing at its field and sends nothing', async () => {
    const { user, form } = await open('New concept');
    await user.type(within(form).getByRole('textbox', { name: 'How they connect' }), 'holds');
    await user.type(within(form).getByRole('combobox', { name: 'Connected concept' }), 'Contr');
    await save(user, form);
    expect(within(form).getByText('Give the concept a name.')).toBeInTheDocument();
    expect(within(form).getByText('Choose a concept from the list.')).toBeInTheDocument();
    expect(within(form).getByRole('combobox', { name: 'Connected concept' })).toHaveValue('Contr');
    await waitFor(() => expect(nameField(form)).toHaveFocus());
    await user.keyboard('S');
    expect(within(form).queryByText('Give the concept a name.')).not.toBeInTheDocument();
    expect(writes).toHaveLength(0);
  });

  it('links the confirmation to the version in the history', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Supplier');
    await save(user, form);
    await user.click(await screen.findByRole('button', { name: 'See it in the history' }));
    expect(screen.getByTestId('path')).toHaveTextContent('/ontologies/onto-1/history/8');
  });

  it('"Save and add another" keeps the form open, empty, in the same domain, with the version of the save', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Supplier');
    await user.type(within(form).getByRole('combobox', { name: 'Domain' }), 'Procurement{Enter}');
    await user.click(within(form).getByRole('button', { name: 'Save and add another' }));
    expect(await within(form).findByText(/Supplier is saved/)).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'See it in the history' })).toBeInTheDocument();
    await waitFor(() => expect(nameField(form)).toHaveFocus());
    expect(nameField(form)).toHaveValue('');
    expect(within(form).getByRole('combobox', { name: 'Domain' })).toHaveValue('Procurement');
    await user.keyboard('Contract');
    await save(user, form);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].ifMatch).toBe('"8"');
    expect(writes[1].body).toMatchObject({ displayName: 'Contract', domain: 'Procurement' });
  });
});

describe('Edit a concept', () => {
  it('sends back what it read with the names, and never touches the mapping', async () => {
    const { user, form } = await open('Edit Supplier');
    expect(within(form).getByText('Partly mapped')).toBeInTheDocument();
    await user.type(within(form).getByRole('textbox', { name: 'Also called' }), ', contractor');
    await user.click(within(form).getByRole('button', { name: 'Remove Approved on' }));
    await save(user, form);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      method: 'PUT',
      path: 'concepts/Supplier/compose',
      ifMatch: '"7"',
      body: {
        displayName: 'Supplier',
        domain: 'Procurement',
        description: 'A company approved to sell to us.',
        synonyms: ['vendor', 'provider', 'contractor'],
        attributes: [{ name: 'supplier_number', displayName: 'Supplier number', valueKind: 'text', description: 'Given at approval', identifier: true }],
        relationships: [{ name: 'holds', verb: 'holds', concept: 'Contract', description: null }],
      },
    });
    expect(requests.filter((r) => r.includes('mapping'))).toEqual([]);
    expect(requests.filter((r) => !r.startsWith('GET'))).toEqual(['PUT /api/ontologies/onto-1/business/concepts/Supplier/compose']);
  });

  it('keeps a synonym with a comma whole while the text is not changed', async () => {
    read = { ...supplier, synonyms: ['vendor, approved', 'provider'] };
    const { user, form } = await open('Edit Supplier');
    await user.type(within(form).getByRole('textbox', { name: 'What does it mean?' }), ' More.');
    await save(user, form);
    await waitFor(() => expect(writes[0]?.body.synonyms).toEqual(['vendor, approved', 'provider']));
  });

  it('reports a rename', async () => {
    const { user, form } = await open('Edit Supplier');
    await user.clear(nameField(form));
    await user.type(nameField(form), 'Vendor');
    await save(user, form);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ created: false, renamedFrom: 'Supplier' })));
  });

  it('says what it does not show and opens the YAML tab', async () => {
    read = { ...supplier, notShown: ['rules', 'hierarchy', 'multi_role_relationships'] };
    const { user, form } = await open('Edit Supplier');
    expect(within(form).getByText(/rules, what it is a kind of and relationships between more than two concepts\. Saving keeps it as it is\./)).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Open the YAML tab' }));
    expect(onOpenYaml).toHaveBeenCalledWith('Supplier');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('mentions other names of attributes only in passing, and has words for a code it does not know', async () => {
    read = { ...supplier, notShown: ['attribute_synonyms'] };
    const { form } = await open('Edit Supplier');
    const remark = within(form).getByText(/Other names of attributes are not shown here/);
    expect(remark.closest('[role="alert"]')).toBeNull();
    expect(within(form).getByRole('button', { name: 'Open the YAML tab' })).toBeInTheDocument();
    expect(hiddenSentence(['rules', 'from_the_future'])?.text).toContain('rules and other details');
  });

  it('says that a removed attribute loses its link to data, and puts it back as it was', async () => {
    const { user, form } = await open('Edit Supplier');
    await user.click(within(form).getByRole('button', { name: 'Remove Supplier number' }));
    expect(within(form).getByText('Removed when you save: Supplier number. Links to data are removed with it.')).toBeInTheDocument();
    answers = [problems({ path: 'attributes', message: '"Supplier number" cannot be removed: it is how "Supplier" is found in the data.' })];
    await save(user, form);
    expect(await within(form).findByText(/is found in the data/)).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Put back' }));
    expect(within(form).queryByText(/is found in the data/)).not.toBeInTheDocument();
    await save(user, form);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].body.attributes).toContainEqual({ name: 'supplier_number', displayName: 'Supplier number', valueKind: 'text', description: 'Given at approval', identifier: true });
  });

  it('a save that changes nothing says so and links to no version', async () => {
    const { user, form } = await open('Edit Supplier');
    answers = [() => HttpResponse.json({ data: { ...supplier, createdConcepts: [] } })];
    await save(user, form);
    expect(await screen.findByText(/nothing changed, so there is no new version/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'See it in the history' })).not.toBeInTheDocument();
  });

  it('offers to try again when the concept cannot be read', async () => {
    server.use(http.get('*/api/ontologies/:id/business/concepts/:name/compose', () => HttpResponse.json({ message: 'Out of order' }, { status: 500 }), { once: true }));
    const user = userEvent.setup();
    render(
      <ConceptFormProvider ontologyId="onto-1">
        <Screen />
      </ConceptFormProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Edit Supplier' }));
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Supplier');
  });
});

describe('Nothing typed is lost', () => {
  it('409 on another concept: keeps the text and saves with the new version', async () => {
    const { user, form } = await open('Edit Supplier');
    await user.type(nameField(form), ' company');
    answers = [stale];
    read = { ...supplier, layerVersion: 12 };
    await save(user, form);
    expect(await within(form).findByText(/but not this concept/)).toBeInTheDocument();
    expect(nameField(form)).toHaveValue('Supplier company');
    await save(user, form);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].ifMatch).toBe('"12"');
    expect(writes[1].body.displayName).toBe('Supplier company');
  });

  it.each([
    ['Load the new state', 'Changed by Lucía'],
    ['Keep my text', 'A company approved to sell to us. Mine.'],
  ])('409 on this concept: "%s"', async (choice, expected) => {
    const { user, form } = await open('Edit Supplier');
    const meaning = within(form).getByRole('textbox', { name: 'What does it mean?' });
    await user.type(meaning, ' Mine.');
    answers = [stale];
    read = { ...supplier, description: 'Changed by Lucía', layerVersion: 12 };
    await save(user, form);
    expect(await within(form).findByText(/Someone else changed this concept/)).toBeInTheDocument();
    expect(meaning).toHaveValue('A company approved to sell to us. Mine.');
    expect(within(form).getByRole('button', { name: 'Save concept' })).toBeDisabled();
    await user.click(within(form).getByRole('button', { name: choice }));
    expect(within(form).getByRole('textbox', { name: 'What does it mean?' })).toHaveValue(expected);
    await save(user, form);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].ifMatch).toBe('"12"');
    expect(writes[1].body.description).toBe(expected);
  });

  it('409 on a new concept: reads the new version and keeps the text', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Supplier');
    answers = [stale];
    layerVersion = 9;
    await save(user, form);
    expect(await within(form).findByText(/The new state is loaded and what you typed is still here/)).toBeInTheDocument();
    expect(nameField(form)).toHaveValue('Supplier');
    await save(user, form);
    await waitFor(() => expect(writes[1]?.ifMatch).toBe('"9"'));
  });

  it('409 when the concept is gone: keeps the text to copy', async () => {
    const { user, form } = await open('Edit Supplier');
    await user.type(nameField(form), ' company');
    answers = [stale];
    server.use(http.get('*/api/ontologies/:id/business/concepts/:name/compose', () => HttpResponse.json({ message: 'Not found' }, { status: 404 })));
    await save(user, form);
    expect(await within(form).findByText(/renamed or deleted this concept/)).toBeInTheDocument();
    expect(nameField(form)).toHaveValue('Supplier company');
  });

  it('a name another concept has is said at the name', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Contract');
    answers = [problems({ path: 'displayName', message: 'The concept "Contract" exists already. Choose another name.' })];
    await save(user, form);
    await waitFor(() => expect(nameField(form)).toHaveAccessibleDescription('The concept "Contract" exists already. Choose another name.'));
  });

  it('422: each problem at its field, also after an empty row, and the rest above', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Supplier');
    // The first row stays empty and is not sent, so the API's row 0 is the second one here.
    await user.click(within(form).getByRole('button', { name: 'Add attribute' }));
    await user.type(within(form).getAllByRole('textbox', { name: 'Attribute name' })[1], 'Country');
    await user.type(within(form).getByRole('textbox', { name: 'How they connect' }), 'holds');
    await user.type(within(form).getByRole('combobox', { name: 'Connected concept' }), 'Contract');
    await user.click(await screen.findByRole('option', { name: 'Contract' }));
    answers = [
      problems(
        { path: 'attributes[0].displayName', message: 'Another attribute has this name' },
        { path: 'relationships[0].concept', message: 'There is no concept with this name' },
        { path: 'displayName', message: 'Use letters' },
        { path: '', message: 'The model has too many concepts' },
      ),
    ];
    await save(user, form);
    expect(await within(form).findByText('The model has too many concepts')).toBeInTheDocument();
    const [first, second] = within(form).getAllByRole('textbox', { name: 'Attribute name' });
    expect(second).toHaveAccessibleDescription('Another attribute has this name');
    expect(first).toBeValid();
    expect(nameField(form)).toHaveAccessibleDescription('Use letters');
    expect(within(form).getByRole('combobox', { name: 'Connected concept' })).toHaveAccessibleDescription('There is no concept with this name');
    expect(second).toHaveValue('Country');
  });

  it('a network failure keeps the text and says that nobody can tell', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Supplier');
    answers = [() => HttpResponse.error()];
    await save(user, form);
    expect(await within(form).findByText(/cannot tell whether the concept was saved/)).toBeInTheDocument();
    expect(nameField(form)).toHaveValue('Supplier');
    await save(user, form);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });
});

describe('Leaving', () => {
  it('asks when something was typed, on Escape too, and not otherwise', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Sup');
    await user.keyboard('{Escape}');
    const ask = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    await user.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard your changes?' })).not.toBeInTheDocument());
    expect(nameField(form)).toHaveValue('Sup');
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    await user.clear(nameField(form));
    await user.click(within(form).getByRole('button', { name: 'Close the concept form' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(writes).toHaveLength(0);
  });

  it('opens empty again after the changes were discarded', async () => {
    const { user, form } = await open('New concept');
    await user.type(nameField(form), 'Sup');
    await user.click(within(form).getByRole('button', { name: 'Close the concept form' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'New concept' }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('');
  });
});
