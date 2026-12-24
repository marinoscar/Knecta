/**
 * Shared set-up of the dataset editor tests (#623): a fake API (MSW) that
 * records every request, so a test can say what was sent and, above all, that
 * nothing was written before Save.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../../__tests__/mocks/server';
import type { ElementKind, ModelElement } from '../../../../../services/semanticModelElements';

export const MODEL = 'm';
export const VERSION = 7;
export const SOURCE = { connectionId: 'c1', connectionName: 'Warehouse', databaseName: 'retail' };

export const field = (name: string, expression = name) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
export const dataset = (name: string, fields: string[]) => ({ name, source: `retail.public.${name}`, fields: fields.map((f) => field(f)) });
export const relationship = (name: string, from: string, fromColumn: string, to: string, toColumn: string) => ({
  name,
  from,
  to,
  from_columns: [fromColumn],
  to_columns: [toColumn],
});

export const makeDocument = (orderFields = ['id', 'status'], relationships: object[] = []) => ({
  semantic_model: [{ name: 'retail', datasets: [dataset('orders', orderFields), dataset('items', ['sku', 'order_id'])], relationships }],
});

export function row(kind: ElementKind, key: string, over: Partial<ModelElement> = {}): ModelElement {
  return {
    id: `id-${key}`,
    kind,
    key,
    name: key.split('.').pop()!,
    dataset: kind === 'relationship' ? null : key.split('.')[0],
    summary: {},
    origin: 'user',
    reviewStatus: 'needs_review',
    checkStatus: 'not_checked',
    reasonCode: null,
    evidence: {},
    inModel: true,
    editedByUser: false,
    decidedByUserId: null,
    decidedAt: null,
    runId: null,
    updatedAt: '2026-12-20T10:00:00Z',
    ...over,
  } as ModelElement;
}

/** `GET elements/<id>`: the row, its fragment and the version they belong to. */
export const detail = (element: ModelElement, fragment: object, modelVersion = VERSION + 1): Route => () => {
  const { name: _name, dataset: _dataset, summary: _summary, ...stored } = element;
  return ok({ ...stored, fragment, regeneratedProposal: null, modelVersion });
};

export const checked = (status: 'passed' | 'failed' | 'inconclusive', reasonCode: string | null = null, evidence: object = {}) => ({
  valid: true,
  problems: [],
  documentProblems: [],
  warnings: [],
  check: { status, reasonCode, evidence },
});
export const PASSED = checked('passed');

export interface Call {
  method: string;
  /** After `/api/`, without the query. */
  path: string;
  query: URLSearchParams;
  body: any;
  ifMatch: string | null;
}

export interface Reply {
  status?: number;
  data?: unknown;
  error?: { code: string; message?: string; details?: unknown };
}

export type Route = (call: Call) => Reply | Promise<Reply>;

export const ok = (data: unknown): Reply => ({ data });
export const fail = (status: number, code: string, details?: unknown, message = code): Reply => ({ status, error: { code, message, details } });

/** Requests that only read, or check and draft without storing. */
const HARMLESS = ['elements/check', 'elements/draft', 'elements/from-table', 'dataset-queries/test', 'dataset-queries/draft'];

/**
 * Serves `routes`, keyed `METHOD path` with the model's prefix left out
 * ("POST elements"). `providers: 0` is a deployment without an AI provider.
 */
export function serve(routes: Record<string, Route> = {}, { providers = 1 } = {}) {
  const calls: Call[] = [];
  const all: Record<string, Route> = {
    'GET llm/providers': () => ok({ providers: providers ? [{ type: 'test', name: 'Test provider', enabled: true, isDefault: true }] : [] }),
    'POST elements/check': () => ok(PASSED),
    'GET elements': () => ok({ items: [], total: 0, page: 1, pageSize: 50, totalPages: 0, modelVersion: VERSION }),
    ...routes,
  };
  server.use(
    http.all('*/api/*', async ({ request }) => {
      const url = new URL(request.url);
      const path = url.pathname.replace(/^.*?\/api\//, '').replace(`semantic-models/${MODEL}/`, '');
      const body = request.method === 'GET' ? undefined : await request.json().catch(() => undefined);
      const call: Call = { method: request.method, path, query: url.searchParams, body, ifMatch: request.headers.get('If-Match') };
      calls.push(call);
      const route = all[`${request.method} ${path}`];
      if (!route) return HttpResponse.json({ code: 'NOT_FOUND', message: `No route for ${request.method} ${path}` }, { status: 404 });
      const reply = await route(call);
      return reply.error
        ? HttpResponse.json(reply.error, { status: reply.status ?? 400 })
        : HttpResponse.json({ data: reply.data }, { status: reply.status ?? 200 });
    }),
  );
  return {
    calls,
    to: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key),
    writes: () => calls.filter((c) => c.method !== 'GET' && !HARMLESS.includes(c.path)).map((c) => `${c.method} ${c.path}`),
  };
}

type User = ReturnType<typeof userEvent.setup>;

/** The dialog on top: the ones under it are hidden from roles, but not from a label query. */
export const top = () => within(screen.getAllByRole('dialog').slice(-1)[0]);
export const input = (label: RegExp) => top().getByLabelText(label);
export const type = (label: RegExp, value: string) => fireEvent.change(input(label), { target: { value } });

export async function pick(user: User, label: RegExp, option: string) {
  await user.click(screen.getByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: option }));
}

export const button = (name: string | RegExp) => screen.getByRole('button', { name });

export const gone = (name: string | RegExp) => waitFor(() => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument(), { timeout: 4000 });
