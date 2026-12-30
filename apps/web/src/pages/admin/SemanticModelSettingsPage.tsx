import { SemanticModelSettingsForm } from '../../components/admin/SemanticModelSettingsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/semantic-models`: how semantic models are generated: which rows are profiled (#1345), learning from views, SQL files (#1347) and query history (#1349), the domain suggestion (SMQ.21, #484), relationships between connections (SMC.10, #645), how long the traces of AI suggestions and drafts are kept (#741) and the limits of a model call: time (#828) and output tokens (#845); what a context file may be (#1337) and how much of a context one call reads (#1339). */
export default function SemanticModelSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/semantic-models" width="default">
      {({ settings, disabled, save }) => (
        <SemanticModelSettingsForm
          profiling={settings.semanticModel?.profiling}
          evidence={settings.semanticModel?.evidence}
          domains={settings.semanticModel?.domains}
          crossSource={settings.semanticModel?.crossSource}
          traces={settings.semanticModel?.traces}
          llm={settings.semanticModel?.llm}
          contextFiles={settings.semanticModel?.context?.files}
          wholeShare={settings.semanticModel?.context?.wholeShare}
          callShare={settings.semanticModel?.context?.callShare}
          // Only what changed: the API merges it over the stored semantic model settings.
          onSave={(changes) => save('semanticModel', changes)}
          disabled={disabled}
          queryDatasets={settings.semanticModel?.queryDatasets}
          onSaveQueryDatasets={(queryDatasets) => save('semanticModel', { queryDatasets })}
        />
      )}
    </SystemSettingsFrame>
  );
}
