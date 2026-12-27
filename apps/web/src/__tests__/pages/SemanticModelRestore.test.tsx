// Restoring from the pages of a semantic model's history (#1175): nothing is
// written before the person confirmed a preview.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RestorableHistory, modelHistoryPaths } from '../../components/history';
import { SemanticModelElementHistoryPage, SemanticModelVersionPage } from '../../pages/SemanticModelHistoryPages';
import type { HistorySubject } from '../../services/changeHistory';
import { ConfirmProvider, setPreferredTimeZone } from '../../ui';
import { historyPage, historyVersion } from '../helpers/history';
import { historyElement, historyTimeline, metricState, timelineEntry, versionDetail } from '../helpers/historyElements';
import { QUERIES, SALES, elementPreview, impact, restoreChange, wholePreview } from '../helpers/historyRestore';
import { server } from '../mocks/server';
import { mockUser, render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';

const M = '/semantic-models/m-1';
const READ = ['semantic_models:read'];
const WRITE = [...READ, 'semantic_models:write'];
const ALL = [...WRITE, 'ontologies:read', 'ontologies:write'];

interface Sent {
  path: string;
  body: { dryRun?: boolean; reason?: string };
  ifMatch: string | null;
}
let sent: Sent[];
type Answer = object | { status: number; json: object };
/** Every restore request, in order; the last answer of a list repeats. */
function restores({ dry, done = {} }: { dry: Answer[]; done?: Answer }) {
  let previews = 0;
  server.use(
    http.post('*/api/*/restore', async ({ request }) => {
      const body = (await request.json()) as Sent['body'];
      sent.push({ path: new URL(request.url).pathname.replace(/^\/api/, ''), body, ifMatch: request.headers.get('If-Match') });
      const answer = body.dryRun ? dry[Math.min(previews++, dry.length - 1)] : done;
      return 'status' in answer && 'json' in answer ? HttpResponse.json(answer.json as object, { status: answer.status as number }) : HttpResponse.json({ data: answer });
    }),
  );
}
const STALE = { status: 409, json: { code: 'MODEL_VERSION_STALE', message: 'The semantic model changed', details: { modelVersion: 49 } } };
const written = () => sent.filter((s) => s.body.dryRun !== true);

/** The History tab, whose page reads the model again after a restore. */
function Tab({ subject = { layer: 'model', id: 'm-1' }, permissions }: { subject?: HistorySubject; permissions: string[] }) {
  const [current, setCurrent] = useState(48);
  return (
    <RestorableHistory
      subject={subject}
      paths={modelHistoryPaths('m-1')}
      currentVersion={current}
      canWrite={permissions.includes('semantic_models:write')}
      canWriteOntologies={permissions.includes('ontologies:write')}
      onRestored={setCurrent}
    />
  );
}
const show = (route: string, permissions: string[], tab?: HistorySubject) =>
  render(
    <ConfirmProvider>
      <Routes>
        <Route path="/semantic-models/:id/history/elements/:lineageId" element={<SemanticModelElementHistoryPage />} />
        <Route path="/semantic-models/:id/history/:version" element={<SemanticModelVersionPage />} />
        <Route path="/semantic-models/:id/history" element={<Tab subject={tab} permissions={permissions} />} />
      </Routes>
    </ConfirmProvider>,
    { wrapperOptions: { route, user: { ...mockUser, permissions } } },
  );

const V44 = historyVersion({ version: 44, actor: { id: 'u-andres', displayName: 'Andrés Morales' } });
let restoreViewport: (() => void) | undefined;
beforeEach(() => {
  sent = [];
  act(() => setPreferredTimeZone('America/Mexico_City'));
  restoreViewport = mockViewportWidth(1280);
  const list = () => HttpResponse.json({ data: historyPage([historyVersion({ current: true }), historyVersion({ version: 47, action: 'imported' }), historyVersion({ version: 46, marks: ['before_import'] }), historyVersion({ version: 45 })]) });
  server.use(
    http.get(`*/api${M}`, () => HttpResponse.json({ data: { id: 'm-1', name: 'Sales and customers' } })),
    http.get('*/api/*/history', list),
    http.get('*/api/*/history/authors', () => HttpResponse.json({ data: { items: [] } })),
    http.get(`*/api${M}/history/44`, () => HttpResponse.json({ data: versionDetail([historyElement()], { ...V44, previousVersion: 43 }) })),
    http.get(`*/api${M}/history/48`, () => HttpResponse.json({ data: versionDetail([historyElement()], { current: true, restorableWhole: false }) })),
    http.get(`*/api${M}/history/elements/l-net`, () =>
      HttpResponse.json({ data: historyTimeline([timelineEntry(), timelineEntry({ version: 45, change: 'removed', after: null }), timelineEntry({ version: 44, after: metricState('SUM(orders.net_amount)') })]) }),
    ),
  );
});
afterEach(() => {
  restoreViewport?.();
  act(() => setPreferredTimeZone(null));
});

const openFromTimeline = async (user: ReturnType<typeof userEvent.setup>, permissions = ALL) => {
  show(`${M}/history/elements/l-net`, permissions);
  await user.click(await screen.findByRole('button', { name: 'Restore this one, version 44' }));
  return screen.findByRole('dialog', { name: 'Restore metric net_revenue' });
};

describe('restoring one element', () => {
  it('previews first, then restores exactly what was previewed, with the reason', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview({ impact: impact({ verifiedQueries: QUERIES, ontologiesOutOfDate: [SALES] }) })], done: { version: 49, element: { lineageId: 'l-net', kind: 'metric', key: 'net_revenue' }, impact: impact() } });
    const dialog = await openFromTimeline(user);
    expect(await within(dialog).findByRole('figure', { name: 'Formula' })).toHaveTextContent('−Removed: SUM(orders.total_amount - orders.discount)+Added: SUM(orders.net_amount)');
    expect(dialog).toHaveTextContent(/From version 44 · Javier Castillo · .*UTC\).*Nothing has changed yet\./);
    expect(within(dialog).getByRole('list', { name: 'What else it touches' })).toHaveTextContent(/A restore does not change or check them.*Ontology "Sales" needs a rebuild/);
    expect(sent).toEqual([{ path: `${M}/history/44/elements/l-net/restore`, body: { dryRun: true }, ifMatch: '"48"' }]);

    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), ' Finance uses this one ');
    expect(written()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Restore as version 49' }));
    const notice = await screen.findByRole('region', { name: 'Restored' });
    expect(notice).toHaveTextContent('Metric net_revenue restored as version 49');
    expect(notice).toHaveTextContent('Version 48 stays in the history.');
    expect(notice).toHaveFocus();
    expect(written()).toEqual([{ path: `${M}/history/44/elements/l-net/restore`, body: { dryRun: false, reason: 'Finance uses this one' }, ifMatch: '"48"' }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('writes nothing when the person cancels', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview()] });
    const dialog = await openFromTimeline(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(written()).toEqual([]);
  });

  it('says why it cannot be restored and keeps the button off', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview({ canRestore: false, refusals: [{ code: 'RESTORE_REFERENCE_MISSING', message: 'Missing', details: { missing: ['orders.net_amount'] } }] })] });
    const dialog = await openFromTimeline(user);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('In version 44 it uses orders.net_amount, which the model does not have now.');
    expect(within(dialog).getByRole('button', { name: 'Restore as version 49' })).toBeDisabled();
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows a refusal that came only with the restore', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview()], done: { status: 409, json: { code: 'RESTORE_COLUMN_MISSING', message: 'Missing', details: { missing: ['net_amount'] } } } });
    const dialog = await openFromTimeline(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Restore as version 49' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The data source no longer has what it reads: net_amount.');
    expect(within(dialog).getByRole('button', { name: 'Restore as version 49' })).toBeDisabled();
  });

  it('makes a new preview when the model changed before the confirmation, and restores over that one', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview(), elementPreview({ nextVersion: 50 })], done: STALE });
    const dialog = await openFromTimeline(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Restore as version 49' }));
    expect(await within(dialog).findByText(/Someone changed this model in the meantime\. Nothing was restored\. This is a new preview/)).toBeInTheDocument();
    expect(written()).toHaveLength(1);
    expect(sent[2]).toMatchObject({ body: { dryRun: true }, ifMatch: null });
    await user.click(within(dialog).getByRole('button', { name: 'Restore as version 50' }));
    await waitFor(() => expect(written()).toHaveLength(2));
    expect(written()[1].ifMatch).toBe('"49"');
  });

  it('makes a new preview when the page was already out of date', async () => {
    const user = userEvent.setup();
    restores({ dry: [STALE, elementPreview({ nextVersion: 51 })] });
    const dialog = await openFromTimeline(user);
    expect(await within(dialog).findByRole('button', { name: 'Restore as version 51' })).toBeEnabled();
    expect(within(dialog).getByText(/Someone changed this model/)).toBeInTheDocument();
    expect(sent.map((s) => s.ifMatch)).toEqual(['"48"', null]);
  });

  it('says that nobody knows when no answer came, and looks again', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview()] });
    const dialog = await openFromTimeline(user);
    const button = await within(dialog).findByRole('button', { name: 'Restore as version 49' });
    server.use(http.post('*/api/*/restore', () => HttpResponse.error(), { once: true }));
    await user.click(button);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('it is not known whether it was restored');
    await user.click(within(dialog).getByRole('button', { name: 'Look again' }));
    await within(dialog).findByRole('button', { name: 'Restore as version 49' });
    expect(sent.every((s) => s.body.dryRun)).toBe(true);
  });

  it('shows why there is no preview', async () => {
    const user = userEvent.setup();
    restores({ dry: [{ status: 429, json: { code: 'TOO_MANY_REQUESTS', message: 'Too many', details: { retryAfterSeconds: 12 } } }, elementPreview()] });
    const dialog = await openFromTimeline(user);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Try again in 12 seconds.');
    expect(within(dialog).queryByRole('button', { name: /^Restore/ })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Look again' }));
    expect(await within(dialog).findByRole('button', { name: 'Restore as version 49' })).toBeEnabled();
  });

  it('does not take a reason that is too long', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview()] });
    const dialog = await openFromTimeline(user);
    await user.click(await within(dialog).findByRole('textbox', { name: /Reason/ }));
    await user.paste('a'.repeat(501));
    expect(within(dialog).getByText('501 of 500')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Restore as version 49' })).toBeDisabled();
  });

  it('offers both sides of a change on the page of a version, and the version before on the current one', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview()] });
    const first = show(`${M}/history/44`, WRITE);
    await user.click(await screen.findByRole('button', { name: 'Restore this metric' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['As in version 43, before this change', 'As in version 44, after this change']);
    await user.click(screen.getByRole('menuitem', { name: /version 43/ }));
    await screen.findByRole('dialog', { name: 'Restore metric net_revenue' });
    expect(sent[0]).toMatchObject({ path: `${M}/history/43/elements/l-net/restore`, body: { dryRun: true } });
    first.unmount();
    show(`${M}/history/48`, WRITE);
    await user.click(await screen.findByRole('button', { name: 'Restore this metric from version 47' }));
    await waitFor(() => expect(sent[1]).toMatchObject({ path: `${M}/history/47/elements/l-net/restore`, ifMatch: '"48"' }));
  });
});

