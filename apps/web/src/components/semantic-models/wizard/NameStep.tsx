/** The step "Name" (mock 01): the name is checked here, not only when the run starts. */
import { useEffect, useRef, useState } from 'react';
import { TextField } from '@mui/material';
import { Hint, SidePanel, StepButtons, StepPanel, within } from './WizardStep';
import { useModelNameCheck } from './useModelNameCheck';

const MAX_NAME = 255;
const MAX_DESCRIPTION = 1000;

export interface NameStepProps {
  modelName: string;
  onModelName: (value: string) => void;
  /** A name the server refused as taken. */
  refusedName: string | null;
  description: string;
  onDescription: (value: string) => void;
  /** The first time it makes the draft; it is over once the next step is on screen, or the reason is. */
  onNext: () => Promise<void>;
}

export function NameStep({ modelName, onModelName, refusedName, description, onDescription, onNext }: NameStepProps) {
  const names = useModelNameCheck(refusedName);
  const [busy, setBusy] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const taken = names.taken(modelName);
  const blocked = modelName.trim().length === 0 || taken;

  const next = async () => {
    if (blocked || busy) return;
    setBusy('Checking...');
    // The name just typed is not checked yet
    if (!(await within(names.check(modelName), false)) && here.current) {
      setBusy('Saving...');
      await onNext();
    }
    if (here.current) setBusy(null);
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void next();
      }}
    >
      <StepPanel
        label="Name"
        help={
          <SidePanel title="Five steps">
            <Hint>Name, context, connections, tables, generate. You can go back at any time, and nothing runs until the last step.</Hint>
          </SidePanel>
        }
      >
        <TextField
          fullWidth
          required
          label="Model name"
          value={modelName}
          disabled={busy !== null}
          onChange={(e) => onModelName(e.target.value)}
          onBlur={() => void names.check(modelName)}
          error={taken}
          helperText={taken ? 'A semantic model already has this name. Choose another one.' : undefined}
          FormHelperTextProps={taken ? { role: 'alert' } : undefined}
          inputProps={{ maxLength: MAX_NAME }}
        />
        <TextField
          fullWidth
          label="Short description (optional)"
          value={description}
          disabled={busy !== null}
          onChange={(e) => onDescription(e.target.value)}
          helperText="Without one, the agent writes it."
          inputProps={{ maxLength: MAX_DESCRIPTION }}
        />
      </StepPanel>
      <StepButtons next="Next: context" busy={busy} disabled={blocked} onNext={() => void next()} />
      {/* Enter in a field goes on, as Next does */}
      <button type="submit" hidden tabIndex={-1} aria-hidden />
    </form>
  );
}
