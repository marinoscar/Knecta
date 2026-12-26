// Whether Answers is on (`dataAgent.diagnostics.enabled`), from the Data Agent
// features (ANS.9, #980), and whether its Questions tab is (`usage`, QU.7
// #1058). The Answers routes answer 404 while it is off, and also for an
// unknown ontology, so a 404 alone does not say which it is.
import { useCallback, useEffect, useState } from 'react';

import { getDataAgentFeatures } from '../../services/api';

export type AnswersSwitch = 'loading' | 'on' | 'off';

export interface AnswersSwitches {
  state: AnswersSwitch;
  /** Question usage is on; null until it is known. */
  usage: boolean | null;
  /** Read them again: they were just saved, or a route says that one is off. */
  reload: () => void;
}

/**
 * Read each time `needed` changes, so that coming back from the Settings tab
 * shows what was just saved; `state` is only given while `needed`. An older API
 * that does not say, or a failure, reads as on for Answers (the tab then shows
 * its own error) and as off for question usage.
 */
export function useAnswersSwitch(needed: boolean): AnswersSwitches {
  const [state, setState] = useState<AnswersSwitch>('loading');
  const [usage, setUsage] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    let cancelled = false;
    const read = (answers: boolean, questions: boolean) => {
      if (cancelled) return;
      setState(!needed ? 'loading' : answers ? 'on' : 'off');
      setUsage(questions);
    };
    if (!needed) setState('loading');
    getDataAgentFeatures()
      .then((features) => read(features.diagnostics?.enabled !== false, features.usage?.enabled === true))
      .catch(() => read(true, false));
    return () => {
      cancelled = true;
    };
  }, [needed, attempt]);
  return { state, usage, reload };
}
