// The end of a deletion on the list (#751): the row is gone. A row also leaves
// the list through a filter, a search or another page, so a row that was being
// deleted and is missing is asked for by itself: only a 404 means it ended.
import { useEffect, useRef, useState } from 'react';

import { isOntologyDeleting } from '../components/ontologies/deletion/deletionText';
import { getOntology } from '../services/api';
import { hasErrorStatus } from '../services/errorCodes';
import type { Ontology } from '../types';

/**
 * Calls `onFinished` once with the names of the ontologies whose deletion ended
 * since the last list. Returns true while the answer about one is outstanding
 * (the request failed): the list should be read again.
 */
export function useFinishedDeletions(ontologies: Ontology[], onFinished: (names: string[]) => void): boolean {
  const following = useRef(new Map<string, string>());
  const callback = useRef(onFinished);
  callback.current = onFinished;
  const [unsure, setUnsure] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const listed = new Set(ontologies.map((o) => o.id));
    const missing = [...following.current].filter(([id]) => !listed.has(id));
    // Taken off here, so the next list does not ask for the same one twice.
    following.current = new Map(ontologies.filter(isOntologyDeleting).map((o) => [o.id, o.name]));
    if (missing.length === 0) {
      setUnsure(false);
      return;
    }
    void Promise.all(
      missing.map(async ([id, name]) => {
        try {
          await getOntology(id);
          return null;
        } catch (err) {
          if (hasErrorStatus(err, 404)) return name;
          // Not known yet: asked again with the next list.
          following.current.set(id, name);
          return undefined;
        }
      }),
    ).then((answers) => {
      if (!mounted.current) return;
      setUnsure(answers.includes(undefined));
      const finished = answers.filter((name): name is string => typeof name === 'string');
      if (finished.length > 0) callback.current(finished);
    });
  }, [ontologies]);

  return unsure;
}
