// Administration → Sample data (#1007): every state of the install and removal,
// what a refused request says, and what a person without the permissions sees.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { errorText } from '../../../components/sample-data/sampleDataText';
import { POLL_MS } from '../../../hooks/usePolling';
import { HOME_ONTOLOGY_STORAGE_KEY } from '../../../pages/HomePage';
import SampleDataPage from '../../../pages/admin/SampleDataPage';
import type { SampleDataView } from '../../../types/sampleData';
import { aiBudget, nearBudget, serveBudget } from '../../helpers/aiBudget';
import { failedSampleJob, sampleData, sampleJob } from '../../helpers/sampleData';
import { server } from '../../mocks/server';
import { mockAdminUser, render } from '../../utils/test-utils';

const ALL = [
  'system_settings:read', 'system_settings:write', 'connections:read', 'connections:write', 'connections:delete', 'semantic_models:read',
  'semantic_models:write', 'semantic_models:delete', 'ontologies:read', 'ontologies:write', 'ontologies:delete', 'data_agent:write',
];
const SQL = 'ALTER ROLE knecta CREATEDB CREATEROLE;';

let current: SampleDataView | 'fails';
let asked: string[];
/** What a request to install or remove answers. */
let answer: { status: number; body: unknown };

beforeEach(() => {
  asked = [];
  const start = (what: string) => () => {
    asked.push(what);
    if (answer.status === 202) current = answer.body as SampleDataView;
    return HttpResponse.json(answer.status === 202 ? { data: answer.body } : answer.body as object, { status: answer.status });
  };
  server.use(
    http.get('*/api/sample-data', () => {
      asked.push('get');
      return current === 'fails' ? HttpResponse.json({ message: 'It broke' }, { status: 500 }) : HttpResponse.json({ data: current });
    }),
    http.post('*/api/sample-data/install', start('install')),
    http.delete('*/api/sample-data', start('remove')),
  );
});
afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

async function open(view: SampleDataView, permissions = ALL) {
  current = view;
  render(<SampleDataPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions } } });
  await screen.findByRole('region', { name: 'Adventure Works' });
  return userEvent.setup();
}
const refuse = (code: string, details?: unknown) => (answer = { status: 409, body: { code, message: `api: ${code}`, details } });
const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();

