import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';

// CodeMirror measures text, which jsdom cannot: an editable textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { ConceptDrawer, type ConceptDrawerProps } from '../../../components/ontologies/business/ConceptDrawer';
import type { ConceptTab } from '../../../components/ontologies/business/conceptDetailModel';
import type { BusinessProblem, ConceptDetail } from '../../../services/businessOntology';
import { valueTypeDetails, wellDetail, wellMapping } from '../../fixtures/conceptDetail';

let stored: ConceptDetail;
let problems: BusinessProblem[];
let putResponse: () => Response;
let lastIfMatch: string | null;
let validateBodies: unknown[];

const ONTOLOGY_YAML = 'name: Upstream\nconcepts:\n  - name: Well\n';

beforeEach(() => {
  stored = { ...wellDetail };
  problems = [];
  lastIfMatch = null;
  validateBodies = [];
  putResponse = () => HttpResponse.json({ data: { concept: stored, warnings: [], layerVersion: 5, rewritten: [] } });
  server.use(
    http.get('*/api/ontologies/:id/business/concepts/:name/mapping', () => HttpResponse.json({ data: wellMapping })),
    http.get('*/api/ontologies/:id/business/concepts/:name', ({ params }) => {
      if (params.name === 'Well') return HttpResponse.json({ data: stored });
      const vt = valueTypeDetails[String(params.name)];
      return vt ? HttpResponse.json({ data: vt }) : HttpResponse.json({ message: 'Not found' }, { status: 404 });
    }),
    http.get('*/api/ontologies/:id/business/export', () =>
      new HttpResponse(ONTOLOGY_YAML, { headers: { 'Content-Type': 'application/yaml; charset=utf-8', 'Content-Disposition': 'attachment; filename="Upstream.ontology.yaml"' } }),
    ),
    http.post('*/api/ontologies/:id/business/validate', async ({ request }) => {
      validateBodies.push(await request.json());
      return HttpResponse.json({ data: { valid: !problems.some((p) => p.severity === 'error'), problems } });
    }),
    http.put('*/api/ontologies/:id/business/concepts/:name', ({ request }) => {
      lastIfMatch = request.headers.get('If-Match');
      return putResponse();
    }),
  );
});

function Harness(props: Partial<ConceptDrawerProps>) {
  const [tab, setTab] = useState<ConceptTab>('yaml');
  return <ConceptDrawer ontologyId="onto-1" conceptName="Well" tab={tab} onTabChange={setTab} onClose={() => undefined} canWrite {...props} />;
}

async function openYaml(props: Partial<ConceptDrawerProps> = {}) {
  const user = userEvent.setup();
  render(<Harness {...props} />);
  const drawer = await screen.findByTestId('concept-drawer');
  await within(drawer).findByTestId('concept-summary');
  return { user, drawer };
}

async function startEditing(props: Partial<ConceptDrawerProps> = {}) {
  const ctx = await openYaml(props);
  await ctx.user.click(within(ctx.drawer).getAllByRole('button', { name: 'Edit YAML' })[0]);
  await within(ctx.drawer).findByText('Editing YAML');
  return ctx;
}

const code = (drawer: HTMLElement) => within(drawer).getByTestId('code') as HTMLTextAreaElement;
const type = (drawer: HTMLElement, text: string) => fireEvent.change(code(drawer), { target: { value: text } });
const save = (drawer: HTMLElement) => within(drawer).getByRole('button', { name: 'Save' });

/** The concept with the role of belongs_to played by "Feild": line 6 below. */
const EDITED = `name: Well
type: EntityType
relationships:
  - name: belongs_to
    roles:
      - concept: Feild
    multiplicity: ManyToOne
`;

