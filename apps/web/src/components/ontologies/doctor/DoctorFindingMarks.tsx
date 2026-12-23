import { Chip } from '@mui/material';
import { NotificationsPausedOutlined as SnoozedIcon } from '@mui/icons-material';
import type { DoctorFinding } from '../../../services/ontologyDoctor';
import { formatDay } from './doctorTime';

/** "New" (not in the check-up before) and "Acknowledged until 30 Dec", beside the severity of a finding. */
export function DoctorFindingMarks({ finding }: { finding: Pick<DoctorFinding, 'isNew' | 'acknowledged'> }) {
  return (
    <>
      {finding.isNew && <Chip size="small" color="secondary" variant="outlined" label="New" title="Not in the check-up before this one" />}
      {finding.acknowledged && (
        <Chip size="small" variant="outlined" icon={<SnoozedIcon aria-hidden />} label={`Acknowledged until ${formatDay(finding.acknowledged.until)}`} />
      )}
    </>
  );
}
