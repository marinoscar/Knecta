import { Divider, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import { AgentConfigSettings } from '../../components/admin/AgentConfigSettings';
import { CompetingMeasuresGuardForm } from '../../components/admin/CompetingMeasuresGuardForm';
import { DatasetsOnlyGuardForm } from '../../components/admin/DatasetsOnlyGuardForm';
import { LiveActivitySettingsForm } from '../../components/admin/LiveActivitySettingsForm';
import { PartialAnswerGuardForm } from '../../components/admin/PartialAnswerGuardForm';
import { PeriodCoverageGuardForm } from '../../components/admin/PeriodCoverageGuardForm';
import { ANSWERS_SETTINGS_PATH } from '../../components/answers/paths';
import { usePermissions } from '../../hooks/usePermissions';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/agents`: per-provider parameters of the two agents, each under its own h6 title, and the Data Agent's live activity and its competing measures, datasets-only, period coverage and partial answer guards. */
export default function AgentConfigPage() {
  const canOpenAnswers = usePermissions().hasPermission('data_agent:diagnostics');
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
          <CompetingMeasuresGuardForm
            settings={settings.dataAgent?.guards?.competingMeasures}
            // Only this guard: the API merges guards one by one over the stored ones.
            onSave={(competingMeasures) => save('dataAgent', { guards: { competingMeasures } })}
            disabled={disabled}
          />
          <Divider sx={{ my: 4 }} />
          <DatasetsOnlyGuardForm
            settings={settings.dataAgent?.guards?.datasetsOnly}
            // Only this guard: the API merges guards one by one over the stored ones.
            onSave={(datasetsOnly) => save('dataAgent', { guards: { datasetsOnly } })}
            disabled={disabled}
          />
          <Divider sx={{ my: 4 }} />
          <PeriodCoverageGuardForm
            settings={settings.dataAgent?.guards?.periodCoverage}
            onSave={(periodCoverage) => save('dataAgent', { guards: { periodCoverage } })}
            disabled={disabled}
          />
          <Divider sx={{ my: 4 }} />
          <PartialAnswerGuardForm
            settings={settings.dataAgent?.guards?.partialAnswer}
            onSave={(partialAnswer) => save('dataAgent', { guards: { partialAnswer } })}
            disabled={disabled}
          />
          <Divider sx={{ my: 4 }} />
          {/* The diagnostics settings moved to Answers (ANS.9, #980), whose card needs its own permission. */}
          <Typography variant="body2" color="text.secondary">
            The settings for reading answers, feedback in chats, diagnostics downloads and how long the history is kept are in{' '}
            {canOpenAnswers ? (
              <Link component={RouterLink} to={ANSWERS_SETTINGS_PATH}>
                Answers › Settings
              </Link>
            ) : (
              'Answers › Settings'
            )}
            .
          </Typography>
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
