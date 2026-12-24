/** Review tests of #672: a stored query dataset. */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { render } from '../../../../../../__tests__/utils/test-utils';
import { DatasetEditor } from '../../DatasetEditor';
import { MODEL, SOURCE, VERSION, button, detail, fail, field, ok, row, serve, top } from '../../__tests__/datasetKit';
import { SQL, passed } from './queryKit';

const stored = { name: 'customers_360', source: SQL, primary_key: ['id'], fields: ['id', 'email', 'segment'].map((f) => field(f)) };
const document_ = { semantic_model: [{ name: 'retail', datasets: [stored], relationships: [] }] };
const element = row('dataset', 'customers_360', { reviewStatus: 'accepted' });
const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });

function open(routes = {}, props: { canWrite?: boolean; source?: typeof SOURCE | null } = {}) {
  const api = serve({ 'GET elements/id-customers_360': detail(element, stored, VERSION), 'POST dataset-queries/test': () => ok(passed()), ...routes });
  const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };
  render(<DatasetEditor modelId={MODEL} modelVersion={VERSION} document={document_} source={props.source === undefined ? { ...SOURCE, dbType: 'postgresql' } : props.source} opened={{ element, fragment: stored }} canWrite={props.canWrite ?? true} {...spies} />);
  return { api, ...spies };
}
const source = () => within(screen.getByRole('region', { name: 'Source' }));

describe('a stored query dataset', () => {
  it('drops the rows of the query step when the query is taken into the draft', async () => {
    const user = setup();
    open();
    await user.click(await source().findByRole('button', { name: 'Edit query' }));
    fireEvent.change(top().getAllByTestId('code')[0], { target: { value: `${SQL} LIMIT 5` } });
    await user.click(button('Test query'));
    await screen.findByText('ROW-VALUE-GOLD');
    await user.click(button('Use this query'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Edit the query/ })).not.toBeInTheDocument());
    await waitFor(() => expect(window.document.body.innerHTML).not.toContain('ROW-VALUE'));
  });

  it('keeps the query it had when the query step is discarded', async () => {
    const user = setup();
    const { api } = open();
    await user.click(await source().findByRole('button', { name: 'Edit query' }));
    fireEvent.change(top().getAllByTestId('code')[0], { target: { value: 'SELECT 1' } });
    await user.click(top().getByRole('button', { name: 'Cancel' }));
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Edit the query/ })).not.toBeInTheDocument());
    await waitFor(() => expect((source().getByTestId('code') as HTMLTextAreaElement).value).toBe(SQL));
    expect(api.writes()).toEqual([]);
  });

  it.each([
    [422, 'QUERY_FAILS', /could not run the query\. It did not pass/],
    [503, 'CONNECTION_UNAVAILABLE', /connection could not be reached/],
    [429, 'RATE_LIMITED', /Too many query tests/],
  ] as const)('says a refused replace (%i %s) in words and keeps the changed query', async (status, code, words) => {
    const user = setup();
    const { onSaved, api } = open({ 'PUT elements/id-customers_360': () => fail(status, code) });
    await user.click(await source().findByRole('button', { name: 'Edit query' }));
    fireEvent.change(top().getAllByTestId('code')[0], { target: { value: `${SQL} LIMIT 5` } });
    await user.click(button('Test query'));
    await waitFor(() => expect(button('Use this query')).toBeEnabled());
    await user.click(button('Use this query'));
    await user.click(button('Save'));
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect((source().getByTestId('code') as HTMLTextAreaElement).value).toBe(`${SQL} LIMIT 5`);
    expect(api.to('PUT elements/id-customers_360')[0].ifMatch).toBe(`"${VERSION}"`);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('gives a reader no way to test or edit', async () => {
    open({}, { canWrite: false });
    expect(await source().findByText('Query')).toBeInTheDocument();
    expect(source().queryByRole('button', { name: /Test query|Edit query/ })).not.toBeInTheDocument();
  });

  it('cannot run the query when the connection is gone, and says why', async () => {
    open({}, { source: null });
    expect(await source().findByRole('button', { name: 'Test query' })).toBeDisabled();
    expect(source().getByRole('button', { name: 'Edit query' })).toBeDisabled();
    expect(source().getByText(/connection of this model was deleted/)).toBeInTheDocument();
  });
});
