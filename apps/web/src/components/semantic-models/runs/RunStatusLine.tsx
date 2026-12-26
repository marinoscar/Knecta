/** Under the title of a run: its chip, who started it and when, and for how long it runs, by the server's times. */
import { Box, Typography } from '@mui/material';
import type { RunProgress } from '../../../services/semanticModelRunProgress';
import { DateTime, StatusChip, useDisplayTimeZone, zonedDateKey } from '../../../ui';
import { Elapsed } from '../../ontologies/build/OntologyBuildCard';
import { isProgressLive, runChip } from './runText';

/** "10:42"; with the day when it was not today. */
function RunTime({ value }: { value: string }) {
  const zone = useDisplayTimeZone();
  return <DateTime value={value} format={zonedDateKey(value, zone) === zonedDateKey(new Date(), zone) ? 'time' : 'dateTime'} />;
}

export function RunStatusLine({ progress }: { progress: RunProgress }) {
  const { startedBy, startedAt, finishedAt, status } = progress;
  const live = isProgressLive(progress);
  const chip = runChip(progress);
  const ended = status === 'completed' || status === 'partial' ? 'finished' : 'stopped';
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 1, mt: 1, mb: 2 }}>
      <StatusChip status={chip.status} label={chip.label} />
      <Typography variant="body2" color="text.secondary" sx={{ minWidth: 0, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
        {`Started ${startedBy ? `by ${startedBy.name} ` : ''}at `}
        <RunTime value={startedAt} />
        {live && <Elapsed since={startedAt} />}
        {!live && finishedAt && (
          <>
            {` · ${ended} at `}
            <RunTime value={finishedAt} />
          </>
        )}
      </Typography>
    </Box>
  );
}
