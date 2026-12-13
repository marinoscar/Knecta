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
