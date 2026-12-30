// Deleting a semantic model (#826): the same confirmation, refusals and "in
// use" dialog from the list and from the model's page. The deletion itself
// runs in the background.
import { useCallback, useRef, useState, type ReactNode } from 'react';

import { SemanticModelInUseDialog, deleteModelBody, semanticModelInUseDetails } from '../components/semantic-models/SemanticModelInUseDialog';
import { modelDeleteStartError } from '../components/semantic-models/deletion/deletionText';
import { deleteSemanticModel } from '../services/api';
import type { SemanticModel, SemanticModelInUseDetails } from '../types';
import { useConfirm } from '../ui';

export interface UseDeleteSemanticModelOptions {
  /** `ontologies:read`: the ontologies that keep a model are links. */
  canOpenOntologies: boolean;
  /** The deletion started: the model as the API returned it, `deleting`. */
  onStarted: (deleting: SemanticModel) => void;
  /** `outOfDate`: the screen should ask the API again. */
  onError: (message: string, outOfDate: boolean) => void;
}

export function useDeleteSemanticModel(options: UseDeleteSemanticModelOptions): { askToDelete: (model: SemanticModel) => Promise<void>; dialog: ReactNode } {
  const confirm = useConfirm();
  // The ontologies that keep it from being deleted (#746). Kept after closing, so the text does not blank mid-transition.
  const [inUse, setInUse] = useState<{ open: boolean; name: string } & SemanticModelInUseDetails>({ open: false, name: '', ontologies: [] });
  // The question can stay open for long: what happens after it uses the screen as it is then.
  const latest = useRef(options);
  latest.current = options;

  const askToDelete = useCallback(
    async (model: SemanticModel) => {
      const ok = await confirm({
        title: 'Delete this semantic model?',
        body: deleteModelBody(model.name),
        confirmLabel: 'Delete',
        destructive: true,
      });
      if (!ok) return;
      try {
        latest.current.onStarted(await deleteSemanticModel(model.id));
      } catch (err) {
        const details = semanticModelInUseDetails(err);
        if (details) return setInUse({ open: true, name: model.name, ...details });
        const { message, outOfDate } = modelDeleteStartError(err);
        latest.current.onError(message, outOfDate);
      }
    },
    [confirm],
  );

  const dialog = (
    <SemanticModelInUseDialog
      open={inUse.open}
      modelName={inUse.name}
      ontologies={inUse.ontologies}
      hidden={inUse.hidden}
      canOpenOntologies={options.canOpenOntologies}
      onClose={() => setInUse((s) => ({ ...s, open: false }))}
    />
  );
  return { askToDelete, dialog };
}
