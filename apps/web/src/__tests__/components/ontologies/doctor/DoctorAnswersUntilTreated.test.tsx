/**
 * The row "Data Agent, until treated" of a finding (OD.17): which findings
 * have it, and words that fit what the reader can know about the guard.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../mocks/server';
import { render } from '../../../utils/test-utils';
import OntologyDetailPage from '../../../../pages/OntologyDetailPage';
import { ConfirmProvider } from '../../../../ui';
import { answersText, namesNeededElement } from '../../../../components/ontologies/doctor/DoctorAnswersUntilTreated';
import type { DoctorFinding, DoctorRef } from '../../../../services/ontologyDoctor';
import { detail, finding, noAffects, overview, run } from './fixtures';

let denied: string[] = [];

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn(), useParams: () => ({ id: 'onto-1' }) };
});
vi.mock('../../../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (perm: string) => !denied.includes(perm) }),
}));
vi.mock('cytoscape', () => import('../../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

const ref = (key: string): DoctorRef => ({ kind: 'field', key, name: key });
const vq = { kind: 'verified_query', key: 'vq-1' } as const;

describe('namesNeededElement', () => {
  it.each<[string, Partial<DoctorFinding>]>([
    ['a column of a dataset', { subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt' } }],
    ['a field', { subject: { kind: 'field', key: 'orders.amt', dataset: 'orders', field: 'amt' } }],
    ['a table a dataset reads', { subject: { kind: 'table', key: 's.orders', dataset: 'orders' } }],
    ['a table listed with its datasets', { subject: { kind: 'table', key: 's.orders' }, evidence: { datasets: ['orders'] } }],
    ['a dataset', { subject: { kind: 'dataset', key: 'orders' } }],
    ['a relationship', { subject: { kind: 'relationship', key: 'o_to_c' } }],
    ['a metric', { subject: { kind: 'metric', key: 'Revenue' } }],
    ['a field a table affects', { subject: { kind: 'table', key: 's.orders' }, affects: { ...noAffects(), fields: [ref('orders.amt')] } }],
    ['a relationship a column affects', { subject: { kind: 'column', key: 's.orders.amt' }, affects: { ...noAffects(), relationships: [ref('o_to_c')] } }],
    ['a metric a table affects', { subject: { kind: 'table', key: 's.orders' }, affects: { ...noAffects(), metrics: [ref('Revenue')] } }],
  ])('is true for %s', (_name, over) => {
    expect(namesNeededElement(finding(over))).toBe(true);
  });

  it.each<[string, Partial<DoctorFinding>]>([
    ['a degraded finding', { severity: 'degraded' }],
    ['an inconclusive finding', { severity: 'inconclusive' }],
    ['an info finding', { severity: 'info' }],
    ['a verified query, whatever it affects', { subject: vq, affects: { ...noAffects(), fields: [ref('orders.amt')] } }],
    ['a concept, whatever it affects', { subject: { kind: 'concept', key: 'Order' }, affects: { ...noAffects(), metrics: [ref('Revenue')] } }],
    ['the whole ontology', { subject: { kind: 'ontology', key: 'ontology' } }],
    ['a table no dataset reads', { subject: { kind: 'table', key: 's.orders' } }],
  ])('is false for %s', (_name, over) => {
    expect(namesNeededElement(finding(over))).toBe(false);
  });
});

describe('answersText', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();
  const on = { enabled: true, maxAgeHours: 48 };

  it('uses a check-up up to the age limit and no older, as the guard does', () => {
    expect(answersText(on, hoursAgo(48), now)).toMatch(/is not answered/);
    expect(answersText(on, hoursAgo(48.1), now)).toMatch(/older than 48 hours, so the Data Agent does not use it/);
  });

  it('does not promise a refusal when the guard is off or unknown', () => {
    expect(answersText({ enabled: false, maxAgeHours: 48 }, hoursAgo(1), now)).toMatch(/does not check this now: .* may fail or give a wrong answer/);
    expect(answersText(null, hoursAgo(1), now)).toMatch(/^If an administrator has switched this check on .* Otherwise such a question may fail/);
  });
});

describe('on the finding page', () => {
  let settingsReads: number;
  const breaking = () =>
    detail({ code: 'column_removed', subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt', source: 'public.orders' } });
  let shown = breaking();

  const recent = () => overview({ latest: run({ finishedAt: new Date(Date.now() - 3_600_000).toISOString() }) });

  function guard(enabled: boolean) {
    server.use(
      http.get('*/api/system-settings', () => {
        settingsReads += 1;
        return HttpResponse.json({ data: { dataAgent: { guards: { sourceChanges: { enabled, maxAgeHours: 48 } } } } });
      }),
    );
  }

  beforeEach(() => {
    denied = [];
    settingsReads = 0;
    shown = breaking();
    server.use(
      http.get('*/api/ontologies/:id/doctor', () => HttpResponse.json({ data: recent() })),
      http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', () => HttpResponse.json({ data: shown })),
    );
    guard(true);
  });

  async function open(query = '') {
    render(
      <ConfirmProvider>
        <OntologyDetailPage />
      </ConfirmProvider>,
      { wrapperOptions: { route: `/ontologies/onto-1?section=doctor&finding=${shown.id}${query}` } },
    );
    await screen.findByRole('article', {}, { timeout: 5000 });
  }
  const row = () => document.querySelector<HTMLElement>('[data-impact="untilTreated"]');

  it('says the question is not answered while the guard is on', async () => {
    await open();
    await waitFor(() => expect(row()).not.toBeNull());
    expect(row()).toHaveTextContent('Data Agent, until treated');
    expect(row()).toHaveTextContent('A question that needs this is not answered');
    expect(within(row()!).queryByRole('link')).not.toBeInTheDocument();
  });

  it('says it is not checked while the guard is off, with a link to the switch', async () => {
    guard(false);
    await open();
    await waitFor(() => expect(row()).not.toBeNull());
    expect(row()).toHaveTextContent('The Data Agent does not check this now');
    expect(within(row()!).getByRole('link', { name: 'Open the settings' })).toHaveAttribute('href', '/admin/settings/ontology-doctor');
  });

  it('words it both ways for a reader without system_settings:read, and reads no settings', async () => {
    denied = ['system_settings:read'];
    await open();
    await waitFor(() => expect(row()).not.toBeNull());
    expect(row()).toHaveTextContent('If an administrator has switched this check on');
    expect(within(row()!).queryByRole('link')).not.toBeInTheDocument();
    expect(settingsReads).toBe(0);
  });

  it('words it both ways when the settings cannot be read', async () => {
    server.use(http.get('*/api/system-settings', () => HttpResponse.json({ message: 'No' }, { status: 500 })));
    await open();
    await waitFor(() => expect(row()).toHaveTextContent('If an administrator has switched this check on'));
  });

  it('has no row for a finding that does not break anything, and reads no settings', async () => {
    shown = detail({ code: 'column_type_changed', severity: 'degraded', subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt' } });
    await open();
    expect(row()).toBeNull();
    expect(settingsReads).toBe(0);
  });

  it('has no row for a finding of an earlier check-up, which the Data Agent does not follow', async () => {
    await open('&run=run-0');
    expect(row()).toBeNull();
    expect(settingsReads).toBe(0);
  });
});
