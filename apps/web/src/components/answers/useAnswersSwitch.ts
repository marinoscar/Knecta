// Whether Answers is on (`dataAgent.diagnostics.enabled`), from the Data Agent
// features (ANS.9, #980). The Answers routes answer 404 while it is off, and
// also for an unknown ontology, so a 404 alone does not say which it is.
import { useEffect, useState } from 'react';

import { getDataAgentFeatures } from '../../services/api';

export type AnswersSwitch = 'loading' | 'on' | 'off';

/**
 * Read each time `needed` turns true, so that coming back from the Settings tab
 * shows what was just saved. An older API that does not say, or a failure,
 * reads as on: the tab then shows its own error.
 */
export function useAnswersSwitch(needed: boolean): AnswersSwitch {
  const [state, setState] = useState<AnswersSwitch>('loading');
  useEffect(() => {
    if (!needed) {
      setState('loading');
      return;
    }
    let cancelled = false;
    getDataAgentFeatures()
      .then((features) => {
        if (!cancelled) setState(features.diagnostics?.enabled === false ? 'off' : 'on');
      })
      .catch(() => {
        if (!cancelled) setState('on');
      });
    return () => {
      cancelled = true;
    };
  }, [needed]);
  return state;
}
