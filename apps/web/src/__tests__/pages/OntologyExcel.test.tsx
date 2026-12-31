/**
 * Excel export and import of an ontology (#1267): what differs from the
 * semantic model (components/excel/__tests__/excel.test.tsx covers the rest).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';
import { render } from '../utils/test-utils';
import { server } from '../mocks/server';
import { apiJobCodes, apiOntologyRowCodes, apiRefusalCodes } from '../utils/apiCodes';
import { AddedByDomain, ConceptReport, groupByConcept, isAllNew } from '../../components/excel/ConceptReport';
import { codeText, errorText, excelStepTitle, jobFailureText, ONTOLOGY_CODES, ONTOLOGY_STEPS, problemText, UNKNOWN_CODE, UNKNOWN_PROBLEM } from '../../components/excel/excelText';
import { ontologyExcelSubject } from '../../components/excel/excelSubject';
import { stepLine } from '../../components/shell/workInProgressText';
import type { ExcelJob, ExcelReport, ExcelRowChange } from '../../services/excelWorkbooks';
import OntologyDetailPage from '../../pages/OntologyDetailPage';
import { putPendingImport } from '../../components/ontologies/pendingImport';

vi.mock('cytoscape', () => import('../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../helpers/cytoscapeMock').then((m) => m.dagreModule()));
const permissions = new Set<string>();
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (p: string) => permissions.has(p), isAdmin: false }) }));

const data = (body: unknown, status = 200) => HttpResponse.json({ data: body }, { status });

const change = (over: Partial<ExcelRowChange>): ExcelRowChange => ({
  kind: 'attribute', key: 'Seller/start_date', change: 'added', fields: [], sheet: 'Attributes', row: 5, changedSince: false, concept: 'Sales representative', title: 'Sales representative › Start date', ...over,
});

const CHANGES: ExcelRowChange[] = [
  change({ kind: 'concept', key: 'Seller', change: 'renamed', fields: ['Concept', 'Description'], sheet: 'Concepts', row: 12, title: 'Sales representative', previousTitle: 'Salesperson' }),
  change({}),
  change({ kind: 'concept', key: 'Risk', sheet: 'Concepts', row: 20, concept: 'Supplier risk', title: 'Supplier risk' }),
  change({ kind: 'relationship', key: 'Supplier/delivers', sheet: 'Relationships', row: 3, concept: 'Supplier', title: 'Supplier › delivers Product', verb: 'delivers' }),
];

const report = (over: Partial<ExcelReport> = {}): ExcelReport => ({
  kind: 'ontology',
  mode: 'merge',
  valid: true,
  file: { name: 'adventure-works-ontology.xlsx', exportedAt: null, version: 3, sameSubject: true, rows: 141 },
  outdated: null,
  counts: {
    concept: { added: 1, changed: 0, renamed: 1, removed: 0, unchanged: 1 },
    attribute: { added: 1, changed: 0, renamed: 0, removed: 0, unchanged: 0 },
    relationship: { added: 1, changed: 0, renamed: 0, removed: 0, unchanged: 0 },
  },
  changes: CHANGES,
  changesTotal: CHANGES.length,
  problems: [{ severity: 'warning', code: 'ALREADY_CONNECTED', sheet: 'Relationships', row: 3, column: 'Data relationship', message: 'Change the data of this concept in Knecta.' }],
  problemsTotal: 1,
  ...over,
});

const job = (over: Partial<ExcelJob>): ExcelJob => ({
  jobId: 'j1',
  kind: 'check',
  progress: { kind: 'excel_check', status: 'completed', percent: 100, steps: [], startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), errorCode: null } as never,
  report: null,
  file: null,
  ...over,
});

const record = (concepts: number) => ({
  ontologyId: 'o-x', exists: concepts > 0, name: 'Adventure Works', description: null, specVersion: '0.3.0.dev0', version: concepts ? 3 : 0,
  counts: { concepts, entityTypes: concepts, valueTypes: 0, relationships: 0, mappings: 0 }, updatedAt: null,
});

const ontology = (status: string) => ({
  id: 'o-x', name: 'Adventure Works', description: null, semanticModelId: null, semanticModel: null, status, nodeCount: 0, relationshipCount: 0,
  errorMessage: null, dataAgentEnabled: true, createdByUserId: 'u', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
  sourceModelVersion: null, build: null, deletion: null,
});

function serve({ status = 'ready', concepts = 0, checked = report(), posted = [] as string[] } = {}) {
  server.use(
    http.get('*/api/ontologies/o-x', () => data(ontology(status))),
    http.get('*/api/ontologies/o-x/business', () => data(record(concepts))),
    http.get('*/api/ontologies/o-x/business/summary', () => data({ concepts, links: 0, status: { none: 0 } })),
    http.get('*/api/ontologies/o-x/business/excel/jobs/latest', () => HttpResponse.json({ code: 'EXCEL_JOB_NOT_FOUND', message: 'none' }, { status: 404 })),
    http.post('*/api/ontologies/o-x/business/excel/check', () => {
      posted.push('check');
      return data(job({}), 202);
    }),
    http.get('*/api/ontologies/o-x/business/excel/jobs/j1', () => data(job({ report: checked }))),
  );
  return posted;
}