describe('The YAML tab (view)', () => {
  it('shows the concept, the whole ontology and the mapping, read-only, with Copy', async () => {
    const { user, drawer } = await openYaml();
    expect(code(drawer).value).toContain('name: Well');
    expect(code(drawer)).toHaveAttribute('readonly');
    expect(within(drawer).getByRole('button', { name: 'Copy' })).toBeEnabled();

    await user.click(within(drawer).getByRole('button', { name: 'Whole ontology' }));
    await waitFor(() => expect(code(drawer).value).toBe(ONTOLOGY_YAML));
    expect(within(drawer).getByText(/The whole ontology is read-only here/)).toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    await user.click(within(drawer).getByRole('button', { name: 'Its mapping' }));
    await waitFor(() => expect(code(drawer).value).toContain('concept: Well'));
    expect(code(drawer).value).toContain('well_master.uwi');
  });

  it('a Viewer can view and download, not edit', async () => {
    const { user, drawer } = await openYaml({ canWrite: false, onDownload: vi.fn() });
    expect(code(drawer).value).toContain('name: Well');
    expect(within(drawer).queryByRole('button', { name: 'Edit YAML' })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    await user.click(within(drawer).getAllByRole('button', { name: 'Download' })[0]);
    expect(await screen.findByRole('menuitem', { name: /Download as YAML/ })).toBeInTheDocument();
  });
});

describe('The YAML editor', () => {
  it('flags a syntax error on its line and disables Save', async () => {
    const { drawer } = await startEditing();
    type(drawer, 'name: Well\ntype: EntityType\nrelationships: [uwi\n');
    expect(within(drawer).getByText(/Unsaved changes · checked against the ontology spec as you type/)).toBeInTheDocument();
    const panel = await within(drawer).findByTestId('yaml-problems', {}, { timeout: 2000 });
    expect(panel).toHaveTextContent(/YAML syntax error/);
    expect(panel).toHaveTextContent(/line \d+/);
    expect(save(drawer)).toBeDisabled();
    // A syntax error never reaches the server.
    expect(validateBodies).toHaveLength(0);
  });

  it('maps a validator problem to its line, with the suggestion, and disables Save', async () => {
    problems = [
      {
        severity: 'error',
        code: 'unknown_reference',
        message: 'The role of "Well.belongs_to" is played by "Feild", which is not a declared or built-in concept.',
        suggestion: 'Field',
        path: '/concepts/3/relationships/0/roles/0/concept',
        document: 'ontology',
        concept: 'Well',
        conceptPath: '/relationships/0/roles/0/concept',
      },
    ];
    const { drawer } = await startEditing();
    type(drawer, EDITED);
    const panel = await within(drawer).findByTestId('yaml-problems', {}, { timeout: 2000 });
    expect(panel).toHaveTextContent('1 problem · line 6');
    expect(panel).toHaveTextContent('Did you mean Field?');
    expect(save(drawer)).toBeDisabled();
    expect(validateBodies[0]).toMatchObject({ originalName: 'Well', concept: { name: 'Well' } });
  });

  it('enables Save on a warning, and saves with If-Match', async () => {
    problems = [
      { severity: 'warning', code: 'bad_verbalization', message: 'The sentence does not name every role.', path: '/concepts/3/relationships/0', document: 'ontology', concept: 'Well', conceptPath: '/relationships/0' },
    ];
    const { user, drawer } = await startEditing();
    type(drawer, EDITED.replace('Feild', 'Field'));
    const panel = await within(drawer).findByTestId('yaml-problems', {}, { timeout: 2000 });
    expect(panel).toHaveTextContent('1 warning · line 4');
    expect(save(drawer)).toBeEnabled();
    await user.click(save(drawer));
    await waitFor(() => expect(lastIfMatch).toBe(`"${wellDetail.version}"`));
    expect(await screen.findByText('Saved Well.')).toBeInTheDocument();
    await waitFor(() => expect(within(drawer).queryByText('Editing YAML')).not.toBeInTheDocument());
  });

  it('on 409 offers Reload and "Keep my text"', async () => {
    const { user, drawer } = await startEditing();
    putResponse = () => HttpResponse.json({ message: 'The concept "Well" changed since it was read', details: { reason: 'stale', concept: 'Well', currentVersion: 9 } }, { status: 409 });
    type(drawer, EDITED.replace('Feild', 'Field'));
    await waitFor(() => expect(validateBodies.length).toBeGreaterThan(0), { timeout: 2000 });
    await user.click(save(drawer));
    expect(await within(drawer).findByText('Someone else changed this concept')).toBeInTheDocument();
    expect(save(drawer)).toBeDisabled();

    // Keep my text: the fresher version is fetched and the text stays.
    stored = { ...wellDetail, version: 9, document: { ...wellDetail.document, description: 'Changed by someone else' } };
    await user.click(within(drawer).getByRole('button', { name: 'Keep my text' }));
    await waitFor(() => expect(within(drawer).queryByText('Someone else changed this concept')).not.toBeInTheDocument());
    expect(code(drawer).value).toContain('concept: Field');
    putResponse = () => HttpResponse.json({ data: { concept: stored, warnings: [], layerVersion: 6, rewritten: [] } });
    await user.click(save(drawer));
    await waitFor(() => expect(lastIfMatch).toBe('"9"'));
  });

  it('Reload after a 409 replaces the text with the stored concept', async () => {
    const { user, drawer } = await startEditing();
    putResponse = () => HttpResponse.json({ message: 'stale', details: { reason: 'stale' } }, { status: 409 });
    type(drawer, EDITED.replace('Feild', 'Field'));
    await waitFor(() => expect(validateBodies.length).toBeGreaterThan(0), { timeout: 2000 });
    await user.click(save(drawer));
    await within(drawer).findByText('Someone else changed this concept');
    stored = { ...wellDetail, version: 10, document: { ...wellDetail.document, description: 'Changed by someone else' } };
    await user.click(within(drawer).getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(code(drawer).value).toContain('Changed by someone else'));
    expect(save(drawer)).toBeDisabled();
  });

  it('shows the server problems of a 422 on their lines', async () => {
    const { user, drawer } = await startEditing();
    putResponse = () =>
      HttpResponse.json(
        {
          message: 'The business model is not valid: 1 error',
          details: { problems: [{ severity: 'error', code: 'unknown_reference', message: '"Feild" is unknown.', path: '/concepts/3/relationships/0/roles/0/concept', document: 'ontology', concept: 'Well', conceptPath: '/relationships/0/roles/0/concept' }] },
        },
        { status: 422 },
      );
    type(drawer, EDITED);
    await waitFor(() => expect(validateBodies.length).toBeGreaterThan(0), { timeout: 2000 });
    await user.click(save(drawer));
    expect(await within(drawer).findByTestId('yaml-problems')).toHaveTextContent('1 problem · line 6');
  });

  it('reports the number of concepts a rename touched', async () => {
    const onConceptSaved = vi.fn();
    const { user, drawer } = await startEditing({ onConceptSaved });
    putResponse = () =>
      HttpResponse.json({ data: { concept: { ...wellDetail, name: 'Borehole', displayName: null }, warnings: [], layerVersion: 6, renamedFrom: 'Well', rewritten: ['Field', 'Rig'] } });
    type(drawer, EDITED.replace('name: Well', 'name: Borehole').replace('Feild', 'Field'));
    await waitFor(() => expect(validateBodies.length).toBeGreaterThan(0), { timeout: 2000 });
    await user.click(save(drawer));
    expect(await screen.findByText('Renamed Well to Borehole: 2 other concepts updated.')).toBeInTheDocument();
    expect(onConceptSaved).toHaveBeenCalledWith(expect.objectContaining({ renamedFrom: 'Well' }));
  });

  it('reports unsaved edits to the owner and clears them on Cancel', async () => {
    const onDirtyChange = vi.fn();
    const { user, drawer } = await startEditing({ onDirtyChange });
    type(drawer, EDITED);
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    await user.click(within(drawer).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    expect(within(drawer).queryByText('Editing YAML')).not.toBeInTheDocument();
  });
});

describe('Edit mapping', () => {
  it('opens the checked editor on the concept mapping from the Data tab and saves it', async () => {
    let putBody: unknown = null;
    server.use(
      http.put('*/api/ontologies/:id/business/concepts/:name/mapping', async ({ request }) => {
        putBody = await request.json();
        lastIfMatch = request.headers.get('If-Match');
        return HttpResponse.json({ data: { ...wellMapping, warnings: [], layerVersion: 6 } });
      }),
    );
    const user = userEvent.setup();
    function DataHarness() {
      const [tab, setTab] = useState<ConceptTab>('data');
      return <ConceptDrawer ontologyId="onto-1" conceptName="Well" tab={tab} onTabChange={setTab} onClose={() => undefined} canWrite />;
    }
    render(<DataHarness />);
    const drawer = await screen.findByTestId('concept-drawer');
    await user.click(await within(drawer).findByRole('button', { name: 'Edit mapping' }));
    expect(within(drawer).getByText('Editing the mapping')).toBeInTheDocument();
    expect(within(drawer).getByText('Saving changes the data mapping only. The business model is not touched.')).toBeInTheDocument();
    const editor = within(drawer).getByTestId('code') as HTMLTextAreaElement;
    expect(editor.value).toContain('concept: Well');
    fireEvent.change(editor, { target: { value: `${editor.value}# reviewed\n` } });
    await waitFor(() => expect(validateBodies[0]).toMatchObject({ conceptMapping: { concept: 'Well' } }), { timeout: 2000 });
    await user.click(within(drawer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putBody).toMatchObject({ concept: 'Well' }));
    expect(lastIfMatch).toBe(`"${wellMapping.version}"`);
    expect(await screen.findByText('Saved the mapping of Well.')).toBeInTheDocument();
  });
});
