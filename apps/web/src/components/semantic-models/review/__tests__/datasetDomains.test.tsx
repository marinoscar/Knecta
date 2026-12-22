import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value }: { value: string }) => <textarea data-testid="code" value={value} readOnly />,
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { DatasetsReviewTab } from '../DatasetsReviewTab';
import { datasetDomain, domainsTabPath, modelDomainCounts } from '../datasetDocument';

const ext = (data: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: data }) }];

function doc(domains?: unknown) {
  return {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'm',
        ...(domains ? { custom_extensions: ext({ domains }) } : {}),
        datasets: [
          { name: 'orders', source: 'db.orders', custom_extensions: ext({ domain: '  Sales ' }), fields: [] },
          { name: 'vendors', source: 'db.vendors', fields: [] },
        ],
      },
    ],
  };
}

describe('datasetDomain, modelDomainCounts, domainsTabPath', () => {
  it('reads the trimmed domain of a dataset, empty for none or unknown', () => {
    expect(datasetDomain(doc(), 'orders')).toBe('Sales');
    expect(datasetDomain(doc(), 'vendors')).toBe('');
    expect(datasetDomain(doc(), 'nope')).toBe('');
    expect(datasetDomain(null, 'orders')).toBe('');
  });

  it('counts domains and the suggested ones (no status counts as suggested), once per name', () => {
    const counts = modelDomainCounts(
      doc([
        { name: 'Sales', status: 'accepted' },
        { name: 'sales', status: 'suggested' },
        { name: 'Finance' },
        { name: 'People', status: 'edited' },
        { name: ' ' },
        'junk',
      ]),
    );
    expect(counts).toEqual({ total: 3, suggested: 1 });
  });

  it('is zero when the model lists no domains or is not an object', () => {
    expect(modelDomainCounts(doc())).toEqual({ total: 0, suggested: 0 });
    expect(modelDomainCounts(null)).toEqual({ total: 0, suggested: 0 });
  });

  it('builds the tab address, encoding the domain', () => {
    expect(domainsTabPath('m1')).toBe('/semantic-models/m1/domains');
    expect(domainsTabPath('m1', 'R&D team')).toBe('/semantic-models/m1/domains?domain=R%26D%20team');
  });
});

describe('domain chips of the Datasets tab', () => {
  let restore: () => void;
  afterEach(() => restore?.());

  const el = (key: string) => ({
    id: key, kind: 'dataset', key, name: key, dataset: key, summary: {}, origin: 'generated', reviewStatus: 'accepted', checkStatus: 'not_checked',
    reasonCode: null, evidence: {}, inModel: true, editedByUser: false, decidedByUserId: null, decidedAt: null, runId: 'r', updatedAt: '2026-12-20T10:00:00Z',
    reviewCounts: { total: 1, needs_review: 0, accepted: 1, rejected: 0 },
  });

  it('shows the domain on the list row and a link chip to the Domains tab in the detail', async () => {
    restore = mockViewportWidth(1400);
    server.use(
      http.get('*/api/semantic-models/:id/elements', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind');
        const items = kind === 'dataset' ? [el('orders'), el('vendors')] : [];
        return HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 50, totalPages: 1, modelVersion: 7 } });
      }),
    );
    render(<DatasetsReviewTab modelId="m1" document={doc()} modelVersion={7} lastRun={null} canWrite onChanged={vi.fn()} onReload={vi.fn()} />, { route: '/semantic-models/m1/datasets' });
    const list = await screen.findByRole('list', { name: 'Datasets of the model' });
    expect(within(list).getByTitle('Domain: Sales')).toHaveTextContent('Sales');
    // vendors has no domain: no chip
    expect(within(list).getAllByTitle(/^Domain:/)).toHaveLength(1);
    const link = await screen.findByRole('link', { name: 'Domain: Sales' });
    expect(link).toHaveAttribute('href', '/semantic-models/m1/domains?domain=Sales');
  });
});
