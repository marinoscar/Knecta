/** "Instructions for AI" (#1223): reading, editing, refusals and what follows a save. */
import { useState } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { AiInstructionsCard, type AiInstructionsCardProps } from '../../../components/semantic-models/overview/AiInstructionsCard';
import type { OntologyOutOfDate } from '../../../types';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';

const docWith = (ai_context?: unknown) => ({ version: '0.1.1', semantic_model: [{ name: 'm', datasets: [], ...(ai_context !== undefined && { ai_context }) }] });
const STORED = { instructions: 'Amounts are in USD.', examples: ['Sales by region?', 'Top products?'], synonyms: ['retail'] };
const ONTOLOGY: OntologyOutOfDate = { id: 'o-1', name: 'Sales graph', builtFromVersion: 6 };

let patches: { body: any; ifMatch: string | null }[] = [];
/** Answers each PATCH with the next of these; the last one repeats. */
function servePatch(...answers: { status?: number; body?: Record<string, unknown>; outOfDate?: OntologyOutOfDate[] | null }[]) {
  server.use(
    http.patch('*/api/semantic-models/m-1', async ({ request }) => {
      const body: any = await request.json();
      const ifMatch = request.headers.get('if-match');
      patches.push({ body, ifMatch });
      const a = answers[Math.min(patches.length, answers.length) - 1];
      if (a.status) return HttpResponse.json(a.body ?? {}, { status: a.status });
      return HttpResponse.json({
        data: { id: 'm-1', model: body.model, modelVersion: Number(ifMatch?.replace(/"/g, '')) + 1, ...(a.outOfDate !== null && { ontologiesOutOfDate: a.outOfDate ?? [] }) },
      });
    }),
  );
}

/** The card as the page holds it: a save or a reload gives it the new document and version. */
function Harness({ initial, reloaded, ...props }: { initial: Record<string, unknown>; reloaded?: Record<string, unknown> } & Partial<AiInstructionsCardProps>) {
  const [model, setModel] = useState({ document: initial, version: 7 });
  return (
    <AiInstructionsCard
      modelId="m-1"
      document={model.document}
      modelVersion={model.version}
      canWrite
      canWriteOntologies
      onSaved={(u) => setModel({ document: u.model as Record<string, unknown>, version: u.modelVersion })}
      onReload={() => setModel((m) => ({ document: reloaded ?? m.document, version: 9 }))}
      {...props}
    />
  );
}

const card = () => screen.getByRole('region', { name: 'Instructions for AI' });
const editButton = () => screen.getByRole('button', { name: 'Edit instructions for AI' });
const instructions = () => screen.getByRole('textbox', { name: 'Instructions' });
const examples = () => screen.getByRole('textbox', { name: 'Examples' });
const saveButton = () => screen.getByRole('button', { name: 'Save' });

async function editAndSave(text: string) {
  const user = userEvent.setup();
  await user.click(editButton());
  await user.clear(instructions());
  await user.type(instructions(), text);
  await user.click(saveButton());
  return user;
}

describe('AiInstructionsCard', () => {
  beforeEach(() => {
    patches = [];
  });

  it('shows the instructions and the examples as a list; a plain text as the instructions', () => {
    const { unmount } = render(<Harness initial={docWith(STORED)} />);
    expect(card()).toHaveTextContent('Amounts are in USD.');
    expect(within(card()).getAllByRole('listitem').map((li) => li.textContent)).toEqual(STORED.examples);
    expect(card()).not.toHaveTextContent('retail');
    unmount();
    render(<Harness initial={docWith('Plain rules.')} />);
    expect(within(card()).getByRole('heading', { name: 'Instructions' })).toBeInTheDocument();
    expect(card()).toHaveTextContent('Plain rules.');
    expect(within(card()).queryByRole('list')).not.toBeInTheDocument();
  });

  it('says that nothing is written, to a writer and to a reader; a reader has no Edit', () => {
    const { unmount } = render(<Harness initial={docWith()} />);
    expect(card()).toHaveTextContent('Nothing written yet. Write what holds for the whole model');
    expect(editButton()).toBeInTheDocument();
    unmount();
    render(<Harness initial={docWith()} canWrite={false} />);
    expect(card()).toHaveTextContent('Nothing is written for this model yet.');
    expect(within(card()).queryByRole('button')).not.toBeInTheDocument();
  });

  it('sends nothing while unchanged, then the whole document with If-Match, and moves the focus', async () => {
    servePatch({});
    const user = userEvent.setup();
    render(<Harness initial={docWith(STORED)} />);
    await user.click(editButton());
    await waitFor(() => expect(instructions()).toHaveFocus());
    expect(examples()).toHaveValue('Sales by region?\nTop products?');
    expect(card()).toHaveTextContent('19 characters, about 5 tokens');
    expect(card()).toHaveTextContent('Context guides how the model is generated; the Data Agent never reads it.');
    expect(saveButton()).toBeDisabled();
    // Only blank lines and spaces: the same when stored
    await user.type(instructions(), ' ');
    await user.type(examples(), '{Enter}{Enter}');
    expect(saveButton()).toBeDisabled();
    await user.type(examples(), 'Returns by month?');
    await user.click(saveButton());

    await waitFor(() => expect(editButton()).toHaveFocus());
    expect(patches).toEqual([{ ifMatch: '"7"', body: { model: docWith({ ...STORED, examples: [...STORED.examples, 'Returns by month?'] }) } }]);
    expect(card()).toHaveTextContent('Saved as version 8.');
    expect(within(card()).getAllByRole('listitem')).toHaveLength(3);
  });

  it('keeps the text on a stale version, reloads, warns about what changed meanwhile and saves on the new version', async () => {
    servePatch({ status: 409, body: { code: 'MODEL_VERSION_STALE', message: 'stale' } }, {});
    const theirs = { ...STORED, instructions: 'Amounts are in EUR.', examples: ['Their example?'] };
    render(<Harness initial={docWith(STORED)} reloaded={docWith(theirs)} />);
    const user = await editAndSave('My rules.');

    expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    expect(instructions()).toHaveValue('My rules.');
    await user.click(screen.getByRole('button', { name: 'Reload' }));

    expect(await screen.findByText('The stored instructions changed while you were editing')).toBeInTheDocument();
    expect(card()).toHaveTextContent('Amounts are in EUR.');
    expect(instructions()).toHaveValue('My rules.');
    await waitFor(() => expect(instructions()).toHaveFocus());
    // Examples were left alone: they take over what is stored, with no warning
    expect(examples()).toHaveValue('Their example?');
    expect(screen.queryByText('The stored examples changed while you were editing')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();

    await user.click(saveButton());
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({ ifMatch: '"9"', body: { model: docWith({ ...theirs, instructions: 'My rules.' }) } });
  });

  it('lists the problems of a refused document and keeps the text', async () => {
    servePatch({ status: 422, body: { code: 'OSSIE_SCHEMA_INVALID', message: 'Invalid', details: { problems: [{ pointer: '/semantic_model/0/ai_context', message: 'must be string' }] } } });
    render(<Harness initial={docWith(STORED)} />);
    await editAndSave('My rules.');
    expect(await screen.findByText('The model would not be valid with this change')).toBeInTheDocument();
    expect(screen.getByText('/semantic_model/0/ai_context: must be string')).toBeInTheDocument();
    expect(instructions()).toHaveValue('My rules.');
    expect(saveButton()).toBeEnabled();
  });

  it('shows another error and keeps the text', async () => {
    servePatch({ status: 400, body: { message: 'The model is being deleted' } });
    render(<Harness initial={docWith(STORED)} />);
    await editAndSave('My rules.');
    expect(await screen.findByRole('alert')).toHaveTextContent('The model is being deleted');
    expect(instructions()).toHaveValue('My rules.');
  });

  it('asks before Cancel throws changes away, and returns the focus to Edit', async () => {
    const user = userEvent.setup();
    render(<Harness initial={docWith(STORED)} />);
    await user.click(editButton());
    await user.type(instructions(), ' More.');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    let dialog = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(instructions()).toHaveValue('Amounts are in USD. More.');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    dialog = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    await user.click(within(dialog).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
    await waitFor(() => expect(editButton()).toHaveFocus());
    expect(card()).toHaveTextContent('Amounts are in USD.');

    // With nothing changed it closes at once
    await user.click(editButton());
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('names each out-of-date ontology after a save, and rebuilds one after asking', async () => {
    servePatch({ outOfDate: [ONTOLOGY, { id: 'o-2', name: 'Finance graph', builtFromVersion: null }] });
    const rebuilt: string[] = [];
    server.use(
      http.post('*/api/ontologies/:id/rebuild', ({ params }) => {
        rebuilt.push(String(params.id));
        return HttpResponse.json({ data: { id: params.id, status: 'creating' } }, { status: 202 });
      }),
    );
    render(<Harness initial={docWith(STORED)} />);
    const user = await editAndSave('My rules.');

    expect(await screen.findByText('Ontology "Sales graph" is out of date')).toBeInTheDocument();
    expect(card()).toHaveTextContent('It was built from version 6. Rebuild it so that the Data Agent uses the new instructions.');
    expect(screen.getByText('Ontology "Finance graph" is out of date')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Rebuild ontology' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Rebuild ontology graph?' });
    expect(rebuilt).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Rebuild' }));
    expect(await screen.findByText('Ontology "Sales graph" is being rebuilt')).toBeInTheDocument();
    expect(rebuilt).toEqual(['o-1']);

    // Editing and cancelling does not offer the started rebuild again
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(editButton());
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Ontology "Sales graph" is being rebuilt')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Rebuild ontology' })).toHaveLength(1);
    expect(card()).not.toHaveTextContent('Saved as version');
  });

  it('without ontologies:write says who can rebuild, with no button', async () => {
    servePatch({ outOfDate: [ONTOLOGY] });
    render(<Harness initial={docWith(STORED)} canWriteOntologies={false} />);
    await editAndSave('My rules.');
    expect(await screen.findByText('Ontology "Sales graph" is out of date')).toBeInTheDocument();
    expect(card()).toHaveTextContent('until someone who can change ontologies rebuilds it');
    expect(screen.queryByRole('button', { name: 'Rebuild ontology' })).not.toBeInTheDocument();
  });

  it('shows no notice when no ontology is out of date', async () => {
    servePatch({ outOfDate: [] });
    render(<Harness initial={docWith(STORED)} />);
    await editAndSave('My rules.');
    expect(await screen.findByText('Saved as version 8.')).toBeInTheDocument();
    expect(within(card()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says so when the API could not tell which ontologies are out of date', async () => {
    servePatch({ outOfDate: null });
    render(<Harness initial={docWith(STORED)} />);
    await editAndSave('My rules.');
    expect(await screen.findByText(/Knecta could not check which ontologies are out of date/)).toBeInTheDocument();
  });
});