function open() {
  return render(
    <Routes>
      <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
    </Routes>,
    { wrapperOptions: { route: '/ontologies/o-x' } },
  );
}

async function checkFile(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog');
  const input = dialog.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, new File(['x'], 'adventure-works-ontology.xlsx'));
  await user.click(within(dialog).getByRole('button', { name: 'Check the file' }));
  return dialog;
}

beforeEach(() => {
  permissions.clear();
  for (const p of ['ontologies:read', 'ontologies:write']) permissions.add(p);
});

describe('words of an ontology', () => {
  it('names each step', () => {
    const titles = ['read_content', 'write_workbook', 'store_file', 'read_file', 'check_rows', 'check_document', 'compare', 'save', 'update_graph'].map((k) => excelStepTitle(k, ONTOLOGY_STEPS));
    expect(titles).toEqual([
      'Read the ontology', 'Write the workbook', 'Keep it ready for you', 'Read the workbook', 'Check each row', 'Check the whole ontology', 'Compare with the ontology', 'Save the changes', 'Update the graph',
    ]);
    const mine = { type: 'x', id: 'j', subject: { kind: 'ontology', id: 'o', name: 'A' }, progress: { kind: 'excel_check', status: 'running', stepIndex: 1, stepCount: 1, steps: [{ key: 'compare' }] }, href: '/' };
    expect(stepLine(mine as never)).toBe('Compare with the ontology');
  });

  it('has a sentence for each code, and never says "semantic model"', () => {
    // The API's own lists; the last two come from the guards of a write, not from the Excel code
    const codes = [...apiJobCodes(), ...apiRefusalCodes('ontology'), 'ONTOLOGY_BUILDING', 'ONTOLOGY_DELETING'];
    for (const code of codes) {
      const text = codeText(code, ONTOLOGY_CODES);
      if (code !== 'internal') expect(text, code).not.toBe(UNKNOWN_CODE);
      expect(text).not.toMatch(/semantic model|The model/i);
      expect(errorText({ code }, ONTOLOGY_CODES)).toBe(text);
    }
    expect(jobFailureText({ errorCode: 'version_stale', steps: [] } as never, ONTOLOGY_CODES)).toContain('The ontology changed after the check');
    for (const code of apiOntologyRowCodes()) {
      expect(problemText({ code, message: '' }), code).not.toBe(UNKNOWN_PROBLEM);
    }
  });

  it('asks the ontology routes and leads to the version of the business layer', () => {
    const subject = ontologyExcelSubject('o1', 'A');
    expect(subject.routes).toMatchObject({ base: '/ontologies/o1/business/excel', template: '/ontologies/excel/template' });
    expect(subject.versionPath!(4)).toBe('/ontologies/o1/history/4');
  });
});

