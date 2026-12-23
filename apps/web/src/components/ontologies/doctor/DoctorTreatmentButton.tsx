import { Button, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { DoctorFinding, TreatmentOption } from '../../../services/ontologyDoctor';
import { treatmentTarget, type DoctorAction, type TreatmentContext } from './treatmentLinks';

export interface DoctorTreatmentHandlers {
  context: TreatmentContext;
  /** Rebuild, refresh the stored values, or run the check-up. */
  onAction: (action: DoctorAction) => void;
  /** An action of this page is running: its buttons wait. */
  actionsDisabled: boolean;
  onNotify: (message: string, severity: 'success' | 'error') => void;
}

/** The one button of a treatment, or the permission it needs when the reader lacks it. */
export function DoctorTreatmentButton({
  option,
  finding,
  context,
  onAction,
  actionsDisabled,
  onNotify,
}: DoctorTreatmentHandlers & { option: TreatmentOption; finding: DoctorFinding }) {
  const { button, missing } = treatmentTarget(option, finding, context);
  if (missing) {
    return (
      <Typography variant="body2" color="text.secondary">
        This needs someone who may {missing}.
      </Typography>
    );
  }
  if (!button) return null;

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify('Copied to the clipboard', 'success');
    } catch {
      // No clipboard (a page served without HTTPS): show the text, so it can still be taken over.
      onNotify(`The clipboard is not available. The text is: ${text}`, 'error');
    }
  };
  const look = { variant: 'outlined' as const, sx: { minHeight: 44, maxWidth: '100%', overflowWrap: 'anywhere' } };

  if (button.kind === 'link') {
    return (
      <Button {...look} component={RouterLink} to={button.to}>
        {button.label}
      </Button>
    );
  }
  if (button.kind === 'copy') {
    return (
      <Button {...look} onClick={() => void copy(button.text)}>
        {button.label}
      </Button>
    );
  }
  return (
    <Button {...look} disabled={actionsDisabled} onClick={() => onAction(button.action)}>
      {button.label}
    </Button>
  );
}
