import { Chip } from '@mui/material';
import { NotificationsPausedOutlined as SnoozedIcon } from '@mui/icons-material';
import type { DoctorFinding } from '../../../services/ontologyDoctor';
import { formatDayMonth, useDisplayTimeZone } from '../../../ui';

/** "New" (not in the check-up before) and "Acknowledged until 30 Dec", beside the severity of a finding. */
export function DoctorFindingMarks({ finding }: { finding: Pick<DoctorFinding, 'isNew' | 'acknowledged'> }) {
  const timeZone = useDisplayTimeZone();
  return (
    <>
      {finding.isNew && <Chip size="small" color="secondary" variant="outlined" label="New" title="Not in the check-up before this one" />}
      {finding.acknowledged && (
        <Chip size="small" variant="outlined" icon={<SnoozedIcon aria-hidden />} label={`Acknowledged until ${formatDayMonth(finding.acknowledged.until, undefined, { timeZone })}`} />
      )}
    </>
  );
}