describe('preview grouped by concept', () => {
  it('reads a renamed concept with its new attribute as one group', () => {
    const groups = groupByConcept(CHANGES);
    expect(groups.map((g) => [g.concept, g.rows.length])).toEqual([['Sales representative', 2], ['Supplier risk', 0], ['Supplier', 1]]);
  });

  it('lists 500 of 3,000 changes and says so', () => {
    const many = Array.from({ length: 500 }, (_, i) => change({ key: `C${i % 100}/a${i}`, concept: `Concept ${i % 100}`, title: `Concept ${i % 100} › A ${i}`, row: i + 2 }));
    render(<ConceptReport changes={many} total={3000} />);
    expect(screen.getByText('Only the first 500 of 3,000 changes are listed. All of them are saved.')).toBeInTheDocument();
    expect(screen.getByText('· 3,000 changes')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(500);
  });
});

const zero = { added: 0, changed: 0, renamed: 0, removed: 0, unchanged: 0 };

/** A filled file on an ontology with no concept (mock 04). */
function allNew(over: Partial<ExcelReport> = {}): ExcelReport {
  const added = (kind: string, title: string, more: Partial<ExcelRowChange>) =>
    change({ kind, key: title, title, concept: kind === 'concept' ? title : '', change: 'added', ...more });
  const changes = [
    added('domain', 'Training', { description: 'Courses and who took them', sheet: 'Domains' }),
    added('domain', 'Incidents', { description: 'What went wrong and what was done', sheet: 'Domains' }),
    added('concept', 'Incident', { domain: 'Incidents', sheet: 'Concepts' }),
    added('concept', 'Injury', { domain: 'incidents', sheet: 'Concepts' }),
    added('concept', 'Loose end', { domain: null, sheet: 'Concepts' }),
  ];
  return report({
    file: { name: 'workplace-safety.xlsx', version: null, rows: 44 },
    counts: {
      domain: { ...zero, added: 2 },
      concept: { ...zero, added: 3 },
      attribute: { ...zero, added: 23 },
      relationship: { ...zero, added: 8 },
    },
    changes,
    changesTotal: changes.length,
    problems: [],
    problemsTotal: 0,
    ...over,
  });
}

describe('the preview of domains (#1293)', () => {
  it('puts the domain changes first, in a group of their own', () => {
    const domain = (over: Partial<ExcelRowChange>) => change({ kind: 'domain', concept: '', sheet: 'Domains', fields: [], ...over });
    const changes = [
      domain({ key: 'Selling', title: 'Selling', change: 'renamed', previousTitle: 'Sale', fields: ['Domain'] }),
      domain({ key: 'Field', title: 'Field', change: 'added' }),
      domain({ key: 'Stock', title: 'Stock', change: 'changed', fields: ['Description'] }),
      domain({ key: 'Old', title: 'Old', change: 'removed', row: null }),
      change({}),
    ];
    render(<ConceptReport changes={changes} total={5} />);
    const group = screen.getByRole('region', { name: 'Domains' });
    for (const text of ['Renamed, was “Sale”', 'New domain', 'Description changed', 'Removed domain']) {
      expect(within(group).getByText(text)).toBeInTheDocument();
    }
    expect(screen.getByText('· 1 concept, 5 changes')).toBeInTheDocument();
    expect(groupByConcept(changes).map((g) => g.concept)).toEqual(['Sales representative']);
  });

  it('lists two domains that become one without giving React the same key twice', () => {
    const merged = (previousTitle: string) =>
      change({ kind: 'domain', key: 'Commerce', title: 'Commerce', concept: '', change: 'renamed', previousKey: previousTitle, previousTitle, sheet: 'Domains', fields: ['Domain'] });
    const errors = vi.spyOn(console, 'error');
    render(<ConceptReport changes={[merged('Orders'), merged('Selling')]} total={2} />);
    expect(within(screen.getByRole('region', { name: 'Domains' })).getAllByRole('listitem')).toHaveLength(2);
    expect(errors.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([]);
    errors.mockRestore();
  });

  it('shows what will be added by domain on an ontology with no concept, with "Not now" and "Import everything"', async () => {
    serve({ checked: allNew() });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Start from Excel' }));
    const dialog = await checkFile(user);
    const totals = await within(dialog).findByRole('list', { name: 'Totals' });
    expect(within(totals).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['2Domains', '3Concepts', '23Attributes', '8Relationships']);
    const section = within(dialog).getByRole('region', { name: 'What will be added' });
    expect(within(section).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'IncidentsWhat went wrong and what was doneIncident, Injury',
      'TrainingCourses and who took themNo concepts yet',
      'UnassignedLoose end',
    ]);
    expect(dialog).toHaveTextContent(/Checked .* · 44 rows/);
    expect(within(dialog).getByText('The ontology is created and empty until you import.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Not now' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Import everything' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });

  it('says how many changes of a long report are not shown, with the totals of the counts', () => {
    render(<AddedByDomain report={allNew({ changesTotal: 3005 })} />);
    expect(screen.getByText('3,000 more changes are not shown here. All of them are saved.')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Totals' })).toHaveTextContent('23Attributes');
  });

  it('is not used once the ontology had a concept, or when something is not an addition', () => {
    expect(isAllNew(allNew())).toBe(true);
    expect(isAllNew(report())).toBe(false);
    const changed = allNew();
    changed.counts!.domain.changed = 1;
    expect(isAllNew(changed)).toBe(false);
  });
});

describe('the ontology page', () => {
  it('fills an empty ontology from a workbook without leaving the page', async () => {
    serve();
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Start from Excel' }));
    const dialog = await checkFile(user);
    expect(within(dialog).getByText('Import into Adventure Works')).toBeInTheDocument();
    expect(await within(dialog).findByText('· 3 concepts, 4 changes')).toBeInTheDocument();
    const seller = within(dialog).getByRole('region', { name: 'Sales representative' });
    expect(within(seller).getByText('Renamed, was “Salesperson”')).toBeInTheDocument();
    expect(within(seller).getByText('Attribute “Start date”')).toBeInTheDocument();
    expect(within(seller).getByText('Description')).toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: 'Supplier risk' })).toHaveTextContent('New concept');
    expect(within(dialog).getByText('delivers').tagName).toBe('STRONG');
    expect(dialog).toHaveTextContent('Supplier is connected to data already. Its data columns were not changed. Change them in Knecta.');
    expect(within(dialog).getByRole('link', { name: /Change them in Knecta: Supplier/ })).toHaveAttribute('href', '/ontologies/o-x?concept=Supplier');
    expect(within(dialog).getByText('Saved together, as one version.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Import 4 changes$/ })).toBeEnabled();
    expect(within(dialog).queryByText('Added', { selector: 'h6' })).not.toBeInTheDocument();
  });

  it('gives a viewer Export and no Import', async () => {
    permissions.delete('ontologies:write');
    serve({ concepts: 2 });
    open();
    expect(await screen.findByRole('button', { name: 'Export' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Import|Start from Excel|blank template/ })).not.toBeInTheDocument();
  });

  it('does not offer the import while the ontology is being built, and says why', async () => {
    serve({ status: 'creating' });
    open();
    expect(await screen.findByText('You can import when the build has ended.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Import business model|More)$/ })).not.toBeInTheDocument();
  });

  it('says why nothing is imported or exported while the ontology is deleted', async () => {
    serve({ status: 'deleting' });
    open();
    expect(await screen.findByText('Nothing can be imported or exported while it is being deleted.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^(Import|Export)/ })).not.toBeInTheDocument());
  });
});

describe('arriving from "New ontology" (#1295)', () => {
  const Address = () => <output data-testid="search">{useLocation().search}</output>;
  const at = (route: string) =>
    render(
      <>
        <Routes>
          <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
        </Routes>
        <Address />
      </>,
      { wrapperOptions: { route } },
    );
  const address = () => screen.getByTestId('search').textContent;

  it('shows the check of the workbook by itself; "Not now" leaves it empty and importable', async () => {
    serve({ checked: allNew() });
    const user = userEvent.setup();
    at('/ontologies/o-x?excel=j1');
    const dialog = await screen.findByRole('dialog', { name: 'Import into Adventure Works' });
    await user.click(await within(dialog).findByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(address()).toBe('');
    await user.click(await screen.findByRole('button', { name: 'Start from Excel' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Drop your workbook here');
  });

  it('shows the same check after a reload, while it runs and with its preview open', async () => {
    serve({ checked: allNew() });
    const running = job({ progress: { ...job({}).progress, status: 'running', percent: 20, finishedAt: null, canCancel: true } });
    server.use(http.get('*/api/ontologies/o-x/business/excel/jobs/j1', () => data(running)));
    const first = at('/ontologies/o-x?excel=j1');
    expect(await screen.findByRole('dialog', { name: 'Import into Adventure Works' })).toHaveTextContent('Checking your workbook');
    expect(address()).toBe('?excel=j1');
    first.unmount();

    server.use(http.get('*/api/ontologies/o-x/business/excel/jobs/j1', () => data(job({ report: allNew() }))));
    for (let reload = 0; reload < 2; reload += 1) {
      const view = at('/ontologies/o-x?excel=j1');
      const dialog = await screen.findByRole('dialog', { name: 'Import into Adventure Works' });
      expect(await within(dialog).findByRole('button', { name: 'Import everything' })).toBeEnabled();
      expect(address()).toBe('?excel=j1');
      view.unmount();
    }
  });

  it('checks a YAML file left by the dialog by itself, and not again', async () => {
    serve();
    const checked: string[] = [];
    server.use(
      http.get('*/api/ontologies/o-x/business/document/jobs/latest', () => HttpResponse.json({ code: 'EXCEL_JOB_NOT_FOUND', message: 'none' }, { status: 404 })),
      http.post('*/api/ontologies/o-x/business/document/check', async ({ request }) => {
        checked.push(await request.text());
        return data(job({ jobId: 'd1' }), 202);
      }),
      http.get('*/api/ontologies/o-x/business/document/jobs/d1', () => data(job({ jobId: 'd1', report: allNew() }))),
    );
    putPendingImport('o-x', new File(['name: Rig'], 'rig.yaml'));
    const view = at('/ontologies/o-x');
    const dialog = await screen.findByRole('dialog', { name: 'Import into Adventure Works' });
    expect(await within(dialog).findByRole('button', { name: 'Import everything' })).toBeEnabled();
    expect(checked).toHaveLength(1);
    expect(checked[0]).toMatch(/name="mode"\r\n\r\nmerge/);
    view.unmount();
    at('/ontologies/o-x');
    await screen.findByRole('button', { name: 'Start from Excel' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
