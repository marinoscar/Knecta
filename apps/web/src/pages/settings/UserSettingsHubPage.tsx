import { Navigate, useLocation } from 'react-router-dom';

import { SettingsHub } from '../../components/settings/SettingsHub';
import { USER_SETTINGS_HUB_SUBTITLE, USER_SETTINGS_HUB_TITLE, USER_SETTINGS_SECTIONS } from '../../config/userSettingsSections';

/** Old in-page anchors of the tabbed settings page, and the card page each became. */
const LEGACY_ANCHORS: Record<string, string> = {
  '#theme': '/settings/appearance',
  '#profile': '/settings/profile',
};

/** `/settings`: the per-user settings hub. */
export default function UserSettingsHubPage() {
  const { hash } = useLocation();
  const legacy = LEGACY_ANCHORS[hash];
  if (legacy) return <Navigate to={legacy} replace />;
  return <SettingsHub sections={USER_SETTINGS_SECTIONS} title={USER_SETTINGS_HUB_TITLE} subtitle={USER_SETTINGS_HUB_SUBTITLE} />;
}
