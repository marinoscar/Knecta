import { ValueIndexSettingsForm } from '../../components/admin/ValueIndexSettingsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/value-index`: the Data Agent's value index switch and limits (DA2.14). */
export default function ValueIndexSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/value-index" width="default">
      {({ settings, disabled, save }) => (
        <ValueIndexSettingsForm
          settings={settings.dataAgent?.valueIndex}
          onSave={(valueIndex) => save('dataAgent', { valueIndex })}
          disabled={disabled}
        />
      )}
    </SystemSettingsFrame>
  );
}
