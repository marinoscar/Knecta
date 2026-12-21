import { Box, Typography } from '@mui/material';
import { Cancel, CheckCircle, RadioButtonUnchecked } from '@mui/icons-material';

/** `met`: passes now; `unmet`: not yet; `pending`: checked by the server on save; `failed`: the server refused it. */
export type PasswordRuleState = 'met' | 'unmet' | 'pending' | 'failed';

export interface PasswordRule {
  id: string;
  label: string;
  state: PasswordRuleState;
}

const STATE_TEXT: Record<PasswordRuleState, string> = {
  met: 'met',
  unmet: 'not met yet',
  pending: 'checked when you save',
  failed: 'not met',
};

const visuallyHidden = {
  border: 0,
  clip: 'rect(0 0 0 0)',
  height: '1px',
  margin: '-1px',
  overflow: 'hidden',
  padding: 0,
  position: 'absolute' as const,
  whiteSpace: 'nowrap' as const,
  width: '1px',
};

/** The live list of password rules under a new-password field (mocks 04 and 06). */
export function PasswordRuleChecklist({ rules }: { rules: PasswordRule[] }) {
  return (
    <Box component="ul" aria-label="Password rules" aria-live="polite" sx={{ listStyle: 'none', p: 0, m: 0 }}>
      {rules.map((rule) => {
        const color =
          rule.state === 'met' ? 'success.main' : rule.state === 'failed' ? 'error.main' : 'text.secondary';
        const Icon = rule.state === 'met' ? CheckCircle : rule.state === 'failed' ? Cancel : RadioButtonUnchecked;
        return (
          <Box
            component="li"
            key={rule.id}
            data-rule={rule.id}
            data-state={rule.state}
            sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 0.5, color }}
          >
            <Icon fontSize="small" aria-hidden />
            <Typography variant="body2" color="inherit">
              {rule.label}
              {rule.state === 'pending' && (
                <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.75 }}>
                  (checked when you save)
                </Typography>
              )}
              <Box component="span" sx={visuallyHidden}>
                {rule.state === 'pending' ? '' : `: ${STATE_TEXT[rule.state]}`}
              </Box>
            </Typography>
          </Box>
        );
      })}
    </Box>
  );
}
