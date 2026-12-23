/** Exporting a diagnosis (OD.12): the menu on the diagnosis and the Export section. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../mocks/server';
import { render } from '../../../utils/test-utils';
import { DoctorExportButton } from '../../../../components/ontologies/doctor/DoctorExportButton';
import { DoctorExportSection } from '../../../../components/ontologies/doctor/DoctorExportSection';
import { DoctorPanel } from '../../../../components/ontologies/doctor/DoctorPanel';
import type { OntologyDoctorState } from '../../../../hooks/useOntologyDoctor';
import { ConfirmProvider } from '../../../../ui';
import { saveBlob } from '../../../../utils/saveBlob';
import { overview, run } from './fixtures';

vi.mock('../../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

const REPORT = '{"schema":"knecta.doctor.report/v1"}';
const EXPORT = '*/api/ontologies/:id/doctor/runs/:runId/export';
let asked: string[];
const onNotify = vi.fn();

beforeEach(() => {
  asked = [];
  onNotify.mockReset();
  vi.mocked(saveBlob).mockReset();
  server.use(
    http.get(EXPORT, ({ request, params }) => {
      const format = new URL(request.url).searchParams.get('format');
      asked.push(`${params.id}/${params.runId}/${format}`);
      return new HttpResponse(format === 'json' ? REPORT : '# Report', {
        headers: { 'Content-Disposition': `attachment; filename="ontology-doctor-sales-2026-12-20.${format}"` },
      });
    }),
  );
});

const refuse = (status: number, code: string) => server.use(http.get(EXPORT, () => HttpResponse.json({ code, message: 'raw server words' }, { status })));

