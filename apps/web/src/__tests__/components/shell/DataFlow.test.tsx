/** The path connection → semantic model → ontology → Data Agent on an ontology, a semantic model and a concept (#1509). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

const { permissions } = vi.hoisted(() => ({ permissions: new Set<string>() }));
vi.mock('../../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (p: string) => permissions.has(p), isAdmin: false }) }));

import { ConceptDataTab } from '../../../components/ontologies/business/ConceptDataTab';
import { ConceptDataPath } from '../../../components/ontologies/business/ConceptDataPath';
import { OntologyDataFlow, pickExample, type OntologyDataFlowProps } from '../../../components/ontologies/OntologyDataFlow';
import { SemanticModelFlow, tableUseText, useModelOntologies } from '../../../components/semantic-models/SemanticModelFlow';
import { DataFlow } from '../../../components/shell/DataFlow';
import { FLOW } from '../../../components/shell/flowText';
import type { ConceptDetail } from '../../../services/businessOntology';
import type { Ontology, SemanticModel, SemanticModelOntologies } from '../../../types';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';

const data = (body: unknown) => HttpResponse.json({ data: body });
const names = [FLOW.connection.name, FLOW.semanticModel.name, FLOW.ontology.name, FLOW.dataAgent.name];

/** The four steps of the flow as a screen reader gets them. */
const stepsOf = (scope: HTMLElement) => within(within(scope).getByRole('list', { name: 'From a connection to an answer' })).getAllByRole('listitem').filter((li) => li.parentElement?.getAttribute('aria-label') === 'From a connection to an answer');
const expectTheFour = (items: HTMLElement[], here: number) => {
  expect(items).toHaveLength(4);
  items.forEach((li, i) => {
    expect(li).toHaveTextContent(names[i]);
    if (i === here) expect(li).toHaveAttribute('aria-current', 'step');
    else expect(li).not.toHaveAttribute('aria-current');
  });
};

const concept = (name: string, extra: Partial<ConceptDetail> = {}): ConceptDetail => ({
  name, displayName: name, type: 'EntityType', version: 1, origin: 'seeded', reviewStatus: 'draft', domain: null, synonyms: [], calculated: false,
  document: { name, identify_by: ['id'], description: 'An agreement with a supplier.' },
  attributes: [{ key: 'a', name: 'id', kind: 'attribute', concepts: ['Id'], verbalizes: [], multiplicity: 'OneToOne', calculated: false, status: 'mapped' }],
  links: [{ key: 'l', name: 'held_by', kind: 'link', concepts: ['Supplier'], verbalizes: ['{Contract} is held by {Supplier}'], multiplicity: 'ManyToOne', calculated: false }],
  flags: [], rules: [], kindOf: [], subtypes: [], inherited: [], referencedBy: [], hasMapping: true, updatedAt: '2026-12-20T10:00:00Z',
  sources: [{ dataset: 'contracts', via: ['object'], known: true }],
  ...extra,
});
const row = (name: string, linkCount: number, status: string) => ({ name, displayName: name, linkCount, attributeCount: 1, degree: linkCount, status });

const link = {
  semanticModel: { id: 'm-1', name: 'Procurement', version: 3, canEdit: true },
  graph: 'current',
  sources: [
    { key: 's1', connectionName: 'Purchasing warehouse', dbType: 'postgresql', databaseName: 'purchasing' },
    { key: 's2', connectionName: 'Finance database', dbType: 'postgresql', databaseName: 'finance' },
  ],
  tables: [
    { name: 'contracts', kind: 'table', sourceKey: 's1', fieldCount: 18, inGraph: true },
    { name: 'invoices', kind: 'table', sourceKey: 's2', fieldCount: 9, inGraph: true },
  ],
  notInGraph: 0,
  truncated: false,
};

let rows = [row('Contract', 3, 'mapped')];
let linkAnswer: unknown = link;
let asked: string[] = [];

beforeEach(() => {
  localStorage.clear();
  permissions.clear();
  for (const p of ['ontologies:read', 'ontologies:write', 'semantic_models:read', 'connections:read', 'data_agent:read', 'data_agent:write']) permissions.add(p);
  rows = [row('Contract', 3, 'mapped')];
  linkAnswer = link;
  asked = [];
  server.use(
    http.get('*/api/ontologies/o-1/data-link', () => {
      asked.push('data-link');
      return data(linkAnswer);
    }),
    http.get('*/api/ontologies/o-1/business/concepts', () => data({ items: rows, total: rows.length, page: 1, pageSize: 100, totalPages: 1 })),
    http.get('*/api/ontologies/o-1/business/concepts/:name', ({ params }) => data(concept(String(params.name)))),
    http.get('*/api/data-agent/ontologies/o-1/starter-questions', () => data({ ontologyId: 'o-1', questions: [{ text: 'Which contracts end this quarter?', source: 'template' }] })),
  );
});

