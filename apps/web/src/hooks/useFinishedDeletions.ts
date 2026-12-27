// The end of a deletion on a list (#751, #826): the row is gone. A row also leaves
// the list through a filter, a search or another page, so a row that was being
// deleted and is missing is asked for by itself: only a 404 means it ended.
import { useEffect, useRef, useState } from 'react';

import { hasErrorStatus } from '../services/errorCodes';

interface Deletable {
  id: string;
  name: string;
  status: string;
}

/**
 * Calls `onFinished` once with the names of the rows whose deletion ended since
 * the last list, and the rows as they were last seen; `read` asks the API for
 * one by its id. Returns true while the answer about one is outstanding (the
 * request failed): the list should be read again.
 */
export function useFinishedDeletions<T extends Deletable>(rows: T[], read: (id: string) => Promise<unknown>, onFinished: (names: string[], ended: T[]) => void): boolean {
  const following = useRef(new Map<string, T>());
  const callback = useRef(onFinished);
  callback.current = onFinished;
  const readOne = useRef(read);
  readOne.current = read;
  const [unsure, setUnsure] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const listed = new Set(rows.map((r) => r.id));
    const missing = [...following.current].filter(([id]) => !listed.has(id));
    // Taken off here, so the next list does not ask for the same one twice.
    following.current = new Map(rows.filter((r) => r.status === 'deleting').map((r) => [r.id, r]));
    if (missing.length === 0) {
      setUnsure(false);
      return;
    }
    void Promise.all(
      missing.map(async ([id, row]) => {
        try {
          await readOne.current(id);
          return null;
        } catch (err) {
          if (hasErrorStatus(err, 404)) return row;
          // Not known yet: asked again with the next list.
          following.current.set(id, row);
          return undefined;
        }
      }),
    ).then((answers) => {
      if (!mounted.current) return;
      setUnsure(answers.includes(undefined));
      const finished = answers.filter((row): row is Awaited<T> => row !== null && row !== undefined);
      if (finished.length > 0) callback.current(finished.map((r) => r.name), finished);
    });
  }, [rows]);

  return unsure;
}
