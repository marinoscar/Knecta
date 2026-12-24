import { SemanticModelSettingsForm } from '../../components/admin/SemanticModelSettingsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/semantic-models`: how semantic models are generated; for now the domain suggestion (SMQ.21, #484). */
export default function SemanticModelSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/semantic-models" width="default">
      {({ settings, disabled, save }) => (
        <SemanticModelSettingsForm
          domains={settings.semanticModel?.domains}
          // Only the domains block: the API merges it over the stored semantic model settings.
          onSave={(domains) => save('semanticModel', { domains })}
          disabled={disabled}
          queryDatasets={settings.semanticModel?.queryDatasets}
          onSaveQueryDatasets={(queryDatasets) => save('semanticModel', { queryDatasets })}
        />
      )}
    </SystemSettingsFrame>
  );
}