describe('Export report on the diagnosis', () => {
  const setup = (over = {}) => {
    const user = userEvent.setup();
    render(<DoctorExportButton ontologyId="onto-1" run={run(over)} onNotify={onNotify} />);
    return user;
  };
  const choose = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
    await user.click(screen.getByRole('button', { name: 'Export report' }));
    await user.click(await screen.findByRole('menuitem', { name }));
  };

  it.each([
    [/^JSON/, 'json'],
    [/^Markdown/, 'md'],
  ])('downloads %s of the shown run under the name the API gives', async (name, format) => {
    const user = setup();
    await choose(user, name);
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.anything(), `ontology-doctor-sales-2026-12-20.${format}`));
    expect(asked).toEqual([`onto-1/run-1/${format}`]);
    expect(onNotify).toHaveBeenCalledExactlyOnceWith('Report downloaded', 'success');
  });

  it.each([
    [409, 'DOCTOR_NOT_COMPLETED', 'This check-up has no result to export. Only a completed check-up can be exported.'],
    [429, 'TOO_MANY_REQUESTS', 'Too many exports. Try again in a minute.'],
    [404, 'NOT_FOUND', 'This check-up no longer exists. Reload the page to see the latest one.'],
    [403, 'FORBIDDEN', 'You do not have permission to export this check-up.'],
    [500, 'INTERNAL', 'The report could not be exported. Try again.'],
  ])('explains a %i, saves nothing and can be tried again', async (status, code, message) => {
    refuse(status, code);
    const user = setup();
    await choose(user, /^JSON/);
    await waitFor(() => expect(onNotify).toHaveBeenCalledExactlyOnceWith(message, 'error'));
    expect(saveBlob).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Export report' })).toBeEnabled();
  });

  it('waits while an export runs', async () => {
    let finish = () => {};
    const gate = new Promise<void>((resolve) => (finish = resolve));
    server.use(http.get(EXPORT, async () => { await gate; return new HttpResponse(REPORT); }));
    const user = setup();
    await choose(user, /^JSON/);
    expect(await screen.findByRole('button', { name: 'Exporting…' })).toBeDisabled();
    finish();
    expect(await screen.findByRole('button', { name: 'Export report' })).toBeEnabled();
  });

  it.each(['queued', 'running', 'failed', 'cancelled'] as const)('is not offered for a %s run', (status) => {
    setup({ status });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Export section', () => {
  const setup = (props: Partial<Parameters<typeof DoctorExportSection>[0]> = {}) => {
    const user = userEvent.setup();
    render(<DoctorExportSection ontologyId="onto-1" latest={run()} runId={null} onNotify={onNotify} {...props} />);
    return user;
  };

  it.each([
    ['Download JSON', 'json'],
    ['Download Markdown', 'md'],
  ])('%s saves the file of the latest run', async (name, format) => {
    const user = setup();
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.anything(), `ontology-doctor-sales-2026-12-20.${format}`));
    expect(asked).toEqual([`onto-1/run-1/${format}`]);
  });

  it('Copy JSON puts the document on the clipboard', async () => {
    const user = setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await user.click(screen.getByRole('button', { name: 'Copy JSON' }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledExactlyOnceWith('Report copied to the clipboard', 'success'));
    expect(write).toHaveBeenCalledExactlyOnceWith(REPORT);
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('Copy JSON points to the download when there is no clipboard', async () => {
    const user = setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy JSON' }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledExactlyOnceWith('The clipboard is not available. Use Download JSON instead.', 'error'));
  });

  it('Copy JSON explains a refused export, not the clipboard', async () => {
    refuse(429, 'TOO_MANY_REQUESTS');
    const user = setup();
    await user.click(screen.getByRole('button', { name: 'Copy JSON' }));
    await waitFor(() => expect(onNotify).toHaveBeenCalledExactlyOnceWith('Too many exports. Try again in a minute.', 'error'));
  });

  it('exports the run of the address', async () => {
    server.use(http.get('*/api/ontologies/:id/doctor/runs/run-0', () => HttpResponse.json({ data: run({ id: 'run-0' }) })));
    const user = setup({ runId: 'run-0' });
    await user.click(await screen.findByRole('button', { name: 'Download JSON' }));
    await waitFor(() => expect(asked).toEqual(['onto-1/run-0/json']));
  });

  it('offers no export of a run without a result', async () => {
    server.use(http.get('*/api/ontologies/:id/doctor/runs/run-0', () => HttpResponse.json({ data: run({ id: 'run-0', status: 'failed', verdict: null }) })));
    setup({ runId: 'run-0' });
    expect(await screen.findByText(/no result to export/)).toBeInTheDocument();
    for (const name of ['Download JSON', 'Copy JSON', 'Download Markdown']) expect(screen.getByRole('button', { name })).toBeDisabled();
  });

  it('shows why the run of the address cannot be read, with a retry', async () => {
    server.use(http.get('*/api/ontologies/:id/doctor/runs/run-0', () => HttpResponse.json({ message: 'Run not found' }, { status: 404 })));
    setup({ runId: 'run-0' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Run not found');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('says that there is nothing to export before the first check-up', () => {
    setup({ latest: null });
    expect(screen.getByText('Nothing to export yet')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps the sample collapsed until it is asked for', async () => {
    const user = setup();
    const toggle = screen.getByRole('button', { name: 'Sample of the JSON' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/knecta\.doctor\.report\/v1/)).toBeVisible();
  });
});

describe('Export in the Doctor tab', () => {
  const doctor = { overview: overview(), loading: false, error: null, actionError: null, busy: false } as unknown as OntologyDoctorState;
  const setup = (route: string) =>
    render(
      <ConfirmProvider>
        <DoctorPanel ontologyId="onto-1" semanticModelId="m-1" doctor={doctor} hasPermission={(p) => p === 'ontologies:read'} onRebuild={vi.fn()} rebuilding={false} onNotify={onNotify} />
      </ConfirmProvider>,
      { wrapperOptions: { route } },
    );

  it('needs no more than ontologies:read on the diagnosis', () => {
    server.use(http.get('*/api/ontologies/:id/doctor/runs/:runId/findings', () => HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 50, counts: run().counts, groups: [] } })));
    setup('/ontologies/onto-1?section=doctor');
    expect(screen.getByRole('button', { name: 'Export report' })).toBeEnabled();
  });

  it('opens the Export section from its address', () => {
    setup('/ontologies/onto-1?section=doctor&view=export');
    expect(screen.getByRole('heading', { level: 2, name: 'Export a diagnosis' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Verdict' })).not.toBeInTheDocument();
  });
});
