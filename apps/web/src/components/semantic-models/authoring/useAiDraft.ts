/**
 * AI drafts for an authoring editor (#618): whether they can be offered, and
 * one request at a time. A draft is only handed to the editor; nothing is
 * stored until a person presses Save.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLlmProviders } from '../../../hooks/useLlmProviders';
import { draftElement, draftErrorMessage, type DraftElementBody, type DraftElementResult } from '../../../services/semanticModelAuthoring';

/**
 * Whether an AI button is shown. Hidden while the providers load and when
 * none is configured. When the list cannot be read the button stays: the API
 * then answers `LLM_NOT_CONFIGURED`, which is shown in words.
 */
export function useAiAvailable(canWrite: boolean): boolean {
  const { providers, isLoading, error } = useLlmProviders();
  return canWrite && !isLoading && (providers.length > 0 || error !== null);
}

export interface AiDraftState {
  loading: boolean;
  error: string | null;
  result: DraftElementResult | null;
  /** Asks for a draft; resolves with the answer, or null when it failed or a newer request replaced it. */
  ask: (body: DraftElementBody) => Promise<DraftElementResult | null>;
  /** Forgets the answer and any request under way. */
  reset: () => void;
}

export function useAiDraft(modelId: string): AiDraftState {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DraftElementResult | null>(null);
  const seq = useRef(0);
  useEffect(
    () => () => {
      seq.current += 1;
    },
    [],
  );

  const ask = useCallback(
    async (body: DraftElementBody) => {
      const mine = ++seq.current;
      setLoading(true);
      setError(null);
      setResult(null);
      try {
        const answer = await draftElement(modelId, body);
        if (mine !== seq.current) return null;
        setResult(answer);
        return answer;
      } catch (err) {
        if (mine === seq.current) setError(draftErrorMessage(err));
        return null;
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [modelId],
  );

  const reset = useCallback(() => {
    seq.current += 1;
    setLoading(false);
    setError(null);
    setResult(null);
  }, []);

  return { loading, error, result, ask, reset };
}
