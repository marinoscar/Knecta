import { Alert, AlertTitle, Button, Typography } from '@mui/material';

import { Hint, SidePanel, StepButtons, StepPanel } from './WizardStep';

/**
 * In place of the steps from "Connections" on, while the draft has connections
 * the person cannot use any more: they leave it only when the person says so.
 */
export function UnavailableStep({ count, onLeaveOut, onBack }: { count: number; onLeaveOut: () => void; onBack: () => void }) {
  const one = count === 1;
  return (
    <>
      <StepPanel
        label="Connections"
        help={
          <SidePanel title="What stays">
            <Hint>Nothing is taken out of the draft until you say so.</Hint>
            <Hint>If the access comes back, open the draft again: the tables are still chosen.</Hint>
          </SidePanel>
        }
      >
        <Alert severity="warning" role="alert">
          <AlertTitle>{one ? 'A connection of this draft is not available' : `${count.toLocaleString('en-US')} connections of this draft are not available`}</AlertTitle>
          <Typography variant="body2">
            {one ? 'It was deleted, or you have no access to it any more.' : 'They were deleted, or you have no access to them any more.'} The draft still has {one ? 'it' : 'them'}, with the tables you chose
            there. Ask the {one ? 'owner' : 'owners'} to share {one ? 'it' : 'them'} with you, or go on without {one ? 'it' : 'them'}.
          </Typography>
          <Button variant="outlined" color="inherit" onClick={onLeaveOut} sx={{ minHeight: 44, mt: 1.5 }}>
            Go on without {one ? 'it' : 'them'}
          </Button>
        </Alert>
      </StepPanel>
      <StepButtons onBack={onBack} next="Next: tables" disabled onNext={onLeaveOut} />
    </>
  );
}
