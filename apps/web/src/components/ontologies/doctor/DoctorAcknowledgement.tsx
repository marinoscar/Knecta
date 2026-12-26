/**
 * Acknowledge and snooze a finding, or take that back (OD.11). Shown on the
 * page of a finding of the latest check-up, with `ontologies:write`. It hides
 * the finding from the verdict and the counts until a date; it treats nothing.
 */
import { useState } from 'react';
import { Box, Button, Card, FormControl, FormControlLabel, FormLabel, Radio, RadioGroup, Typography } from '@mui/material';
import { acknowledgeDoctorFinding, acknowledgementErrorMessage, removeDoctorAcknowledgement, type DoctorFinding } from '../../../services/ontologyDoctor';
import { DateTime, useConfirm } from '../../../ui';
import { plural } from './findingText';

export const ACKNOWLEDGE_DAYS = [1, 7, 14, 30] as const;
export const DEFAULT_ACKNOWLEDGE_DAYS = 7;

/** The question of the confirmation. The dialog keeps the body it was opened with, so the choice lives here. */
function DaysChoice({ onChange }: { onChange: (days: number) => void }) {
  const [days, setDays] = useState<number>(DEFAULT_ACKNOWLEDGE_DAYS);
  return (
    <>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        While it is snoozed, it does not count in the verdict or the badge. It stays listed under “Acknowledged”. This does not treat it.
      </Typography>
      <FormControl>
        <FormLabel id="doctor-acknowledge-days">Snooze for</FormLabel>
        <RadioGroup
          aria-labelledby="doctor-acknowledge-days"
          name="days"
          value={days}
          onChange={(e) => {
            const next = Number(e.target.value);
            setDays(next);
            onChange(next);
          }}
        >
          {ACKNOWLEDGE_DAYS.map((d) => (
            <FormControlLabel key={d} value={d} control={<Radio />} label={plural(d, 'day')} sx={{ minHeight: 44 }} />
          ))}
        </RadioGroup>
      </FormControl>
    </>
  );
}

export interface DoctorAcknowledgementProps {
  ontologyId: string;
  finding: DoctorFinding;
  /** The finding's new acknowledgement; null once it was removed. */
  onChanged: (acknowledged: DoctorFinding['acknowledged']) => void;
  onNotify: (message: string, severity: 'success' | 'error') => void;
}

export function DoctorAcknowledgement({ ontologyId, finding, onChanged, onNotify }: DoctorAcknowledgementProps) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const { acknowledged, fingerprint } = finding;

  const act = async (call: () => Promise<DoctorFinding['acknowledged']>, done: string) => {
    setBusy(true);
    try {
      onChanged(await call());
      onNotify(done, 'success');
    } catch (err) {
      onNotify(acknowledgementErrorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const acknowledge = async () => {
    let days: number = DEFAULT_ACKNOWLEDGE_DAYS;
    const ok = await confirm({
      title: 'Acknowledge this finding?',
      body: <DaysChoice onChange={(d) => (days = d)} />,
      confirmLabel: 'Acknowledge',
    });
    if (!ok) return;
    await act(async () => {
      const { until } = await acknowledgeDoctorFinding(ontologyId, fingerprint, days);
      return { until, byUserId: null };
    }, `Acknowledged for ${plural(days, 'day')}`);
  };
  const remove = () =>
    act(async () => {
      await removeDoctorAcknowledgement(ontologyId, fingerprint);
      return null;
    }, 'The finding counts again');

  return (
    <Card variant="outlined" component="section" aria-labelledby="doctor-acknowledge" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Typography id="doctor-acknowledge" variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
        {acknowledged ? 'Acknowledged' : 'Not now?'}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {acknowledged ? (
          <>
            It does not count in the verdict until <DateTime value={acknowledged.until} format="dayTime" />.
          </>
        ) : (
          'If it is known and waiting for someone, leave it out of the verdict for some days.'
        )}
      </Typography>
      <Box sx={{ mt: 1.5 }}>
        {acknowledged ? (
          <Button variant="outlined" onClick={() => void remove()} disabled={busy} sx={{ minHeight: 44 }}>
            Remove acknowledgement
          </Button>
        ) : (
          <Button variant="outlined" onClick={() => void acknowledge()} disabled={busy} sx={{ minHeight: 44 }}>
            Acknowledge and snooze
          </Button>
        )}
      </Box>
    </Card>
  );
}
