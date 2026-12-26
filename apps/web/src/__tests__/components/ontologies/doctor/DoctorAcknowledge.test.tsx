/** Acknowledging a finding, the "Acknowledged" group, the marks and the verdict (OD.11, #579). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../mocks/server';
import { formatDayMonth } from '../../../../ui/time';
import { setPreferredTimeZone } from '../../../../ui';
import type { DoctorFinding, DoctorRunSummary } from '../../../../services/ontologyDoctor';
import { finding, overview, run } from './fixtures';
import { openDoctor, serveDoctor, type DoctorApi } from './harness';

let denied: string[] = [];

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useParams: () => ({ id: 'onto-1' }) };
});
vi.mock('../../../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (perm: string) => !denied.includes(perm) }),
}));
vi.mock('cytoscape', () => import('../../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

const UNTIL = '2027-01-05T10:00:00Z';
const ack = { until: UNTIL, byUserId: 'u-1' };
const one = (id: string, over: Partial<DoctorFinding> = {}) =>
  finding({ id, fingerprint: `fp-${id}`, concepts: ['Customer'], subject: { kind: 'table', key: `public.${id}`, source: `public.${id}` }, ...over });

let api: DoctorApi;
beforeEach(() => {
  denied = [];
  api = serveDoctor();
  api.findings['run-1'] = [one('a')];
});

const article = () => screen.findByRole('article');
const snoozeButton = () => screen.queryByRole('button', { name: 'Acknowledge and snooze' });
const removeButton = () => screen.queryByRole('button', { name: 'Remove acknowledgement' });

describe('"until" in the display zone', () => {
  beforeEach(() => {
    // 07:00 on Dec 27 in Auckland, still Dec 26 in UTC.
    vi.useFakeTimers({ now: new Date('2026-12-26T18:00:00Z'), toFake: ['Date'] });
    setPreferredTimeZone('Pacific/Auckland');
  });
  afterEach(() => {
    // Unmounted first, so no mounted time follows the zone back outside act().
    cleanup();
    setPreferredTimeZone(null);
    vi.useRealTimers();
  });

  it('takes the day of that zone, in the chip and in the sentence', async () => {
    // Dec 28, 01:00 in Auckland; Dec 27, 12:00 in UTC.
    api.findings['run-1'] = [one('a', { acknowledged: { ...ack, until: '2026-12-27T12:00:00Z' } })];
    openDoctor('finding=a');
    await article();
    expect(screen.getByText('Acknowledged until Dec 28')).toBeInTheDocument();
    expect(screen.getByText('tomorrow 01:00').closest('p')).toHaveTextContent('It does not count in the verdict until tomorrow 01:00.');
  });
});

describe('Acknowledge a finding', () => {
  async function ask() {
    const view = openDoctor('finding=a');
    await article();
    await view.user.click(snoozeButton()!);
    return { ...view, dialog: await screen.findByRole('dialog') };
  }

  it('offers 1, 7, 14 and 30 days, 7 chosen', async () => {
    const { dialog } = await ask();
    expect(within(dialog).getAllByRole('radio').map((r) => r.closest('label')!.textContent)).toEqual(['1 day', '7 days', '14 days', '30 days']);
    expect(within(dialog).getByRole('radio', { name: '7 days' })).toBeChecked();
    expect(dialog).toHaveTextContent('This does not treat it.');
    expect(api.writes).toEqual([]);
  });

  it.each([1, 7, 14, 30])('sends %i days for this fingerprint and shows the result', async (days) => {
    const { user, dialog } = await ask();
    if (days !== 7) await user.click(within(dialog).getByRole('radio', { name: days === 1 ? '1 day' : `${days} days` }));
    const reads = api.overviewReads;
    await user.click(within(dialog).getByRole('button', { name: 'Acknowledge' }));
    expect(await screen.findByRole('button', { name: 'Remove acknowledgement' })).toBeInTheDocument();
    expect(api.writes).toEqual([{ method: 'PUT', path: '/api/ontologies/onto-1/doctor/acknowledgements/fp-a', body: JSON.stringify({ days }) }]);
    expect(screen.getByText(`Acknowledged until ${formatDayMonth(UNTIL)}`)).toBeInTheDocument();
    expect(screen.getByText(days === 1 ? 'Acknowledged for 1 day' : `Acknowledged for ${days} days`)).toBeInTheDocument();
    // The verdict and the badge are read again.
    await waitFor(() => expect(api.overviewReads).toBeGreaterThan(reads));
  });

  it('sends nothing when cancelled, and starts at 7 again', async () => {
    const { user, dialog } = await ask();
    await user.click(within(dialog).getByRole('radio', { name: '30 days' }));
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.writes).toEqual([]);
    await user.click(snoozeButton()!);
    expect(within(await screen.findByRole('dialog')).getByRole('radio', { name: '7 days' })).toBeChecked();
  });

  it.each([
    [404, 'x', 'The latest check-up no longer lists this finding.'],
    [500, 'Saving broke', 'Saving broke'],
  ])('says why it failed (%i) and stays unacknowledged', async (status, message, shown) => {
    server.use(http.put('*/api/ontologies/:id/doctor/acknowledgements/:fingerprint', () => HttpResponse.json({ message }, { status })));
    const { user, dialog } = await ask();
    await user.click(within(dialog).getByRole('button', { name: 'Acknowledge' }));
    expect(await screen.findByText(shown)).toBeInTheDocument();
    await waitFor(() => expect(snoozeButton()).toBeEnabled());
    expect(screen.queryByText(/^Acknowledged until/)).not.toBeInTheDocument();
  });

  it('removes an acknowledgement', async () => {
    api.findings['run-1'] = [one('a', { acknowledged: ack })];
    const { user } = openDoctor('finding=a');
    await article();
    expect(screen.getByText(`Acknowledged until ${formatDayMonth(UNTIL)}`)).toBeInTheDocument();
    await user.click(removeButton()!);
    expect(await screen.findByRole('button', { name: 'Acknowledge and snooze' })).toBeInTheDocument();
    expect(api.writes).toEqual([{ method: 'DELETE', path: '/api/ontologies/onto-1/doctor/acknowledgements/fp-a', body: '' }]);
    expect(screen.queryByText(/^Acknowledged until/)).not.toBeInTheDocument();
    expect(screen.getByText('The finding counts again')).toBeInTheDocument();
  });

  it('keeps the acknowledgement when removing fails', async () => {
    api.findings['run-1'] = [one('a', { acknowledged: ack })];
    server.use(http.delete('*/api/ontologies/:id/doctor/acknowledgements/:fingerprint', () => HttpResponse.json({ message: 'Removing broke' }, { status: 500 })));
    const { user } = openDoctor('finding=a');
    await article();
    await user.click(removeButton()!);
    expect(await screen.findByText('Removing broke')).toBeInTheDocument();
    expect(removeButton()).toBeEnabled();
  });

  it.each([null, ack])('shows neither button without ontologies:write (acknowledged: %j)', async (acknowledged) => {
    denied = ['ontologies:write'];
    api.findings['run-1'] = [one('a', { acknowledged })];
    openDoctor('finding=a');
    await article();
    expect(snoozeButton()).not.toBeInTheDocument();
    expect(removeButton()).not.toBeInTheDocument();
  });

  it('offers none on a finding that another explains, and keeps the removal of an acknowledged one', async () => {
    api.findings['run-1'] = [one('a', { causedBy: 'fp-root' })];
    const first = openDoctor('finding=a');
    await article();
    expect(snoozeButton()).not.toBeInTheDocument();
    first.unmount();
    api.findings['run-1'] = [one('a', { causedBy: 'fp-root', acknowledged: ack })];
    openDoctor('finding=a');
    await article();
    expect(removeButton()).toBeInTheDocument();
  });

  it('offers it when ?run= names the latest check-up', async () => {
    openDoctor('finding=a&run=run-1');
    await article();
    expect(snoozeButton()).toBeInTheDocument();
  });
});

