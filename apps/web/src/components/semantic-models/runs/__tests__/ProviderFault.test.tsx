/**
 * #1370: what a person reads when a run fails, or cannot start, because of the
 * AI provider: who may open Administration > LLM providers gets a link to it,
 * everyone else is told to ask an administrator.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render, mockUser, mockAdminUser } from '../../../../__tests__/utils/test-utils';
import { draftOf, ref, renderWizard, serveCatalog } from '../../../../__tests__/components/semantic-models/wizard/fixtures';
import { providerFaultText } from '../../../../utils/providerFault';
import { DatasetDetail } from '../../review/DatasetDetail';
import { KeepUpToDateCard } from '../../regeneration/KeepUpToDateCard';
import { RegenerateDialog } from '../../regeneration/RegenerateDialog';
import { ApiError } from '../../../../services/api';
import { ProviderPageLink } from '../ProviderPageLink';
import { RunProgressCard } from '../RunProgressCard';
import { RunReportView } from '../RunReportView';
import { FAILED_REPORT, progressAt, run } from './fixtures';

vi.mock('react-router-dom', async () => ({ ...(await vi.importActual('react-router-dom')), useNavigate: () => vi.fn() }));

const PAGE = 'Administration > LLM providers';
const PERMISSIONS = ['semantic_models:read', 'semantic_models:generate', 'llm_providers:read'];
/** May open the page. */
const admin = { ...mockAdminUser, permissions: [...mockAdminUser.permissions, ...PERMISSIONS] };
/** Every role has `llm_providers:read`; the page also needs the admin role. */
const contributor = { ...mockUser, roles: [{ name: 'contributor' }], permissions: PERMISSIONS };
const adminWithoutPermission = { ...mockAdminUser, permissions: ['semantic_models:read'] };

const as = (user: typeof admin) => ({ wrapperOptions: { user } });
const link = () => screen.queryByRole('link', { name: PAGE });
const expectLink = () => expect(link()).toHaveAttribute('href', '/admin/settings/llm-providers');

describe('providerFaultText', () => {
  it.each([
    ['LLM_NOT_CONFIGURED', `No AI provider is set up. Add one in ${PAGE}.`, 'No AI provider is set up. Ask an administrator to add one.'],
    ['llm_not_configured', `The AI provider was removed before the run could start its work. Add one in ${PAGE}.`, 'The AI provider was removed before the run could start its work. Ask an administrator to add one.'],
    ['llm_key_refused', `The AI provider refused the key. Check it in ${PAGE}.`, 'The AI provider refused the key. Ask an administrator to check it.'],
    ['llm_error', `The AI provider could not be reached or did not answer. Test it in ${PAGE}, then try again.`, 'The AI provider could not be reached or did not answer. Ask an administrator to test it, then try again.'],
  ])('%s', (code, forWhoCanOpen, forEveryoneElse) => {
    expect(providerFaultText(code, true)).toBe(forWhoCanOpen);
    expect(providerFaultText(code, false)).toBe(forEveryoneElse);
    expect(providerFaultText(code)).toBe(forEveryoneElse);
  });

  it('has nothing to say about another code', () => {
    for (const code of ['no_tables_read', 'no_tables_described', 'internal', 'toString', '', null, undefined]) expect(providerFaultText(code, true)).toBeNull();
  });
});

describe('ProviderPageLink', () => {
  it('shows a text that names no page as it is', () => {
    render(<p><ProviderPageLink text="Ask an administrator to check it." /></p>);
    expect(screen.getByText('Ask an administrator to check it.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('the card of a failed run', () => {
  const card = <RunProgressCard progress={progressAt({ status: 'failed', errorCode: 'llm_key_refused' })} canStartAgain />;

  it('leads who may open the page to it', () => {
    render(card, as(admin));
    expectLink();
    expect(document.body).toHaveTextContent(`The AI provider refused the key. Check it in ${PAGE}. No model was saved.`);
  });

  it.each([['a contributor', contributor], ['an admin role without the permission', adminWithoutPermission]])('tells %s to ask an administrator', (_name, user) => {
    render(card, as(user));
    expect(link()).not.toBeInTheDocument();
    expect(document.body).toHaveTextContent('The AI provider refused the key. Ask an administrator to check it.');
  });
});

const FAILED = [{ table: 'public.orders', reasonCode: 'llm_key_refused', message: 'The AI provider refused the key', runId: 'r1' }];

describe('the failed tables', () => {
  const card = <KeepUpToDateCard failedTables={FAILED} sources={[]} canGenerate onRegenerate={vi.fn()} onCheckDrift={vi.fn()} />;
  const report = (
    <RunReportView
      run={run({ status: 'failed', report: { ...FAILED_REPORT, validation: { fatal: [], warnings: [], autoFixes: [] }, datasets: { selected: 1, generated: 0, failed: FAILED } } })}
      modelId={null}
      isLatest={false}
      canWrite={false}
    />
  );
  const detail = <DatasetDetail datasetKey="orders" document={{}} element={null} failed={FAILED[0]} canWrite={false} onEdit={vi.fn()} />;

  it.each([['the model page', card], ['the run report', report], ['the review of the dataset', detail]])('name the page on %s', (_name, view) => {
    render(view, as(admin));
    expectLink();
    expect(document.body).toHaveTextContent(`The AI provider refused the key. Check it in ${PAGE}.`);
  });

  it.each([['the model page', card], ['the run report', report], ['the review of the dataset', detail]])('send others to an administrator on %s', (_name, view) => {
    render(view, as(contributor));
    expect(link()).not.toBeInTheDocument();
    expect(document.body).toHaveTextContent('The AI provider refused the key. Ask an administrator to check it.');
  });
});

describe('a regeneration that cannot start', () => {
  const dialog = () => (
    <RegenerateDialog
      target={{ scope: 'datasets', datasets: ['orders'] }}
      onClose={vi.fn()}
      onConfirm={() => Promise.reject(new ApiError('No AI provider is configured', 409, 'LLM_NOT_CONFIGURED'))}
    />
  );

  it.each([
    ['links who may open the page', admin, `No AI provider is set up. Add one in ${PAGE}.`],
    ['tells others to ask', contributor, 'No AI provider is set up. Ask an administrator to add one.'],
  ])('%s, and stays open', async (_name, user, sentence) => {
    render(dialog(), as(user));
    fireEvent.click(await screen.findByRole('button', { name: 'Regenerate' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(sentence);
    expect(within(alert).queryByRole('link', { name: PAGE }) !== null).toBe(user === admin);
    expect(screen.getByRole('dialog', { name: 'Regenerate orders' })).toBeInTheDocument();
  });
});

describe('the Generate step', () => {
  it('says there is no provider and keeps the wizard and its draft', async () => {
    const log = serveCatalog();
    server.use(http.post('*/api/semantic-models/runs', () => HttpResponse.json({ code: 'LLM_NOT_CONFIGURED', message: 'No AI provider is configured' }, { status: 409 })));
    renderWizard({ draft: draftOf([ref('orders')], { step: 'generate' }) });
    const start = await screen.findByRole('button', { name: 'Generate' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);

    expect(await screen.findByRole('alert')).toHaveTextContent('No AI provider is set up. Ask an administrator to add one.');
    expect(screen.queryByRole('list', { name: 'Steps of the run' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate' })).toBeInTheDocument();
    expect(log.drafts.size).toBe(1);
  });
});
