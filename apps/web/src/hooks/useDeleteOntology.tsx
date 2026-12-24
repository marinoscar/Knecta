// Deleting an ontology asks first (#750): the same confirmation from the list
// and from the ontology's page. The deletion itself runs in the background.
import { useCallback, useRef, useState } from 'react';

import { DeleteOntologyBody } from '../components/ontologies/deletion/DeleteOntologyBody';
import { deleteStartError } from '../components/ontologies/deletion/deletionText';
import { isAvailableInDataAgent } from '../components/ontologies/OntologyAvailabilitySwitch';
import { deleteOntology, updateOntology } from '../services/api';
import type { Ontology } from '../types';
import { useConfirm } from '../ui';

export interface UseDeleteOntologyOptions {
  /** `ontologies:write`: "Switch off instead" is offered. */
  canWrite: boolean;
  /** The deletion started: the ontology as the API returned it, `deleting`. */
  onStarted: (deleting: Ontology) => void;
  /** The person switched it off instead; nothing is deleted. */
  onSwitchedOff: (updated: Ontology) => void;
  /** `outOfDate`: the screen should ask the API again. */
  onError: (message: string, outOfDate: boolean) => void;
}

export function useDeleteOntology(options: UseDeleteOntologyOptions): { askToDelete: (ontology: Ontology) => Promise<void>; starting: boolean } {
  const confirm = useConfirm();
  const [starting, setStarting] = useState(false);
  // The dialog can stay open for long: what happens after it uses the screen as it is then.
  const latest = useRef(options);
  latest.current = options;

  const askToDelete = useCallback(
    async (ontology: Ontology) => {
      const switchOff = async () => {
        try {
          latest.current.onSwitchedOff(await updateOntology(ontology.id, { dataAgentEnabled: false }));
        } catch (err) {
          const { message, outOfDate } = deleteStartError(err);
          latest.current.onError(message, outOfDate);
        }
      };
      const ok = await confirm({
        title: `Delete “${ontology.name}”?`,
        body: <DeleteOntologyBody ontology={ontology} />,
        confirmLabel: 'Delete ontology',
        destructive: true,
        requireText: ontology.name,
        size: 'sm',
        alternative:
          latest.current.canWrite && isAvailableInDataAgent(ontology)
            ? { text: 'Only want people to stop using it? Switch it off and keep everything.', label: 'Switch off instead', onSelect: () => void switchOff() }
            : undefined,
      });
      if (!ok) return;
      setStarting(true);
      try {
        latest.current.onStarted(await deleteOntology(ontology.id));
      } catch (err) {
        const { message, outOfDate } = deleteStartError(err);
        latest.current.onError(message, outOfDate);
      } finally {
        setStarting(false);
      }
    },
    [confirm],
  );

  return { askToDelete, starting };
}