describe('DataFlow', () => {
  it('is an ordered list of the four parts with the current one, and drawn arrows', () => {
    render(<DataFlow size="strip" current="ontology" steps={{}} />);
    const list = screen.getByRole('list', { name: 'From a connection to an answer' });
    expect(list.tagName).toBe('OL');
    expectTheFour(within(list).getAllByRole('listitem'), 2);
    expect(within(list).getAllByTestId('flow-arrow')).toHaveLength(3);
    expect(list).not.toHaveTextContent(/[→↓]|->/);
  });
});

const ontology = { id: 'o-1', status: 'ready', semanticModelId: 'm-1', semanticModel: { name: 'Procurement', status: 'ready' }, dataAgentEnabled: true } as unknown as Ontology;
const flow = (over: Partial<OntologyDataFlowProps> = {}) => {
  const props: OntologyDataFlowProps = {
    ontology,
    counts: { concepts: 4, relationships: 3, domains: 1, withoutData: 0, total: 4, withData: 4 },
    canWrite: true,
    canConnect: true,
    reloadKey: '0',
    onConnectData: vi.fn(),
    onEditDefinition: vi.fn(),
    ...over,
  };
  render(<OntologyDataFlow {...props} />);
  return props;
};

describe('the flow on the ontology page', () => {
  it("shows the person's own names, the counts and a link for each change", async () => {
    flow();
    const section = await screen.findByTestId('ontology-data-flow');
    expect(await within(section).findByRole('heading', { name: 'How it fits together, with Contract as the example' })).toBeInTheDocument();
    await within(section).findByText('“Which contracts end this quarter?”');
    const items = stepsOf(section);
    expectTheFour(items, 2);
    await waitFor(() => expect(items[0]).toHaveTextContent('Purchasing warehouse'));
    expect(items[0]).toHaveTextContent('2 connections');
    expect(items[1]).toHaveTextContent('18 fields in Procurement');
    expect(items[1]).toHaveTextContent('2 tables from 2 connections');
    expect(items[2]).toHaveTextContent('“An agreement with a supplier.” Is held by Supplier.');
    expect(items[2]).toHaveTextContent('4 concepts, 4 with data');
    expect(items[3]).toHaveTextContent('Finds Contract, reads contracts');
    expect(items[3]).toHaveTextContent('On for this ontology');
    expect(within(section).getByRole('link', { name: 'Open the semantic model' })).toHaveAttribute('href', '/semantic-models/m-1');
    expect(within(section).getByRole('link', { name: 'Connect concepts to data' })).toHaveAttribute('href', '/ontologies/o-1/connect');
    expect(within(section).getByRole('link', { name: 'Ask a question' })).toHaveAttribute('href', '/agent');
    expect(within(section).getByRole('button', { name: 'Edit this ontology' })).toBeInTheDocument();
  });

  it('writes a change the person has no right to as text without a link', async () => {
    permissions.clear();
    permissions.add('ontologies:read');
    linkAnswer = { ...link, semanticModel: { ...link.semanticModel, canEdit: false } };
    flow({ canWrite: false, canConnect: false });
    const section = await screen.findByTestId('ontology-data-flow');
    await waitFor(() => expect(stepsOf(section)[1]).toHaveTextContent('2 tables'));
    for (const action of ['Edit this ontology', 'Open the semantic model', 'Connect concepts to data', 'Ask a question']) {
      expect(within(section).getByText(action)).toBeInTheDocument();
      expect(within(section).queryByRole('link', { name: action })).not.toBeInTheDocument();
      expect(within(section).queryByRole('button', { name: action })).not.toBeInTheDocument();
    }
    // Without `data_agent:read` the question is made from the concept.
    expect(await within(section).findByText('“What is a Contract?”')).toBeInTheDocument();
  });

  it('says "Not connected yet" with "Connect data" for an ontology without a semantic model, and asks for no data link', async () => {
    rows = [row('Contract', 3, 'none')];
    const user = userEvent.setup();
    const props = flow({ ontology: { ...ontology, semanticModelId: null, semanticModel: null } as unknown as Ontology });
    const section = await screen.findByTestId('ontology-data-flow');
    const items = stepsOf(section);
    for (const i of [0, 1]) expect(items[i]).toHaveTextContent('Not connected yet');
    await user.click(within(items[0]).getByRole('button', { name: 'Connect data' }));
    expect(props.onConnectData).toHaveBeenCalled();
    expect(within(section).queryByRole('link', { name: 'Open the semantic model' })).not.toBeInTheDocument();
    expect(asked).not.toContain('data-link');
  });

  it('names nothing of a semantic model the person has no access to', async () => {
    linkAnswer = { ...link, semanticModel: { hidden: true }, sources: [], tables: [{ name: 'contracts', kind: 'table', sourceKey: null, fieldCount: 18, inGraph: true }] };
    flow({ ontology: { ...ontology, semanticModelId: undefined, semanticModel: { hidden: true } } as unknown as Ontology });
    const section = await screen.findByTestId('ontology-data-flow');
    await within(section).findByRole('heading', { name: /with Contract/ });
    const items = stepsOf(section);
    for (const i of [0, 1]) expect(items[i]).toHaveTextContent('You have no access to it');
    expect(section).not.toHaveTextContent('Procurement');
    expect(section).not.toHaveTextContent('Purchasing warehouse');
    expect(within(section).queryByRole('link', { name: 'Open the semantic model' })).not.toBeInTheDocument();
  });

  it('says that the Data Agent is off for this ontology, and offers no question', async () => {
    flow({ ontology: { ...ontology, dataAgentEnabled: false } as Ontology });
    const section = await screen.findByTestId('ontology-data-flow');
    expect(stepsOf(section)[3]).toHaveTextContent('Off for this ontology');
    expect(within(section).queryByRole('link', { name: 'Ask a question' })).not.toBeInTheDocument();
  });

  it('has a title without an example when no concept has data', async () => {
    rows = [row('Contract', 3, 'none'), row('Supplier', 1, 'none')];
    flow();
    const section = await screen.findByTestId('ontology-data-flow');
    await waitFor(() => expect(stepsOf(section)[1]).toHaveTextContent('2 tables'));
    expect(within(section).getByRole('heading', { name: 'How it fits together' })).toBeInTheDocument();
    expect(section).not.toHaveTextContent('Finds');
  });

  it('is hidden and shown again, and remembers it', async () => {
    const user = userEvent.setup();
    flow();
    await user.click(await screen.findByRole('button', { name: 'Hide this' }));
    expect(screen.queryByTestId('ontology-data-flow')).not.toBeInTheDocument();
    expect(localStorage.getItem('knecta.dataFlow.test-user-id')).toBe('closed');
    await user.click(screen.getByRole('button', { name: 'Show how it fits together' }));
    expect(screen.getByTestId('ontology-data-flow')).toBeInTheDocument();
    expect(localStorage.getItem('knecta.dataFlow.test-user-id')).toBe('open');
  });

  it('picks a concept with data and a key, most relationships first, ties by name', async () => {
    rows = [row('Zeta', 2, 'mapped'), row('Beta', 2, 'partial'), row('Alpha', 9, 'none'), row('Gamma', 5, 'mapped')];
    server.use(
      http.get('*/api/ontologies/o-1/business/concepts/:name', ({ params }) =>
        data(concept(String(params.name), params.name === 'Gamma' ? { document: { name: 'Gamma' } } : {})),
      ),
    );
    expect((await pickExample('o-1'))?.name).toBe('Beta');
  });
});

