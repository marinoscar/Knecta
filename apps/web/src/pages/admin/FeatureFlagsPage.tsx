import { FeatureFlagsList } from '../../components/admin/FeatureFlagsList';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/feature-flags`: features switched on or off for everyone. */
export default function FeatureFlagsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/feature-flags">
      {({ settings, disabled, save }) => (
        <FeatureFlagsList flags={settings.features} onSave={(features) => save('features', features)} disabled={disabled} />
      )}
    </SystemSettingsFrame>
  );
}
