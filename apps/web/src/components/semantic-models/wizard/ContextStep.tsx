/** The step "Context" (mock 02): notes and files, both optional. The draft keeps them (`draftSession.ts`). */
import { useState } from 'react';
import { ContextSizeMeter } from '../context/ContextSizeMeter';
import { GenerationContextEditor } from '../context/GenerationContextEditor';
import { isOver, useContextMeasure } from '../context/useContextMeasure';
import { Hint, SidePanel, StepButtons, StepPanel, within } from './WizardStep';
import type { DraftSession } from './draftSession';
import { runSizeOf } from './runSize';
import type { TablePicker } from './useTablePicker';

const TOO_LARGE = 'wizard-context-over';

export interface ContextStepProps {
  picker: TablePicker;
  session: DraftSession;
  onBack: () => void;
  onNext: () => void;
}

export function ContextStep({ picker, session, onBack, onNext }: ContextStepProps) {
  const size = runSizeOf(picker.selection);
  const meter = useContextMeasure(session.context, size.scope);
  const [checking, setChecking] = useState(false);

  const next = async () => {
    setChecking(true);
    // A text typed a moment ago is not measured yet
    const measured = await within(meter.settle(), null);
    setChecking(false);
    if (!(measured && isOver(measured))) onNext();
  };

  return (
    <>
      <StepPanel
        label="Context"
        help={
          <>
            <SidePanel title="Context is optional">
              <Hint>You can skip this step and add context later, from the model page.</Hint>
              <Hint>With context, the agent guesses less and you review less.</Hint>
            </SidePanel>
            <SidePanel title="What to write">
              <Hint term="Business.">What the company does and how the data is used.</Hint>
              <Hint term="Rules.">How a number is counted, what to leave out.</Hint>
              <Hint term="Vocabulary.">Your words for things, and words that mean the same.</Hint>
            </SidePanel>
          </>
        }
      >
        <GenerationContextEditor draft={session.context} owner={session.files} limits={session.limits} label="Your notes" />
        <ContextSizeMeter meter={meter} bannerId={TOO_LARGE} overConsequence="Shorten the text or remove a file to go on." perRunUnknown={size.uncounted > 0} />
      </StepPanel>
      <StepButtons
        onBack={onBack}
        onSkip={onNext}
        next="Next: connections"
        busy={checking ? 'Checking...' : null}
        disabled={meter.over}
        describedBy={meter.over ? TOO_LARGE : undefined}
        onNext={() => void next()}
      />
    </>
  );
}
