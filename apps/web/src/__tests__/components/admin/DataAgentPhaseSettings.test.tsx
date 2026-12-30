import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import { AgentConfigSettings } from '../../../components/admin/AgentConfigSettings';
import type { LLMProviderInfo, SystemSettings } from '../../../types';
import * as api from '../../../services/api';

vi.mock('../../../services/api', () => ({
  getLlmProviders: vi.fn(),
}));

const providers: LLMProviderInfo[] = [
  { id: 'p1', type: 'openai', name: 'OpenAI', enabled: true, isDefault: true, model: 'gpt-5.2' },
];

function settingsWith(openai: Record<string, unknown>): SystemSettings {
  return {
    ui: { allowUserThemeOverride: true },
    features: {},
    agentConfigs: { dataAgent: { openai }, semanticModel: {} },
    updatedAt: new Date().toISOString(),
    updatedBy: null,
    version: 1,
  };
}

describe('Data Agent per-phase settings (DA2.9)', () => {
  const onSave = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    onSave.mockResolvedValue(undefined);
    vi.mocked(api.getLlmProviders).mockResolvedValue({ providers });
  });

  it('shows a collapsed "Advanced: per phase" section, with the phases of each agent', async () => {
    const { unmount } = render(
      <AgentConfigSettings agentKey="dataAgent" agentDisplayName="Data Agent" settings={settingsWith({})} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    const summary = await screen.findByRole('button', { name: /Advanced: per phase/i });
    expect(summary).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Using defaults')).toBeInTheDocument();
    unmount();

    render(
      <AgentConfigSettings agentKey="semanticModel" agentDisplayName="Semantic Model Agent" settings={settingsWith({})} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    await screen.findByText('Semantic Model Agent Configuration');
    // The semantic model agent lists its own phases, the query draft (#672) among them
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Advanced: per phase/i }));
    expect(await screen.findByLabelText('Query draft model')).toBeInTheDocument();
    expect(screen.getByLabelText('Describe model')).toBeInTheDocument();
    expect(screen.queryByLabelText('Router model')).not.toBeInTheDocument();
  });

  it('saves the model of the query draft phase under the semantic model agent', async () => {
    const user = userEvent.setup();
    render(
      <AgentConfigSettings agentKey="semanticModel" agentDisplayName="Semantic Model Agent" settings={settingsWith({})} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    await user.click(await screen.findByRole('button', { name: /Advanced: per phase/i }));
    await user.type(await screen.findByLabelText('Query draft model'), 'gpt-5.2-mini');
    await user.click(screen.getByRole('button', { name: /Save/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(JSON.stringify(onSave.mock.calls[0])).toContain('"queryDraft":{"model":"gpt-5.2-mini"}');
  });

  it('saves a phase effort under phases, and has no model field for the Data Agent (#1391)', async () => {
    const user = userEvent.setup();
    render(
      <AgentConfigSettings agentKey="dataAgent" agentDisplayName="Data Agent" settings={settingsWith({ temperature: 0 })} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );

    await user.click(await screen.findByRole('button', { name: /Advanced: per phase/i }));
    expect(screen.queryByLabelText('SQL and analysis code model')).not.toBeInTheDocument();

    await user.click(screen.getByLabelText('Explainer effort'));
    await user.click(within(screen.getByRole('listbox')).getByText('Low'));

    await user.click(screen.getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({
        openai: {
          temperature: 0,
          phases: {
            explainer: { reasoningLevel: 'low' },
          },
        },
      });
    });
  });

  it('lists the OpenAI effort values with a default entry per phase', async () => {
    const user = userEvent.setup();
    render(
      <AgentConfigSettings agentKey="dataAgent" agentDisplayName="Data Agent" settings={settingsWith({})} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    await user.click(await screen.findByRole('button', { name: /Advanced: per phase/i }));
    await user.click(screen.getByLabelText('Verifier effort'));
    const list = within(screen.getByRole('listbox'));
    expect(list.getByText('Default (low)')).toBeInTheDocument();
    for (const label of ['None', 'Minimal', 'Low', 'Medium', 'High', 'Extra high', 'Max']) {
      expect(list.getByText(label)).toBeInTheDocument();
    }
  });

  it('"Reset to defaults" clears every phase override', async () => {
    const user = userEvent.setup();
    render(
      <AgentConfigSettings
        agentKey="dataAgent"
        agentDisplayName="Data Agent"
        settings={settingsWith({ phases: { sql: { reasoningLevel: 'high' }, router: { reasoningLevel: 'low' } } })}
        onSave={onSave}
      />,
      { wrapperOptions: { user: mockAdminUser } },
    );

    expect(await screen.findByText('2 phases customised')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Advanced: per phase/i }));
    await user.click(screen.getByRole('button', { name: /Reset to defaults/i }));
    expect(screen.getByText('Using defaults')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Save Changes/i }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({ openai: { phases: {} } });
    });
  });

  it('shows no effort control for providers without one', async () => {
    vi.mocked(api.getLlmProviders).mockResolvedValue({
      providers: [{ id: 'p2', type: 'databricks', name: 'Databricks', enabled: true, isDefault: true, model: 'endpoint' }],
    });
    const user = userEvent.setup();
    render(
      <AgentConfigSettings agentKey="dataAgent" agentDisplayName="Data Agent" settings={settingsWith({})} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    await user.click(await screen.findByRole('button', { name: /Advanced: per phase/i }));
    expect(screen.getAllByText('No effort setting for this provider')).toHaveLength(10);
    expect(screen.queryByLabelText('Router effort')).not.toBeInTheDocument();
  });

  it('lists the Deep research phases with their default effort (DRD.1)', async () => {
    const user = userEvent.setup();
    render(
      <AgentConfigSettings agentKey="dataAgent" agentDisplayName="Data Agent" settings={settingsWith({})} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    await user.click(await screen.findByRole('button', { name: /Advanced: per phase/i }));
    expect(screen.getAllByText('Deep research only')).toHaveLength(3);

    await user.click(screen.getByLabelText('Research scope effort'));
    expect(within(screen.getByRole('listbox')).getByText('Default (provider setting)')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByLabelText('Research reflection effort'));
    expect(within(screen.getByRole('listbox')).getByText('Default (low)')).toBeInTheDocument();
  });

  it('saves a research phase override under phases', async () => {
    const user = userEvent.setup();
    render(
      <AgentConfigSettings agentKey="dataAgent" agentDisplayName="Data Agent" settings={settingsWith({})} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    await user.click(await screen.findByRole('button', { name: /Advanced: per phase/i }));
    await user.click(screen.getByLabelText('Research scope effort'));
    await user.click(within(screen.getByRole('listbox')).getByText('High'));
    await user.click(screen.getByLabelText('Research reflection effort'));
    await user.click(within(screen.getByRole('listbox')).getByText('Minimal'));
    await user.click(screen.getByRole('button', { name: /Save Changes/i }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({
        openai: {
          phases: {
            research_scope: { reasoningLevel: 'high' },
            research_reflect: { reasoningLevel: 'minimal' },
          },
        },
      });
    });
  });

  it('shows short labels that fit a phone, and names each field with its phase (#859)', async () => {
    const user = userEvent.setup();
    render(
      <AgentConfigSettings agentKey="dataAgent" agentDisplayName="Data Agent" settings={settingsWith({})} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    await user.click(await screen.findByRole('button', { name: /Advanced: per phase/i }));
    const effort = screen.getByRole('combobox', { name: 'Research investigation effort' });
    expect(screen.queryByText('Research investigation effort')).not.toBeInTheDocument();
    await user.click(effort);
    expect(within(screen.getByRole('listbox')).getByText('Default (provider setting)')).toBeInTheDocument();
  });

  it('keeps a model stored for a Data Agent phase before #1391, without counting it', async () => {
    const user = userEvent.setup();
    render(
      <AgentConfigSettings agentKey="dataAgent" agentDisplayName="Data Agent" settings={settingsWith({ phases: { sql: { model: 'gpt-old' } } })} onSave={onSave} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    expect(await screen.findByText('Using defaults')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Advanced: per phase/i }));
    await user.click(screen.getByLabelText('SQL and analysis code effort'));
    await user.click(within(screen.getByRole('listbox')).getByText('Medium'));
    await user.click(screen.getByRole('button', { name: /Save Changes/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ openai: { phases: { sql: { model: 'gpt-old', reasoningLevel: 'medium' } } } }));
  });
});
