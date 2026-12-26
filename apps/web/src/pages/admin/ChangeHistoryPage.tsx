import { ChangeHistoryForm } from '../../components/admin/ChangeHistoryForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/change-history`: how long the versions of models and ontologies are kept, and what is stored (#1172). */
export default function ChangeHistoryPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/change-history" width="default" panel={false}>
      {({ settings, disabled, save }) => (
        <ChangeHistoryForm settings={settings.changeHistory} onSave={(value) => save('changeHistory', value)} disabled={disabled} />
      )}
    </SystemSettingsFrame>
  );
}
