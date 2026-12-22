import { Divider } from '@mui/material';

import { AgentConfigSettings } from '../../components/admin/AgentConfigSettings';
import { DiagnosticsSettingsForm } from '../../components/admin/DiagnosticsSettingsForm';
import { LiveActivitySettingsForm } from '../../components/admin/LiveActivitySettingsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/agents`: per-provider parameters of the two agents, each under its own h6 title, and the Data Agent's live activity and diagnostics. */
export default function AgentConfigPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/agents">
      {({ settings, disabled, save, saveAgentConfig }) => (
        <>
          <AgentConfigSettings
            agentKey="dataAgent"
            agentDisplayName="Data Agent"
            settings={settings}
            onSave={(configs) => saveAgentConfig('dataAgent', configs)}
            disabled={disabled}
          />
          <Divider sx={{ my: 4 }} />
          <LiveActivitySettingsForm
            activity={settings.dataAgent?.activity}
            llm={settings.dataAgent?.llm}
            // Only these two blocks: the API merges them key by key over the stored Data Agent settings.
            onSave={(value) => save('dataAgent', value)}
            disabled={disabled}
          />
          <Divider sx={{ my: 4 }} />
          <DiagnosticsSettingsForm
            settings={settings.dataAgent?.diagnostics}
            // Only this block: the API merges it key by key over the stored Data Agent settings.
            onSave={(diagnostics) => save('dataAgent', { diagnostics })}
            disabled={disabled}
          />
          <Divider sx={{ my: 4 }} />
          <AgentConfigSettings
            agentKey="semanticModel"
            agentDisplayName="Semantic Model Agent"
            settings={settings}
            onSave={(configs) => saveAgentConfig('semanticModel', configs)}
            disabled={disabled}
          />
        </>
      )}
    </SystemSettingsFrame>
  );
}
