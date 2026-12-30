/** The query history settings of one connection while it is edited (#1349). They are saved with the connection, by the same button. */
import { useCallback, useEffect, useState } from 'react';
import {
  HISTORY_DAYS_RANGE,
  MAX_EXCLUDED_LOGINS,
  MAX_LOGIN_LENGTH,
  getQueryHistory,
  queryHistoryErrorMessage,
  saveQueryHistory,
  type ConnectionQueryHistory,
} from '../../services/connectionQueryHistory';
import { hasErrorStatus } from '../../services/errorCodes';

interface Values {
  enabled: boolean;
  days: string;
  logins: string;
}

/** One login per line; empty lines and repeats do not count. */
const loginsOf = (text: string): string[] => [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))];
const valuesOf = (h: ConnectionQueryHistory): Values => ({ enabled: h.enabled, days: String(h.days), logins: (h.excludeLogins ?? []).join('\n') });

export function daysError(text: string): string | null {
  const n = Number(text);
  const { min, max } = HISTORY_DAYS_RANGE;
  return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? null : `A whole number from ${min} to ${max}`;
}

export function loginsError(text: string): string | null {
  const logins = loginsOf(text);
  if (logins.length > MAX_EXCLUDED_LOGINS) return `At most ${MAX_EXCLUDED_LOGINS} logins`;
  return logins.some((l) => l.length > MAX_LOGIN_LENGTH) ? `A login has at most ${MAX_LOGIN_LENGTH} characters` : null;
}

export type QueryHistoryState = 'loading' | 'failed' | 'hidden' | 'ready';

/** `connectionId` is null while nothing is edited. */
export function useQueryHistoryForm(connectionId: string | null) {
  const [stored, setStored] = useState<ConnectionQueryHistory | null>(null);
  const [state, setState] = useState<QueryHistoryState>('loading');
  const [values, setValues] = useState<Values>({ enabled: false, days: '', logins: '' });
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    setStored(null);
    setState('loading');
    if (!connectionId) return;
    let live = true;
    getQueryHistory(connectionId)
      .then((history) => {
        if (!live) return;
        setStored(history);
        setValues(valuesOf(history));
        // Nothing to set: the type keeps none Knecta reads, or an administrator switched it off for everyone
        setState(history.available && history.supported ? 'ready' : 'hidden');
      })
      // An API before query history does not know the address
      .catch((err: unknown) => live && setState(hasErrorStatus(err, 404) ? 'hidden' : 'failed'));
    return () => {
      live = false;
    };
  }, [connectionId, asked]);

  const before = stored && valuesOf(stored);
  const changed =
    state === 'ready' && before !== null && (values.enabled !== before.enabled || values.days !== before.days || loginsOf(values.logins).join('\n') !== loginsOf(before.logins).join('\n'));
  const invalid = changed && (daysError(values.days) !== null || loginsError(values.logins) !== null);

  /** Saves what changed; rejects with words for the person. */
  const save = async () => {
    if (!connectionId || !changed) return;
    const next = { enabled: values.enabled, days: Number(values.days), excludeLogins: loginsOf(values.logins) };
    try {
      await saveQueryHistory(connectionId, next);
    } catch (err) {
      throw new Error(queryHistoryErrorMessage(err));
    }
    setStored((h) => h && { ...h, ...next });
  };

  return { state, stored, values, set: (change: Partial<Values>) => setValues((v) => ({ ...v, ...change })), invalid, save, retry: useCallback(() => setAsked((n) => n + 1), []) };
}

export type QueryHistoryForm = ReturnType<typeof useQueryHistoryForm>;
