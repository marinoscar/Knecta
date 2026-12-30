import { Stack } from '@mui/material';

import { AccessReviewList } from '../../components/admin/access-review/AccessReviewList';
import { AccessSwitches } from '../../components/admin/access-review/AccessSwitches';
import { useAccessExport } from '../../components/admin/access-review/useAccessExport';
import { useAccessReviewAddress } from '../../components/admin/access-review/useAccessReviewAddress';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { ACCESS_REVIEW_PATH, ADMIN_SECTIONS } from '../../config/adminSections';
import { ADMIN_BACK } from './AdminSettingsPage';

/** `/admin/settings/access-review`: the access switches, and who can reach what. */
export default function AccessReviewPage() {
  const address = useAccessReviewAddress();
  const { action, note, feedback } = useAccessExport(address.filters);
  return (
    <SettingsPage card={settingsCard(ADMIN_SECTIONS, ACCESS_REVIEW_PATH)} back={ADMIN_BACK} width="wide" actions={[action]}>
      <Stack spacing={2}>
        {note}
        <AccessSwitches />
        <AccessReviewList address={address} />
      </Stack>
      {feedback}
    </SettingsPage>
  );
}
