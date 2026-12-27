/** The Data gaps tab (#1235): the API's numbers, the filters it is asked with, and what it says when there is nothing to list. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';

import DataGapsPanel from '../../../components/ontologies/data-gaps/DataGapsPanel';
import type { DataGapsPage } from '../../../types/dataGaps';
import { saveBlob } from '../../../utils/saveBlob';
import { gapsPage, GAP_ROWS } from '../../helpers/dataGaps';
import { mockViewportWidth } from '../../utils/viewport';
import { server } from '../../mocks/server';
import { mockUser, render } from '../../utils/test-utils';

vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

let asked: URLSearchParams[];
let restore: (() => void) | null = null;

function serve(answer: DataGapsPage | ((q: URLSearchParams) => Response | DataGapsPage)) {
  asked = [];
  server.use(
    http.get('*/api/ontologies/o-1/data-gaps', ({ request }) => {
      const q = new URL(request.url).searchParams;
      asked.push(q);
      const body = typeof answer === 'function' ? answer(q) : answer;
      return body instanceof Response ? body : HttpResponse.json({ data: body });
    }),
  );
}

const Address = () => <output data-testid="address">{useLocation().search}</output>;
const onOpen = vi.fn();
const show = (route = '/ontologies/o-1?section=gaps', permissions = ['ontologies:read']) =>
  render(
    <>
      <DataGapsPanel ontologyId="o-1" onOpen={onOpen} />
      <Address />
    </>,
    { wrapperOptions: { route, user: { ...mockUser, permissions } } },
  );
const last = () => Object.fromEntries(asked[asked.length - 1]);

async function choose(user: ReturnType<typeof userEvent.setup>, label: string, option: string) {
  await user.click(screen.getByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: option }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('TZ', 'America/Costa_Rica');
  restore = mockViewportWidth(1440);
  serve(gapsPage());
});
afterEach(() => {
  restore?.();
  vi.unstubAllEnvs();
});

