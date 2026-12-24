import { SemanticModelSettingsForm } from '../../components/admin/SemanticModelSettingsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/semantic-models`: how semantic models are generated: the domain suggestion (SMQ.21, #484), relationships between connections (SMC.10, #645) and how long the traces of AI suggestions and drafts are kept (#741). */
export default function SemanticModelSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/semantic-models" width="default">
      {({ settings, disabled, save }) => (
        <SemanticModelSettingsForm
          domains={settings.semanticModel?.domains}
          crossSource={settings.semanticModel?.crossSource}
          traces={settings.semanticModel?.traces}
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