describe('undo', () => {
  const DONE = { version: 49, element: { lineageId: 'l-net', kind: 'metric', key: 'net_revenue' }, impact: impact() };

  it('goes through a preview of the version before the restore', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview(), elementPreview({ fromVersion: 48, nextVersion: 50 })], done: DONE });
    await user.click(await within(await openFromTimeline(user)).findByRole('button', { name: 'Restore as version 49' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Restore metric net_revenue' });
    expect(await within(dialog).findByRole('button', { name: 'Restore as version 50' })).toBeEnabled();
    expect(sent[2]).toEqual({ path: `${M}/history/48/elements/l-net/restore`, body: { dryRun: true }, ifMatch: '"49"' });
    expect(written()).toHaveLength(1);
  });

  it('is not offered for an element that was not there before: the API would refuse it', async () => {
    const user = userEvent.setup();
    restores({ dry: [elementPreview({ changes: [restoreChange({ change: 'added', before: null, fields: [] })] })], done: DONE });
    const dialog = await openFromTimeline(user);
    expect(await within(dialog).findByText('The metric is not there now. It comes back as it was in version 44.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Restore as version 49' }));
    const notice = await screen.findByRole('region', { name: 'Restored' });
    expect(notice).toHaveTextContent('To take it out again, reject it.');
    expect(within(notice).queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });
});