const model = {
  id: 'm-1', name: 'Procurement', modelVersion: 3,
  sources: [
    { key: 's1', connectionId: 'c-1', connectionName: 'Purchasing warehouse', dbType: 'postgresql', databaseName: 'purchasing' },
    { key: 's2', connectionId: 'c-2', connectionName: 'Finance database', dbType: 'postgresql', databaseName: 'finance' },
  ],
} as unknown as SemanticModel;
const onModel = (id: string, name: string, over: Partial<SemanticModelOntologies['items'][number]> = {}) => ({
  id, name, status: 'ready' as const, graph: 'current' as const, canEdit: true, dataAgentEnabled: true, concepts: { total: 4, withData: 4 }, ...over,
});
const several: SemanticModelOntologies = {
  items: [onModel('o-1', 'Supplier management', { graph: 'out_of_date' }), onModel('o-2', 'Spend'), onModel('o-3', 'Audit', { graph: 'out_of_date', canEdit: false })],
  hidden: 2,
  tables: [
    { dataset: 'contracts', concepts: [{ ontologyId: 'o-1', name: 'Contract', displayName: 'Contract' }] },
    { dataset: 'invoices', concepts: [] },
  ],
};

describe('the flow on the semantic model page', () => {
  const Page = () => {
    const { ontologies, reload } = useModelOntologies('m-1', 0);
    return <SemanticModelFlow model={model} ontologies={ontologies} onChanged={() => void reload()} />;
  };

  it('lists the connections and ontologies and offers a rebuild only of an out-of-date one the person may edit', async () => {
    const user = userEvent.setup();
    const rebuilt: string[] = [];
    server.use(
      http.get('*/api/semantic-models/m-1/ontologies', () => data(several)),
      http.post('*/api/ontologies/:id/rebuild', ({ params }) => {
        rebuilt.push(String(params.id));
        return data({ id: params.id });
      }),
    );
    render(<Page />);
    expect(await screen.findByText(/5 ontologies use/)).toHaveTextContent('You cannot see 2 of them.');
    const section = screen.getByTestId('semantic-model-flow');
    const items = stepsOf(section);
    expectTheFour(items, 1);
    expect(within(items[0]).getByRole('link', { name: 'Finance database' })).toHaveAttribute('href', '/connections');
    expect(within(items[2]).getByRole('link', { name: 'Spend' })).toHaveAttribute('href', '/ontologies/o-2');
    expect(items[2]).toHaveTextContent('and 2 you cannot see');
    const rebuild = within(section).getAllByRole('button', { name: /^Rebuild/ });
    expect(rebuild.map((b) => b.textContent)).toEqual(['Rebuild Supplier management']);
    await user.click(rebuild[0]);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rebuild' }));
    expect(await screen.findByRole('link', { name: 'Follow it on its page' })).toHaveAttribute('href', '/ontologies/o-1');
    expect(rebuilt).toEqual(['o-1']);
  });

  it('says what each table gives data to, without claiming more than the person can see', () => {
    expect(tableUseText(several, 'contracts')).toBe('gives data to Contract');
    expect(tableUseText({ ...several, hidden: 0 }, 'invoices')).toBe('no concept uses it yet');
    expect(tableUseText(several, 'invoices')).toBe('no concept you can see uses it');
    expect(tableUseText({ items: [], hidden: 1, tables: [] }, 'invoices')).toBeNull();
    expect(tableUseText(null, 'invoices')).toBeNull();
  });
});