describe('DataGapsPanel', () => {
  it('shows the totals and the rows of the API as they come', async () => {
    show();
    const totals = await screen.findByRole('region', { name: 'Totals' });
    expect(totals).toHaveTextContent('Items with no data32 of 34');
    expect(totals).toHaveTextContent('Questions with no full answer18in the last 30 days');
    expect(totals).toHaveTextContent('People who asked7in the last 30 days');
    const rows = within(screen.getByRole('table', { name: 'Data gaps' })).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(/SupplierConceptProcurement146/);
    expect(rows[1]).toHaveTextContent(/Supplier · Risk levelAttributeProcurement81/);
    expect(rows[2]).toHaveTextContent('Contract covers SiteRelationship–Not asked yet––');
    expect(screen.getByText(/This page shows counts only, never who asked or the text of a question\./)).toBeInTheDocument();
    expect(screen.queryByText(/connect data/i)).not.toBeInTheDocument();
  });

  it('asks for the last 30 days from the midnight of the person, and for what the filters say', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('table');
    expect(last()).toEqual({ from: expect.stringMatching(/T06:00:00\.000Z$/), sort: 'questions', page: '1' });
    const days = (Date.now() - Date.parse(last().from)) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThanOrEqual(30);

    await user.click(screen.getByRole('button', { name: /next/i }));
    await waitFor(() => expect(last().page).toBe('2'));
    await choose(user, 'Domain', 'Procurement');
    await waitFor(() => expect(last()).toMatchObject({ domain: 'Procurement', page: '1' }));
    await choose(user, 'Kind', 'Attribute');
    await choose(user, 'Order', 'Most people');
    await choose(user, 'Period', 'Last 90 days');
    await waitFor(() => expect(last()).toMatchObject({ domain: 'Procurement', kind: 'attribute', sort: 'people', page: '1' }));
    expect((Date.now() - Date.parse(last().from)) / 86_400_000).toBeGreaterThan(89);
    expect(screen.getByTestId('address')).toHaveTextContent('?section=gaps&domain=Procurement&kind=attribute&sort=people&period=90');
  });

  it('reads the filters from the address', async () => {
    show('/ontologies/o-1?section=gaps&kind=concept&domain=Finance&sort=name&page=2');
    await waitFor(() => expect(last()).toMatchObject({ kind: 'concept', domain: 'Finance', sort: 'name', page: '2' }));
  });

  it('opens a row with the pointer', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByText('Supplier · Risk level'));
    expect(onOpen).toHaveBeenCalledWith(GAP_ROWS[1]);
  });

  it('is a list of cards on a phone, each a button with its counts', async () => {
    restore?.();
    restore = mockViewportWidth(390);
    const user = userEvent.setup();
    show();
    const card = await screen.findByRole('button', { name: /^Supplier 6 people/ });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(card).toHaveTextContent('Concept · Procurement');
    expect(screen.getByRole('button', { name: /Risk level 1 person/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Contract covers Site.*Not asked yet/ })).toBeInTheDocument();
    await user.click(card);
    expect(onOpen).toHaveBeenCalledWith(GAP_ROWS[0]);
  });

  it.each([
    ['usage_off', /Recording of question usage is switched off/],
    ['nothing_recorded', /No question has been recorded for this ontology yet/],
  ] as const)('keeps the items and says why there are no counts (%s)', async (countsReason, reason) => {
    const items = GAP_ROWS.map((g) => ({ ...g, questions: null, people: null, lastAskedAt: null }));
    serve(gapsPage({ items, countsRecorded: false, countsReason, summary: { withoutData: 32, allItems: 34, questions: null, people: null, olderAnswersNotCounted: false } }));
    show();
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByText('Supplier · Risk level')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'People' })).not.toBeInTheDocument();
    expect(screen.queryByText('Not asked yet')).not.toBeInTheDocument();
    expect(screen.getAllByText('not recorded')).toHaveLength(2);
    expect(screen.queryByText(/Most asked for first/)).not.toBeInTheDocument();
  });

  describe('answers from before gaps were recorded', () => {
    const LINE = 'Answers from before data gaps were recorded are not counted.';
    const older = { ...gapsPage().summary, olderAnswersNotCounted: true };
    const rebuild = () => screen.queryByRole('link', { name: 'Rebuild usage to add the concepts they needed' });

    it('are not mentioned when there are none', async () => {
      show();
      await screen.findByRole('table');
      expect(screen.queryByText(LINE)).not.toBeInTheDocument();
    });

    it('are named by the counts, without a way to add them for someone who may not', async () => {
      serve(gapsPage({ summary: older }));
      show();
      expect(await screen.findByText(LINE)).toBeInTheDocument();
      expect(rebuild()).not.toBeInTheDocument();
    });

    it('have a link to the rebuild of this ontology for someone who may start it', async () => {
      serve(gapsPage({ summary: older }));
      show(undefined, ['ontologies:read', 'data_agent:diagnostics']);
      await screen.findByText(LINE);
      expect(rebuild()).toHaveAttribute('href', '/admin/settings/answers?tab=settings&ontology=o-1');
    });

    it('are the reason when they are all there is', async () => {
      serve(gapsPage({ countsRecorded: false, countsReason: 'nothing_recorded', summary: { ...older, questions: null, people: null } }));
      show();
      expect(await screen.findByText(LINE)).toBeInTheDocument();
      expect(screen.queryByText(/No question has been recorded/)).not.toBeInTheDocument();
    });

    it('are left out while recording is switched off', async () => {
      serve(gapsPage({ countsRecorded: false, countsReason: 'usage_off', summary: { ...older, questions: null, people: null } }));
      show();
      expect(await screen.findByText(/Recording of question usage is switched off/)).toBeInTheDocument();
      expect(screen.queryByText(LINE)).not.toBeInTheDocument();
    });
  });

  it('says that every item has data', async () => {
    serve(gapsPage({ items: [], total: 0, totalPages: 0, summary: { withoutData: 0, allItems: 34, questions: 0, people: 0, olderAnswersNotCounted: false } }));
    show();
    expect(await screen.findByText('Every item has data')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download list' })).not.toBeInTheDocument();
  });

  it('says that there is no concept yet', async () => {
    serve(gapsPage({ items: [], total: 0, totalPages: 0, domains: [], summary: { withoutData: 0, allItems: 0, questions: 0, people: 0, olderAnswersNotCounted: false } }));
    show();
    expect(await screen.findByText('No concepts yet')).toBeInTheDocument();
    expect(screen.queryByText('Every item has data')).not.toBeInTheDocument();
  });

  it('clears filters that match nothing', async () => {
    const user = userEvent.setup();
    serve((q) => (q.get('domain') ? gapsPage({ items: [], total: 0, totalPages: 0 }) : gapsPage()));
    show('/ontologies/o-1?section=gaps&domain=Finance');
    await user.click(await screen.findByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Supplier · Risk level')).toBeInTheDocument();
    expect(screen.getByTestId('address')).toHaveTextContent('?section=gaps');
  });

  it('goes back to the last page there is', async () => {
    serve((q) => (q.get('page') === '9' ? gapsPage({ items: [], page: 9 }) : gapsPage({ page: Number(q.get('page')) })));
    show('/ontologies/o-1?section=gaps&page=9');
    await waitFor(() => expect(last().page).toBe('2'));
  });

  it('says what went wrong, and tries again', async () => {
    const user = userEvent.setup();
    let fails = true;
    serve(() => (fails ? HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'The list could not be read' }, { status: 500 }) : gapsPage()));
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('The list could not be read');
    fails = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('downloads the filtered list under the name the API gives', async () => {
    const user = userEvent.setup();
    let query: URLSearchParams | null = null;
    server.use(
      http.get('*/api/ontologies/o-1/data-gaps/export', ({ request }) => {
        query = new URL(request.url).searchParams;
        return new HttpResponse('item', { headers: { 'Content-Disposition': 'attachment; filename="supplier-management-data-gaps.csv"' } });
      }),
    );
    show('/ontologies/o-1?section=gaps&kind=attribute');
    await user.click(await screen.findByRole('button', { name: 'Download list' }));
    await user.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.anything(), 'supplier-management-data-gaps.csv'));
    expect(Object.fromEntries(query!)).toEqual({ from: expect.any(String), kind: 'attribute', sort: 'questions', format: 'csv' });
    expect(await screen.findByText('Data gaps downloaded')).toBeInTheDocument();
  });

  it('says that a download failed', async () => {
    const user = userEvent.setup();
    server.use(http.get('*/api/ontologies/o-1/data-gaps/export', () => HttpResponse.json({ code: 'TOO_MANY_REQUESTS', message: 'Wait a minute' }, { status: 429 })));
    show();
    await user.click(await screen.findByRole('button', { name: 'Download list' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Excel (.xlsx)' }));
    expect(await screen.findByText('Wait a minute')).toBeInTheDocument();
    expect(saveBlob).not.toHaveBeenCalled();
  });
});