describe('restoring the whole model', () => {
  const openRow = async (user: ReturnType<typeof userEvent.setup>, permissions = ALL) => {
    show(`${M}/history`, permissions);
    await user.click(await screen.findByRole('button', { name: 'Restore version 46' }));
    return screen.findByRole('dialog', { name: 'Restore the whole model to version 46' });
  };

  it('is offered on the version before an import, and shows what it undoes', async () => {
    const user = userEvent.setup();
    restores({ dry: [wholePreview()], done: { version: 49, counts: {}, impact: impact({ check: null }) } });
    const dialog = await openRow(user);
    expect(screen.getAllByRole('button', { name: /^Restore version/, hidden: true })).toHaveLength(1);
    const undone = await within(dialog).findByRole('table', { name: 'Changes that will be undone' });
    expect(within(undone).getAllByRole('row')).toHaveLength(3);
    expect(undone).toHaveTextContent('Lucía Fernández');
    const counts = within(dialog).getByRole('table', { name: 'What the model gains and loses' });
    expect(within(counts).getAllByRole('row').map((r) => r.textContent)).toEqual(['KindRemovedChanged backAdded back', 'Fields9282', 'Metrics210']);
    expect(dialog).toHaveTextContent('Nothing is checked on the data source');
    expect(within(dialog).getByRole('link', { name: 'Open version 47' })).toHaveAttribute('href', `${M}/history/47`);
    expect(sent).toEqual([{ path: `${M}/history/46/restore`, body: { dryRun: true }, ifMatch: '"48"' }]);
    await user.click(within(dialog).getByRole('button', { name: 'Restore as version 49' }));
    expect(await screen.findByRole('region', { name: 'Restored' })).toHaveTextContent('The whole model is restored as version 49');
    expect(written()).toEqual([{ path: `${M}/history/46/restore`, body: { dryRun: false }, ifMatch: '"48"' }]);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await screen.findByRole('dialog', { name: 'Restore the whole model to version 48' });
    await waitFor(() => expect(sent[2]).toEqual({ path: `${M}/history/48/restore`, body: { dryRun: true }, ifMatch: '"49"' }));
  });

  it('says that a run is changing the model', async () => {
    const user = userEvent.setup();
    restores({ dry: [wholePreview({ canRestore: false, refusals: [{ code: 'RUN_IN_PROGRESS', message: 'Running', details: { runId: 'r-1' } }] })] });
    const dialog = await openRow(user);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A generation run is changing this model.');
    expect(within(dialog).getByRole('button', { name: 'Restore as version 49' })).toBeDisabled();
  });

  it('is offered on the page of a version', async () => {
    const user = userEvent.setup();
    restores({ dry: [wholePreview()] });
    const first = show(`${M}/history/44`, WRITE);
    await user.click(await screen.findByRole('button', { name: 'Restore the whole model to version 44' }));
    await screen.findByRole('dialog', { name: 'Restore the whole model to version 44' });
    first.unmount();
    show(`${M}/history/48`, WRITE);
    expect(await screen.findByRole('button', { name: 'Restore the whole model to version 47' })).toBeInTheDocument();
  });

  it('works the same for a business ontology, whose stale answer has no code', async () => {
    const user = userEvent.setup();
    restores({ dry: [{ status: 409, json: { message: 'The business model changed since it was read', details: { reason: 'stale', currentVersion: 49 } } }, wholePreview({ nextVersion: 50 })] });
    show(`${M}/history`, ALL, { layer: 'business', id: 'o-1' });
    await user.click(await screen.findByRole('button', { name: 'Restore version 46' }));
    const dialog = await screen.findByRole('dialog', { name: 'Restore the whole business ontology to version 46' });
    expect(await within(dialog).findByText(/Someone changed this business ontology/)).toBeInTheDocument();
    expect(sent.map((s) => s.path)).toEqual(['/ontologies/o-1/business/history/46/restore', '/ontologies/o-1/business/history/46/restore']);
  });
});