describe('the path of a concept', () => {
  const path = (detail: ConceptDetail, canWrite = true) => render(<ConceptDataPath ontologyId="o-1" detail={detail} semanticModelId="m-1" semanticModelName="Procurement" canWrite={canWrite} />);

  it('has one path for each table, through its own connection', async () => {
    path(concept('Contract', { sources: [{ dataset: 'contracts', via: ['object'], known: true }, { dataset: 'invoices', via: ['amount'], known: true }] }));
    const first = await screen.findByRole('list', { name: 'Path of the data in contracts' });
    const second = screen.getByRole('list', { name: 'Path of the data in invoices' });
    expect(await within(first).findByRole('link', { name: 'Purchasing warehouse' })).toHaveAttribute('href', '/connections');
    expect(within(second).getByRole('link', { name: 'Finance database' })).toBeInTheDocument();
    expect(within(first).getByRole('link', { name: 'contracts' })).toHaveAttribute('href', '/semantic-models/m-1/datasets?dataset=contracts');
    expect(within(first).getByRole('link', { name: 'Contract' })).toHaveAttribute('href', '/ontologies/o-1?concept=Contract');
    expect(first).toHaveTextContent('1 attribute, 1 with data');
    expect(first).toHaveTextContent('Table in Procurement');
    expect(first).toHaveTextContent('18 fields');
  });

  it('shows the way to connect a concept without data', () => {
    path(concept('Contract', { sources: [] }));
    expect(screen.getByRole('link', { name: 'Connect concepts to data' })).toHaveAttribute('href', '/ontologies/o-1/connect');
  });

  it('leads from a concept of an ontology without a model to "Connect data"', () => {
    const detail = concept('Contract', { sources: [] });
    render(<ConceptDataTab ontologyId="o-1" detail={detail} mapping={null} mappingError={null} valueTypes={{}} canWrite businessOnly />);
    expect(screen.getByRole('link', { name: 'Connect data' })).toHaveAttribute('href', '/ontologies/o-1?connect=data');
  });

  it('offers no way to a person who may not connect it', () => {
    path(concept('Contract', { sources: [] }), false);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('No table gives this concept its data yet.')).toBeInTheDocument();
  });

  it('names no model and no connection of a hidden model', async () => {
    linkAnswer = { ...link, semanticModel: { hidden: true }, sources: [], tables: [{ name: 'contracts', kind: 'table', sourceKey: null, fieldCount: 18, inGraph: true }] };
    path(concept('Contract'));
    expect(await screen.findByText('You have no access to it')).toBeInTheDocument();
    expect(screen.getByTestId('concept-data-path')).not.toHaveTextContent('Procurement');
    expect(screen.queryByRole('link', { name: 'contracts' })).not.toBeInTheDocument();
  });
});
