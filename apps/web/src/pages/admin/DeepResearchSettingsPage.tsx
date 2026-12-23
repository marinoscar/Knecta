import { DeepResearchSettingsForm } from '../../components/admin/DeepResearchSettingsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/deep-research`: the limits of the Data Agent's Deep research runs (DRD.1, #447). */
export default function DeepResearchSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/deep-research" width="default">
      {({ settings, disabled, save }) => (
        <DeepResearchSettingsForm
          settings={settings.dataAgent?.research}
          // Only the research block: the API merges it over the stored Data Agent settings.
          onSave={(research) => save('dataAgent', { research })}
          disabled={disabled}
        />
      )}
    </SystemSettingsFrame>
  );
}