describe('after a restore', () => {
  const AFTER = { version: 49, element: { lineageId: 'l-net', kind: 'metric', key: 'net_revenue' }, impact: impact({ ontologiesOutOfDate: [SALES], verifiedQueries: [...QUERIES, { ontologyId: 'o-1', id: 'q-3', question: 'Revenue by week?' }] }) };
  const restored = async (user: ReturnType<typeof userEvent.setup>, permissions: string[]) => {
    restores({ dry: [elementPreview()], done: AFTER });
    await user.click(await within(await openFromTimeline(user, permissions)).findByRole('button', { name: 'Restore as version 49' }));
    const notice = await screen.findByRole('region', { name: 'Restored' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    return notice;
  };

  it('validates each query when asked, and says what is known of each', async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    server.use(
      http.post('*/api/ontologies/o-1/verified-queries/:id/validate', ({ params }) => {
        asked.push(String(params.id));
        if (params.id === 'q-1') return HttpResponse.json({ data: { validation: { ok: true }, item: { id: 'q-1', status: 'active' } } });
        if (params.id === 'q-2') return HttpResponse.json({ data: { validation: { ok: false, error: 'No column' }, item: { id: 'q-2', status: 'disabled' } } });
        return HttpResponse.json({ code: 'VERIFIED_QUERY_SOURCE_AMBIGUOUS', message: 'Which one?', details: { sourceKeys: ['a', 'b'] } }, { status: 422 });
      }),
    );
    const notice = await restored(user, ALL);
    const list = within(notice).getByRole('list', { name: 'Verified queries' });
    expect(within(list).getAllByText('Not validated')).toHaveLength(3);
    expect(notice).not.toHaveTextContent(/still valid|are valid|passed/i);
    expect(asked).toEqual([]);
    await user.click(within(notice).getByRole('button', { name: 'Validate now' }));
    expect(await within(notice).findByText('1 of 3 passed.')).toBeInTheDocument();
    expect(asked).toEqual(['q-1', 'q-2', 'q-3']);
    const items = within(list).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Passed');
    expect(items[1]).toHaveTextContent(/^Disabled.*the Data Agent does not use it any more/);
    expect(items[2]).toHaveTextContent(/^Not validated.*does not tell which connection it reads/);
  });

  it('rebuilds an ontology after a confirmation', async () => {
    const user = userEvent.setup();
    let rebuilds = 0;
    server.use(http.post('*/api/ontologies/o-1/rebuild', () => ((rebuilds += 1), HttpResponse.json({ data: { id: 'o-1' } }, { status: 202 }))));
    const notice = await restored(user, ALL);
    expect(notice).toHaveTextContent('Ontology "Sales" is out of date');
    await user.click(within(notice).getByRole('button', { name: 'Rebuild ontology' }));
    expect(rebuilds).toBe(0);
    await user.click(within(await screen.findByRole('dialog', { name: 'Rebuild ontology graph?' })).getByRole('button', { name: 'Rebuild' }));
    expect(await within(notice).findByText('Ontology "Sales" is being rebuilt')).toBeInTheDocument();
    expect(rebuilds).toBe(1);
  });

  it('only tells a person who cannot change ontologies', async () => {
    const notice = await restored(userEvent.setup(), WRITE);
    expect(notice).toHaveTextContent('until someone who can change ontologies rebuilds it');
    expect(within(notice).queryByRole('button', { name: 'Rebuild ontology' })).not.toBeInTheDocument();
    expect(within(notice).queryByRole('button', { name: 'Validate now' })).not.toBeInTheDocument();
  });
});

describe('without write permission', () => {
  it('shows no restore anywhere', async () => {
    const list = show(`${M}/history`, READ);
    await screen.findByRole('link', { name: 'View version 46' });
    expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
    list.unmount();
    const version = show(`${M}/history/44`, READ);
    await screen.findByRole('link', { name: /History of this metric/ });
    expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
    version.unmount();
    show(`${M}/history/elements/l-net`, READ);
    await screen.findByRole('link', { name: 'View version 44' });
    expect(document.body).not.toHaveTextContent(/restore/i);
  });

  it('explains the lines of a comparison as a restore only where one is offered', async () => {
    show(`${M}/history/elements/l-net?version=44`, WRITE);
    expect(await screen.findByText(/a restore takes them away.*a restore brings them back/)).toBeInTheDocument();
  });
});
