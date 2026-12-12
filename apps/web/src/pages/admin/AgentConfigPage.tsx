import { Divider } from '@mui/material';

import { AgentConfigSettings } from '../../components/admin/AgentConfigSettings';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/agents`: per-provider parameters of the two agents, each under its own h6 title. */
export default function AgentConfigPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/agents">
      {({ settings, disabled, saveAgentConfig }) => (
        <>
          <AgentConfigSettings
            agentKey="dataAgent"
            agentDisplayName="Data Agent"
            settings={settings}
            onSave={(configs) => saveAgentConfig('dataAgent', configs)}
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
