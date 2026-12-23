import { Box, Typography } from '@mui/material';
import {
  Cancel as FailedIcon,
  CheckCircle as PassedIcon,
  HelpOutline as NotCheckedIcon,
  InfoOutlined as FindingIcon,
} from '@mui/icons-material';
import type { VerificationCheck } from '../../types';

const ICON_SX = { fontSize: 16, mt: 0.25 } as const;

/**
 * The checks of a verification report, for the Insights panel and the share
 * view. A check that could not be decided (`not_checked`) and a `finding` are
 * not failures: each has its own icon and words. A check without an `outcome`
 * (older messages) reads from `passed` alone.
 */
export function VerificationChecks({ checks }: { checks: VerificationCheck[] | undefined }) {
  return (
    <Box>
      {(checks ?? []).map((check, idx) => {
        const words = check.outcome === 'not_checked' ? 'Could not check' : check.outcome === 'finding' ? 'Finding' : null;
        return (
          <Box key={idx} data-outcome={check.outcome} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, py: 0.5 }}>
            {check.outcome === 'not_checked' ? (
              <NotCheckedIcon sx={{ ...ICON_SX, color: 'text.secondary' }} />
            ) : check.outcome === 'finding' ? (
              <FindingIcon sx={{ ...ICON_SX, color: 'info.main' }} />
            ) : check.passed ? (
              <PassedIcon sx={{ ...ICON_SX, color: 'success.main' }} />
            ) : (
              <FailedIcon sx={{ ...ICON_SX, color: 'warning.main' }} />
            )}
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body2">{check.name}</Typography>
              {words && (
                <Typography variant="caption" component="p" sx={{ fontWeight: 600 }}>
                  {words}
                </Typography>
              )}
              <Typography variant="caption" color="text.secondary">
                {check.message}
              </Typography>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}
