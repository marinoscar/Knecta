import { Navigate, useLocation } from 'react-router-dom';

import { SettingsHub } from '../../components/settings/SettingsHub';
import { useLlmModels } from '../../hooks/useLlmModels';
import { AI_MODEL_SETTINGS_PATH, USER_SETTINGS_HUB_SUBTITLE, USER_SETTINGS_HUB_TITLE, USER_SETTINGS_SECTIONS } from '../../config/userSettingsSections';

/** Old in-page anchors of the tabbed settings page, and the card page each became. */
const LEGACY_ANCHORS: Record<string, string> = {
  '#theme': '/settings/appearance',
  '#profile': '/settings/profile',
};

/** `/settings`: the per-user settings hub. */
export default function UserSettingsHubPage() {
  const { hash } = useLocation();
  const { models } = useLlmModels();
  // With one model there is nothing to choose
  const sections =
    models.length > 1
      ? USER_SETTINGS_SECTIONS
      : USER_SETTINGS_SECTIONS.map((s) => ({ ...s, cards: s.cards.filter((c) => c.path !== AI_MODEL_SETTINGS_PATH) }));
  const legacy = LEGACY_ANCHORS[hash];
  if (legacy) return <Navigate to={legacy} replace />;
  return <SettingsHub sections={sections} title={USER_SETTINGS_HUB_TITLE} subtitle={USER_SETTINGS_HUB_SUBTITLE} />;
}