describe('not installed', () => {
  it('says what it gives, where it comes from and what it costs, and installs', async () => {
    const user = await open(sampleData('not_installed'));
    const about = screen.getByRole('region', { name: 'Adventure Works' });
    expect(about).toHaveTextContent('About 22 MB from GitHub (raw.githubusercontent.com)');
    expect(about).toHaveTextContent('knecta_sample_adventureworks');
    expect(about).toHaveTextContent('No chat model is called.');
    expect(about).toHaveTextContent('MIT');
    expect(within(about).getByRole('link', { name: 'github.com/microsoft/sql-server-samples' })).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByText(/No OpenAI key is set up/)).toBeNull();

    answer = { status: 202, body: sampleData('installing', { progress: sampleJob('install', 'download', { done: 0, total: 13 }) }) };
    await user.click(button('Install sample data'));
    expect(await screen.findByRole('region', { name: 'Installing the sample data' })).toBeInTheDocument();
    noButton('Install sample data');
    noButton('Remove');
  });

  it('says before the install what is left out without an OpenAI key', async () => {
    await open(sampleData('not_installed', { embeddingsAvailable: false }));
    expect(screen.getByText(/No OpenAI key is set up \(OPENAI_API_KEY\)/)).toBeInTheDocument();
    expect(button('Install sample data')).toBeEnabled();
  });

  it('shows the SQL of a missing privilege, and checks again', async () => {
    const user = await open(sampleData('not_installed', { blocker: { code: 'insufficient_privilege', missing: ['CREATEDB'], adminSql: SQL } }));
    expect(screen.getByLabelText('SQL for a PostgreSQL administrator')).toHaveTextContent(SQL);
    expect(button('Copy SQL for a PostgreSQL administrator')).toBeInTheDocument();
    noButton('Install sample data');

    current = sampleData('not_installed');
    await user.click(button('Check again'));
    expect(await screen.findByRole('button', { name: 'Install sample data' })).toBeInTheDocument();
    expect(asked).toEqual(['get', 'get']);
  });

  it('says that a database of that name is not its own', async () => {
    await open(sampleData('not_installed', { blocker: { code: 'database_exists', missing: [], adminSql: null } }));
    expect(screen.getByText(/named knecta_sample_adventureworks exists already, and Knecta did not create it/)).toBeInTheDocument();
    expect(screen.queryByLabelText('SQL for a PostgreSQL administrator')).toBeNull();
    noButton('Install sample data');
  });

  it('shows a blocker that only the request to install found', async () => {
    const user = await open(sampleData('not_installed'));
    refuse('INSUFFICIENT_PRIVILEGE', { missing: ['CREATEDB'], adminSql: SQL });
    await user.click(button('Install sample data'));
    expect(await screen.findByLabelText('SQL for a PostgreSQL administrator')).toHaveTextContent(SQL);
    expect(screen.queryByText(/api:/)).toBeNull();
  });

  it('says in plain words that the name of the model is taken', async () => {
    const user = await open(sampleData('not_installed'));
    refuse('SEMANTIC_MODEL_NAME_TAKEN');
    await user.click(button('Install sample data'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another semantic model has the name of the sample.');
  });

  it('says that the daily AI budget is used up, and can be asked again', async () => {
    const user = await open(sampleData('not_installed'));
    const { limit, used, resetsAt } = aiBudget();
    const message = "You reached today's AI budget. You can try again at 12:00 AM UTC.";
    answer = { status: 429, body: { code: 'TOKEN_BUDGET_EXCEEDED', message, details: { limit, used, resetsAt } } };
    await user.click(button('Install sample data'));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    await waitFor(() => expect(button('Install sample data')).toBeEnabled());
  });

  it('follows the install that someone else started', async () => {
    const user = await open(sampleData('not_installed'));
    refuse('SAMPLE_DATA_BUSY');
    current = sampleData('installing', { progress: sampleJob('install', 'verify') });
    await user.click(button('Install sample data'));
    expect(await screen.findByRole('region', { name: 'Installing the sample data' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('while it works', () => {
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('shows the steps with their counts', async () => {
    await open(sampleData('installing', { progress: sampleJob('install', 'load_data', { done: 5, total: 13 }) }));
    const card = screen.getByRole('region', { name: 'Installing the sample data' });
    expect(within(card).getByRole('status')).toHaveTextContent('Step 4 of 8: Load the data');
    expect(within(card).getByText('5 of 13 tables')).toBeInTheDocument();
    expect(within(card).getAllByText('Done')).toHaveLength(3);
    expect(within(card).getByText(/You can leave this page/)).toBeInTheDocument();
  });

  it('follows it to the end, and says that it is installed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open(sampleData('installing', { progress: sampleJob('install', 'add_questions', { done: 39, total: 40 }) }));
    current = sampleData('ready');
    await tick(POLL_MS);
    expect(await screen.findByText('Sample data installed')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Installed' })).toBeInTheDocument();
    const before = asked.length;
    await tick(POLL_MS * 5);
    expect(asked).toHaveLength(before);
  });

  it('keeps the steps when the connection is lost', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open(sampleData('installing', { progress: sampleJob('install', 'verify') }));
    current = 'fails';
    await tick(60_000);
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Installing the sample data' })).toBeInTheDocument();
    expect(screen.queryByText('It broke')).toBeNull();
  });

  it('follows a removal until nothing is left', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open(sampleData('removing', { progress: sampleJob('remove', 'delete_model') }));
    expect(screen.getByRole('region', { name: 'Removing the sample data' })).toHaveTextContent('Step 2 of 4');
    current = sampleData('not_installed');
    await tick(POLL_MS);
    expect(await screen.findByText('Sample data removed')).toBeInTheDocument();
    expect(button('Install sample data')).toBeInTheDocument();
  });
});

describe('failed', () => {
  it('says where the install stopped and why, and tries again', async () => {
    const user = await open(sampleData('failed', { errorCode: 'download_failed', progress: failedSampleJob('install', 'download', 'download_failed', { done: 5, total: 13 }) }));
    const card = screen.getByRole('region', { name: 'Installing the sample data' });
    expect(card).toHaveTextContent('The install stopped at step 1');
    expect(card).toHaveTextContent('The download did not finish.');
    expect(card).toHaveTextContent('Stopped at 5 of 13 files');
    expect(card).not.toHaveTextContent('download_failed');
    expect(button('Remove')).toBeInTheDocument();

    answer = { status: 202, body: sampleData('installing', { progress: sampleJob('install', 'download') }) };
    await user.click(button('Try again'));
    await waitFor(() => expect(asked).toContain('install'));
  });

  it('asks for the privilege before it can be tried again', async () => {
    await open(sampleData('failed', { progress: failedSampleJob('install', 'create_database', 'insufficient_privilege'), blocker: { code: 'insufficient_privilege', missing: ['CREATEDB'], adminSql: SQL } }));
    expect(screen.getByLabelText('SQL for a PostgreSQL administrator')).toHaveTextContent(SQL);
    expect(button('Check again')).toBeInTheDocument();
    noButton('Try again');
  });

  it('goes on with a removal that stopped', async () => {
    const user = await open(sampleData('failed', { progress: failedSampleJob('remove', 'drop_database', 'internal') }));
    expect(screen.getByRole('region', { name: 'Removing the sample data' })).toHaveTextContent('The removal stopped at step 4');
    noButton('Remove');
    answer = { status: 202, body: sampleData('removing', { progress: sampleJob('remove', 'drop_database') }) };
    await user.click(button('Try again'));
    await waitFor(() => expect(asked).toContain('remove'));
    expect(asked).not.toContain('install');
  });

  describe('at the daily AI budget (#1043)', () => {
    const CODE = 'TOKEN_BUDGET_EXCEEDED';
    const stopped = () => sampleData('failed', { errorCode: CODE, progress: failedSampleJob('install', 'add_questions', CODE, { done: 12, total: 40 }) });

    it('says why the install stopped; only the removal is open until the budget is', async () => {
      serveBudget(aiBudget());
      await open(stopped());
      const card = screen.getByRole('region', { name: 'Installing the sample data' });
      expect(card).toHaveTextContent('The install stopped at step 8');
      expect(within(card).getByRole('status')).toHaveTextContent("Stopped. It stopped because you reached today's AI budget. You can retry at 12:00 AM UTC.");
      expect(card).toHaveTextContent('Stopped at 12 of 40 questions');
      expect(card).not.toHaveTextContent(CODE);
      await waitFor(() => expect(button('Try again')).toBeDisabled());
      expect(button('Try again')).toHaveAccessibleDescription('You can retry at 12:00 AM UTC.');
      expect(button('Remove')).toBeEnabled();
    });

    it('goes on once the budget is open again', async () => {
      const served = serveBudget(nearBudget());
      const user = await open(stopped());
      await waitFor(() => expect(served.reads).toBe(1));
      answer = { status: 202, body: sampleData('installing', { progress: sampleJob('install', 'add_questions') }) };
      await user.click(button('Try again'));
      await waitFor(() => expect(asked).toContain('install'));
    });
  });

  it('has a sentence for every code, and none shows its code', () => {
    const general = errorText('something_new');
    for (const code of [
      'download_failed', 'checksum_mismatch', 'row_count_mismatch', 'insufficient_privilege', 'database_exists', 'login_can_write', 'model_name_taken',
      'model_refused', 'embeddings_incomplete', 'ontology_failed', 'questions_refused', 'in_use', 'interrupted', 'TOKEN_BUDGET_EXCEEDED',
    ]) {
      expect(errorText(code)).not.toBe(general);
      expect(errorText(code)).not.toMatch(/_/);
    }
    expect(errorText('constructor')).toBe(general);
  });
});

describe('installed', () => {
  it('links to each part, and makes the sample what home asks', async () => {
    const user = await open(sampleData('ready'));
    const links = within(screen.getByRole('region', { name: 'Installed' })).getAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/connections?connection=c-9', '/semantic-models/m-9', '/ontologies/o-9', '/']);
    noButton('Finish installing');
    noButton('Install sample data');
    await user.click(screen.getByRole('link', { name: 'Ask a question' }));
    expect(window.localStorage.getItem(HOME_ONTOLOGY_STORAGE_KEY)).toBe('o-9');
  });

  it('without an OpenAI key says what is missing, and cannot finish yet', async () => {
    await open(sampleData('ready', { complete: false, embeddingsAvailable: false, ontology: null, questionsAdded: 0 }));
    expect(screen.getByText(/Set OPENAI_API_KEY for the Knecta API/)).toBeInTheDocument();
    expect(button('Finish installing')).toBeDisabled();
    expect(screen.queryByRole('link', { name: 'Ask a question' })).toBeNull();
    expect(screen.getByText('Not there')).toBeInTheDocument();
  });

  it('finishes the install once there is a key', async () => {
    const user = await open(sampleData('ready', { complete: false, questionsAdded: 12 }));
    expect(screen.getByText('The sample is not complete: 12 of 40 verified questions are there.')).toBeInTheDocument();
    answer = { status: 202, body: sampleData('installing', { progress: sampleJob('install', 'add_questions') }) };
    await user.click(button('Finish installing'));
    await waitFor(() => expect(asked).toContain('install'));
  });

  it('asks before it removes, and says what goes', async () => {
    const user = await open(sampleData('ready'));
    await user.click(button('Remove'));
    let dialog = await screen.findByRole('dialog', { name: 'Remove the sample data?' });
    for (const part of ['The database', 'The connection', 'every change made to it', 'every person’s chats', 'verified questions']) expect(dialog).toHaveTextContent(part);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(asked).toEqual(['get']);

    await user.click(button('Remove'));
    dialog = await screen.findByRole('dialog');
    answer = { status: 202, body: sampleData('removing', { progress: sampleJob('remove', 'delete_ontology') }) };
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByRole('region', { name: 'Removing the sample data' })).toBeInTheDocument();
  });

  const confirmRemoval = async (view = sampleData('ready')) => {
    const user = await open(view);
    await user.click(button('Remove'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
  };

  it('lists with links what else uses the sample', async () => {
    refuse('SAMPLE_DATA_IN_USE', { semanticModels: [{ id: 'm-7', name: 'Ventas' }], ontologies: [{ id: 'o-7', name: 'Compras' }] });
    await confirmRemoval();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Nothing was removed');
    expect(within(alert).getByRole('link', { name: 'Ventas' })).toHaveAttribute('href', '/semantic-models/m-7');
    expect(within(alert).getByRole('link', { name: 'Compras' })).toHaveAttribute('href', '/ontologies/o-7');
    fireEvent.click(within(alert).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['RUN_IN_PROGRESS', /A run of the sample’s semantic model is still going/],
    ['BENCHMARK_RUNNING', /A benchmark on the sample’s ontology is queued or running/],
  ])('says why a removal must wait: %s', async (code, text) => {
    refuse(code);
    await confirmRemoval();
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });
});

describe('without the permissions', () => {
  const READER = ['system_settings:read'];

  it('shows the sample and no button', async () => {
    await open(sampleData('not_installed'), READER);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/You can view this page, but not install or remove/)).toBeInTheDocument();
  });

  it('shows names in place of links it may not open', async () => {
    await open(sampleData('ready', { complete: false, questionsAdded: 3 }), READER);
    const installed = screen.getByRole('region', { name: 'Installed' });
    expect(within(installed).getAllByText('Adventure Works (sample)')).toHaveLength(3);
    expect(within(installed).queryByRole('link')).toBeNull();
    noButton('Finish installing');
    noButton('Remove');
  });

  it('needs every permission of the route, not some', async () => {
    await open(sampleData('ready'), ALL.filter((p) => p !== 'ontologies:delete'));
    noButton('Remove');
  });
});

it('says that the page could not be loaded, and tries again', async () => {
  current = 'fails';
  render(<SampleDataPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions: ALL } } });
  expect(await screen.findByRole('alert')).toHaveTextContent('It broke');
  current = sampleData('not_installed');
  fireEvent.click(button('Retry'));
  expect(await screen.findByRole('button', { name: 'Install sample data' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});