describe('Marks', () => {
  it('shows "New" only on a new finding', async () => {
    api.findings['run-1'] = [one('a', { isNew: true }), one('b', { isNew: false }), one('c')];
    openDoctor();
    await screen.findByRole('region', { name: 'Customer' });
    const marked = screen.getAllByRole('article').map((a) => !!within(a).queryByText('New'));
    expect(marked).toEqual([true, false, false]);
  });

  it('links a carried finding to the full examination it came from', async () => {
    api.findings['run-1'] = [one('a', { carriedFromRunId: 'full-1', carriedFromCheckedAt: '2026-12-10T02:00:00Z' })];
    openDoctor('finding=a');
    await article();
    expect(screen.getByRole('link', { name: `full examination on ${formatDayMonth('2026-12-10T02:00:00Z')}` })).toHaveAttribute('href', '/ontologies/onto-1?section=doctor&run=full-1');
    expect(screen.queryByText('New')).not.toBeInTheDocument();
  });
});

describe('The "Acknowledged" group', () => {
  const group = () => screen.findByRole('region', { name: 'Acknowledged' });
  const mainTitles = () => screen.getAllByRole('article').filter((a) => !a.closest('section[aria-label="Acknowledged"]')).map((a) => a.getAttribute('aria-label'));

  it('is last, closed, and its findings are not in the main list', async () => {
    api.findings['run-1'] = [one('a'), one('b', { acknowledged: ack })];
    const { user } = openDoctor();
    const acknowledged = await group();
    const toggle = within(acknowledged).getByRole('button', { name: 'Acknowledged · 1' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(mainTitles()).toEqual(['Table public.a was removed']);
    expect(within(acknowledged).queryByRole('article')).not.toBeInTheDocument();
    expect(api.listReads.some((r) => r.params.has('acknowledged'))).toBe(false);
    await user.click(toggle);
    expect(await within(acknowledged).findByRole('article', { name: 'Table public.b was removed' })).toHaveTextContent(`Acknowledged until ${formatDayMonth(UNTIL)}`);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(api.listReads.at(-1)!.params.get('acknowledged')).toBe('true');
    expect(mainTitles()).toEqual(['Table public.a was removed']);
    await user.click(toggle);
    expect(within(acknowledged).queryByRole('article')).not.toBeInTheDocument();
  });

  it('is absent without an acknowledged finding', async () => {
    openDoctor();
    await screen.findByRole('region', { name: 'Customer' });
    expect(screen.queryByRole('region', { name: 'Acknowledged' })).not.toBeInTheDocument();
  });

  it('follows the severity filter', async () => {
    api.findings['run-1'] = [one('a'), one('b', { acknowledged: ack }), one('c', { severity: 'degraded', acknowledged: ack })];
    const { user } = openDoctor('severity=degraded');
    const toggle = within(await group()).getByRole('button', { name: 'Acknowledged · 1' });
    expect(screen.getByText('No open findings')).toBeInTheDocument();
    await user.click(toggle);
    expect(await screen.findByRole('article', { name: 'Table public.c was removed' })).toBeInTheDocument();
    expect(api.listReads.at(-1)!.params.getAll('severity')).toEqual(['degraded']);
  });

  it('over several pages, loses and repeats none', async () => {
    // 130 findings, 70 of them acknowledged, mixed so that every page holds both.
    const all = Array.from({ length: 130 }, (_, i) => one(`t${i}`, { acknowledged: i % 13 < 7 ? ack : null }));
    api.findings['run-1'] = all;
    const titles = (acknowledged: boolean) => all.filter((f) => !!f.acknowledged === acknowledged).map((f) => `Table ${f.subject.key} was removed`);
    expect(titles(true)).toHaveLength(70);
    const { user } = openDoctor();
    const acknowledged = await group();
    expect(within(acknowledged).getByRole('button', { name: 'Acknowledged · 70' })).toBeInTheDocument();
    expect(screen.getByText('50 of 130 findings, acknowledged ones included')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('100 of 130 findings, acknowledged ones included');
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument());
    expect(mainTitles()).toEqual(titles(false));
    expect(within(acknowledged).getByRole('button', { name: 'Acknowledged · 70' })).toBeInTheDocument();

    await user.click(within(acknowledged).getByRole('button', { name: 'Acknowledged · 70' }));
    await within(acknowledged).findByText('50 of 70 findings');
    await user.click(within(acknowledged).getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(within(acknowledged).getAllByRole('article')).toHaveLength(70));
    expect(within(acknowledged).getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(titles(true));
    expect(api.listReads.filter((r) => r.params.get('acknowledged') === 'true').map((r) => r.params.get('page'))).toEqual(['1', '2']);
  }, 90_000);

  it('does not claim "no findings" while a first page holds acknowledged ones only', async () => {
    api.findings['run-1'] = [...Array.from({ length: 50 }, (_, i) => one(`k${i}`, { acknowledged: ack })), one('open')];
    const { user } = openDoctor();
    expect(await screen.findByText('50 of 51 findings, acknowledged ones included')).toBeInTheDocument();
    expect(screen.queryByText(/No open findings|No findings/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('article', { name: 'Table public.open was removed' })).toBeInTheDocument();
  }, 30_000);
});

describe('Verdict with acknowledgements', () => {
  const none = { breaking: 0, degraded: 0, inconclusive: 0, info: 0 };
  type Layer = DoctorRunSummary['layers'][number];
  const layer = (name: Layer['layer'], status: Layer['status'], over: Partial<Layer> = {}): Layer => ({ layer: name, status, checked: 3, openFindings: none, ...over });
  const allFine = [layer('warehouse', 'ok'), layer('semantic_model', 'ok'), layer('business_ontology', 'ok'), layer('verified_queries', 'ok')];
  const withWarehouse = (w: Layer) => [w, ...allFine.slice(1)];

  async function verdictOf(over: Partial<DoctorRunSummary>, findings: DoctorFinding[]) {
    const latest = run({ counts: none, affectedConcepts: 0, verdict: 'healthy', layers: allFine, ...over });
    api.overview = overview({ latest });
    api.findings['run-1'] = findings;
    openDoctor();
    return screen.findByRole('region', { name: 'Verdict' });
  }

  it('says "No open problems" when acknowledged findings are all that remain', async () => {
    const card = await verdictOf({ layers: withWarehouse(layer('warehouse', 'issues')) }, [one('a', { acknowledged: ack })]);
    expect(within(card).getByRole('heading', { name: 'No open problems' })).toBeInTheDocument();
    expect(card).toHaveTextContent('Acknowledged findings are still there.');
    expect(await screen.findByText('No open findings')).toBeInTheDocument();
    expect(screen.queryByText(/found nothing to report/)).not.toBeInTheDocument();
  });

  it.each([
    ['info', 'healthy', 'No open problems'],
    ['inconclusive', 'needs_attention', '1 check could not finish'],
  ] as const)('remembers an acknowledged problem beside an open %s finding of the same layer', async (severity, verdict, title) => {
    const counts = { ...none, [severity]: 1 };
    const card = await verdictOf({ verdict, counts, layers: withWarehouse(layer('warehouse', 'issues', { openFindings: counts })) }, [
      one('a', { severity: 'breaking', acknowledged: ack }),
      one('b', { severity }),
    ]);
    expect(within(card).getByRole('heading', { name: title })).toBeInTheDocument();
    expect(card).not.toHaveTextContent('No problems found');
  });

  it('says "No problems found" when an info finding is all there is', async () => {
    const counts = { ...none, info: 1 };
    const card = await verdictOf({ counts, layers: withWarehouse(layer('warehouse', 'ok', { openFindings: counts })) }, [one('a', { severity: 'info' })]);
    expect(within(card).getByRole('heading', { name: 'No problems found' })).toBeInTheDocument();
  });

  it('says "No problems found" when nothing was found', async () => {
    const card = await verdictOf({}, []);
    expect(within(card).getByRole('heading', { name: 'No problems found' })).toBeInTheDocument();
    expect(card).not.toHaveTextContent('Acknowledged');
  });

  it('keeps the problem title while an open problem remains beside an acknowledged one', async () => {
    const card = await verdictOf(
      { verdict: 'needs_attention', counts: { ...none, degraded: 1 }, layers: withWarehouse(layer('warehouse', 'issues', { openFindings: { ...none, degraded: 1 } })) },
      [one('a', { severity: 'degraded' }), one('b', { acknowledged: ack })],
    );
    expect(card).toHaveTextContent('1 problem found');
    expect(card).not.toHaveTextContent('No open problem');
  });

  it.each([
    ['a layer with a gap note', layer('warehouse', 'issues', { notes: ['types_not_compared:2'] })],
    ['a skipped layer', layer('warehouse', 'skipped', { checked: 0 })],
    ['an inconclusive layer', layer('warehouse', 'inconclusive', { notes: ['schemas_not_listed:1'] })],
  ])('claims no health when the API says needs_attention for %s beside acknowledged findings', async (_, warehouse) => {
    const card = await verdictOf({ verdict: 'needs_attention', layers: withWarehouse(warehouse) }, [one('a', { acknowledged: ack })]);
    expect(within(card).getByRole('heading', { name: 'Some things could not be checked' })).toBeInTheDocument();
    expect(card).toHaveTextContent('not reported as healthy');
    expect(card).not.toHaveTextContent(/No problems found|No open problems|Everything that was examined agrees/);
    expect(within(card).queryByText('Healthy')).not.toBeInTheDocument();
  });

  /**
   * The only finding of an unchecked layer (the connection could not be opened) is acknowledged: the
   * API keeps `needs_attention`, because what could not be checked is unknown.
   */
  const unchecked = () =>
    verdictOf({ verdict: 'needs_attention', layers: withWarehouse(layer('warehouse', 'inconclusive', { checked: 0 })) }, [
      one('a', { code: 'connection_unavailable', severity: 'inconclusive', acknowledged: ack, subject: { kind: 'ontology', key: 'ontology' } }),
    ]);

  it('shows that layer as not fully checked', async () => {
    await unchecked();
    expect(screen.getByRole('region', { name: 'What was examined' })).toHaveTextContent('Not fully checked');
  });

  it('does not say "Healthy" while a layer was not examined', async () => {
    const card = await unchecked();
    expect(within(card).queryByText('Healthy')).not.toBeInTheDocument();
  });

  it('says that something could not be checked', async () => {
    const card = await unchecked();
    expect(within(card).getByRole('heading', { name: 'Some things could not be checked' })).toBeInTheDocument();
    expect(card).not.toHaveTextContent('No open problems');
  });
});
