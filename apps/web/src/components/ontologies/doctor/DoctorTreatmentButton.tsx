import { Button, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { DoctorFinding, TreatmentOption } from '../../../services/ontologyDoctor';
import { sourceName, useModelSources } from '../../../hooks/useModelSources';
import { evidenceText } from './findingText';
import { treatmentTarget, type DoctorAction, type RemapRequest, type TreatmentContext } from './treatmentLinks';

export interface DoctorTreatmentHandlers {
  context: TreatmentContext;
  /** Rebuild, refresh the stored values, or run the check-up. */
  onAction: (action: DoctorAction) => void;
  /** Open the remap dialog for a field. */
  onRemap: (request: RemapRequest) => void;
  /** The field of a remap is being looked up: its buttons wait. */
  remapPending: boolean;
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
  onRemap,
  remapPending,
  actionsDisabled,
  onNotify,
  primary = false,
}: DoctorTreatmentHandlers & {
  option: TreatmentOption;
  finding: DoctorFinding;
  /** The first step of a treatment on the finding's page. */
  primary?: boolean;
}) {
  // Only a finding of a model with several connections names one, so nothing else reads them.
  const sourceKey = option.action === 'test_connection' ? evidenceText(finding.evidence, 'sourceKey') : null;
  const { sources } = useModelSources(context.semanticModelId, sourceKey !== null);
  const source = sourceKey ? sources?.find((s) => s.key === sourceKey) : undefined;
  const connection = source ? { id: source.connectionId, name: sourceName([source], source.key) } : null;
  const { button, missing } = treatmentTarget(option, finding, { ...context, connection });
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
      // No clipboard (a page served without HTTPS). A template can be shown; a statement with the role filled in
      // names a login of the warehouse, which is never put on the screen.
      onNotify(text.includes('<role>') ? `The clipboard is not available. The text is: ${text}` : 'The clipboard is not available. Copying needs a page served over HTTPS.', 'error');
    }
  };
  const look = { variant: primary ? ('contained' as const) : ('outlined' as const), disableElevation: true, sx: { minHeight: 44, maxWidth: '100%', overflowWrap: 'anywhere' } };

  if (button.kind === 'link') {
    return (
      <Button {...look} component={RouterLink} to={button.to}>
        {button.label}
      </Button>
    );
  }
  if (button.kind === 'remap') {
    const { remap } = button;
    return (
      <Button {...look} disabled={remapPending} onClick={() => onRemap(remap)}>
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
