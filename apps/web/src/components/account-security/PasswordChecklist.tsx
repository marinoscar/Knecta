// The strength bar and the live checklist under a new password (mocks 06, 08, 09).
// Each rule has an icon and words, so colour is never the only signal.
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';
import { Box, Stack, Typography } from '@mui/material';

import { passwordStrength, type PasswordCheck } from './passwordChecks';

const SEGMENTS = 4;

export function StrengthBar({ password, minLength }: { password: string; minLength: number }) {
  const score = passwordStrength(password, minLength);
  const tone = score >= 3 ? 'success.main' : score === 2 ? 'warning.main' : 'error.main';
  return (
    <Box
      role="meter"
      aria-label="Password strength"
      aria-valuemin={0}
      aria-valuemax={SEGMENTS}
      aria-valuenow={score}
      sx={{ display: 'flex', gap: 0.75, mt: 1 }}
    >
      {Array.from({ length: SEGMENTS }, (_, i) => (
        <Box key={i} sx={{ flex: 1, height: 4, borderRadius: 2, bgcolor: i < score ? tone : 'action.disabledBackground' }} />
      ))}
    </Box>
  );
}

export function PasswordChecklist({ checks }: { checks: PasswordCheck[] }) {
  return (
    <Stack component="ul" spacing={0.5} aria-label="Password rules" sx={{ listStyle: 'none', p: 0, m: 0, mt: 1.5 }}>
      {checks.map((check) => {
        const Icon = check.state === 'met' ? CheckCircleIcon : check.state === 'unknown' ? HelpOutlineIcon : RadioButtonUncheckedIcon;
        // A rule broken outright (not merely "not reached yet") reads as an error.
        const broken = check.state === 'unmet' && (check.key === 'common' || check.key === 'email' || check.key === 'max');
        const color = check.state === 'met' ? 'success.main' : broken ? 'error.main' : 'text.secondary';
        return (
          <Box component="li" key={check.key} data-state={check.state} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Icon fontSize="small" sx={{ color }} aria-hidden />
            <Typography variant="body2" sx={{ color }}>
              {check.label}
              {check.state === 'unknown' && ' (checked when you save)'}
              <Box component="span" sx={visuallyHidden}>
                {check.state === 'met' ? ': met' : check.state === 'unmet' ? ': not met yet' : ''}
              </Box>
            </Typography>
          </Box>
        );
      })}
    </Stack>
  );
}

const visuallyHidden = {
  border: 0,
  clip: 'rect(0 0 0 0)',
  height: 1,
  margin: -1,
  overflow: 'hidden',
  padding: 0,
  position: 'absolute',
  whiteSpace: 'nowrap',
  width: 1,
} as const;
