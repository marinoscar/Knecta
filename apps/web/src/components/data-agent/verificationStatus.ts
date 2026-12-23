import type { VerificationCheck } from '../../types';

/**
 * Verification status of a Data Agent answer.
 *
 * Newer messages carry `status`; messages stored before it existed only carry
 * `passed`, which maps to passed/failed.
 */
export type VerificationStatus = 'passed' | 'failed' | 'skipped' | 'inconclusive';

export function verificationStatusOf(
  report: { status?: VerificationStatus; passed: boolean } | null | undefined,
): VerificationStatus | null {
  if (!report) return null;
  if (report.status) return report.status;
  return report.passed ? 'passed' : 'failed';
}

type ChipColor = 'success' | 'warning' | 'error' | 'default' | 'info';

/** Chip label and colour per status: [panel label, message label, colour] */
export const VERIFICATION_STATUS_DISPLAY: Record<
  VerificationStatus,
  { panelLabel: string; messageLabel: string; color: ChipColor }
> = {
  passed: { panelLabel: 'Passed', messageLabel: 'Verified', color: 'success' },
  failed: { panelLabel: 'Failed', messageLabel: 'Verification failed', color: 'error' },
  skipped: { panelLabel: 'Skipped', messageLabel: 'Not verified', color: 'default' },
  inconclusive: { panelLabel: 'Inconclusive', messageLabel: 'Verification inconclusive', color: 'warning' },
};

/**
 * The verification label and colour of an answer. An inconclusive report reads
 * "Partly verified" when some checks passed and others could not be decided
 * (#564); the colour stays that of inconclusive, never of verified. `label` is
 * for the message, `panelLabel` for a chip under a "Verification" heading.
 */
export function verificationMessageDisplay(
  report: { status?: VerificationStatus; passed: boolean; checks?: VerificationCheck[] } | null | undefined,
): { label: string; panelLabel: string; color: ChipColor } | null {
  const status = verificationStatusOf(report);
  if (!status) return null;
  const { messageLabel, panelLabel, color } = VERIFICATION_STATUS_DISPLAY[status];
  const checks = report?.checks ?? [];
  const partly =
    status === 'inconclusive' &&
    checks.some((c) => c.passed && c.outcome !== 'not_applicable') &&
    checks.some((c) => c.outcome === 'not_checked');
  if (partly) return { label: 'Partly verified', panelLabel: 'Partly verified', color };
  return { label: messageLabel, panelLabel, color };
}
