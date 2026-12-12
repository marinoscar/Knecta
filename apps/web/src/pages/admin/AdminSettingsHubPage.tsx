import { SettingsHub } from '../../components/settings/SettingsHub';
import { ADMIN_HUB_SUBTITLE, ADMIN_HUB_TITLE, ADMIN_SECTIONS } from '../../config/adminSections';

/** `/admin/settings`: the administration hub. */
export default function AdminSettingsHubPage() {
  return <SettingsHub sections={ADMIN_SECTIONS} title={ADMIN_HUB_TITLE} subtitle={ADMIN_HUB_SUBTITLE} />;
}
