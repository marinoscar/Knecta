/**
 * The state of "Connect concepts to data" (BF.10): suggestions, what the
 * person chose, and the one write.
 *
 * Choices are kept in the browser from the first change until they are
 * applied. Every load lays them over what the API says now and drops those
 * that no longer hold: a concept that has data or is gone, a table that is
 * gone. What was dropped is said by name.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { EMPTY_CHOICE, confirmed, datasetOf, labelOf, readChoices, resultOf, storageKey, suggestionFor, suggestionKey, toItems, viewOf, writeChoices } from '../components/ontologies/connect/connectModel';
import type { Choice, Choices, ConceptView, ConnectedResult, Join, MatchData } from '../components/ontologies/connect/connectModel';
import { countOf, listOf } from '../components/ontologies/connect/connectText';
import { getOntologyDataLink, getOntologyGraphDataset, getOntologyGraphOverview } from '../services/api';
import { getBusinessModel, getBusinessOverview, isStaleLayer, overviewStatus } from '../services/businessOntology';
import { APPLY_MAX, SUGGESTIONS_MAX, SUGGESTIONS_PAGE_SIZE, applyMappings, suggestMappings } from '../services/connectData';
import type { DatasetSuggestion, MappingProblem, MappingSuggestion } from '../services/connectData';
import { hasErrorCode, isTooManyRequests } from '../services/errorCodes';
import { gotNoAnswer } from '../services/http';
import { retryAfterSeconds } from '../services/semanticModelSuggestions';
import type { OntologyDataLink } from '../types';

interface Loaded extends MatchData {
  layerVersion: number;
  /** Where the tables of the semantic model live, and which of them the graph has. */
  link: OntologyDataLink;
  /** In the order they are shown. */
  order: string[];
  total: number;
  page: number;
  totalPages: number;
}

export interface FieldsState {
  names: string[] | null;
  error: string | null;
}

/** `refused`: the answer to a write, whose button had the focus. */
export type ConnectNotice = { severity: 'warning' | 'error' | 'info'; text: string; refused?: boolean } | null;

const chunks = <T,>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

function failure(err: unknown, fallback: string): string {
  if (isTooManyRequests(err)) {
    const wait = retryAfterSeconds(err);
    return wait ? `Too many suggestions were asked for in a short time. Try again in ${countOf(wait, 'second')}.` : 'Too many suggestions were asked for in a short time. Wait a moment, then try again.';
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

const detail = (err: unknown, key: string): string[] => {
  const list = (err as { details?: Record<string, unknown> } | null)?.details?.[key];
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
};

/** Suggestions for named concepts. One that is not in the ontology any more is left out. */
async function suggestNamed(ontologyId: string, concepts: string[]): Promise<MappingSuggestion[]> {
  const out: MappingSuggestion[] = [];
  for (const part of chunks(concepts, SUGGESTIONS_MAX)) {
    let names = part;
    for (;;) {
      if (names.length === 0) break;
      try {
        out.push(...(await suggestMappings(ontologyId, { concepts: names, pageSize: SUGGESTIONS_MAX })).items);
        break;
      } catch (err) {
        const unknown = new Set(hasErrorCode(err, 'CONCEPTS_NOT_FOUND') ? detail(err, 'unknown') : []);
        const rest = names.filter((n) => !unknown.has(n));
        if (rest.length === names.length) throw err;
        names = rest;
      }
    }
  }
  return out;
}

export function useConnectData(ontologyId: string, userId: string, active: boolean) {
  const [data, setData] = useState<Loaded | null>(null);
  const [choices, setChoices] = useState<Choices>(() => readChoices(userId, ontologyId));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<ConnectNotice>(null);
  const [problems, setProblems] = useState<Record<string, MappingProblem[]>>({});
  const [applying, setApplying] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  /** The suggestion for a chosen table could not be read, by concept. */
  const [tableErrors, setTableErrors] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<Record<string, FieldsState>>({});

  const choicesRef = useRef(choices);
  const dataRef = useRef<Loaded | null>(null);
  const patch = useCallback((change: (prev: Loaded) => Partial<Loaded>) => {
    if (!dataRef.current) return;
    dataRef.current = { ...dataRef.current, ...change(dataRef.current) };
    setData(dataRef.current);
  }, []);
  const reading = useRef(new Set<string>());
  /** The suggestion for the table a concept has now, when it is not here yet. Asked once at a time. */
  const readTable = useCallback(
    async (concept: string) => {
      const now = dataRef.current;
      if (!now || suggestionFor(concept, now, choicesRef.current) !== undefined) return;
      const dataset = datasetOf(concept, now, choicesRef.current) as string;
      const key = suggestionKey(concept, dataset);
      if (reading.current.has(key)) return;
      reading.current.add(key);
      setTableErrors(({ [concept]: _gone, ...rest }) => rest);
      const others = Object.keys(choicesRef.current).flatMap((c) => {
        const table = c === concept || !now.items[c] ? null : choicesRef.current[c].dataset;
        return table ? [{ concept: c, dataset: table }] : [];
      });
      try {
        const page = await suggestMappings(ontologyId, { concepts: [concept], choices: [{ concept, dataset }, ...others].slice(0, SUGGESTIONS_MAX) });
        const found = page.items[0]?.suggestion;
        if (!found) throw new Error('This concept has data already, or is no longer in the ontology. Reload the page.');
        patch((prev) => ({ byDataset: { ...prev.byDataset, [key]: found } }));
      } catch (err) {
        setTableErrors((prev) => ({ ...prev, [concept]: failure(err, 'The table could not be read') }));
      } finally {
        reading.current.delete(key);
      }
    },
    [ontologyId, patch],
  );

  /** A concept opened by its address that is not in the list yet. True when it can be connected; rejects with a sentence when it could not be read. */
  const openNamed = useCallback(
    async (concept: string): Promise<boolean> => {
      let item: MappingSuggestion | undefined;
      try {
        [item] = await suggestNamed(ontologyId, [concept]);
      } catch (err) {
        throw new Error(failure(err, 'The concept could not be read'));
      }
      if (!item) return false;
      patch((prev) => ({ items: { ...prev.items, [concept]: item }, order: [...new Set([...prev.order, concept])] }));
      return true;
    },
    [ontologyId, patch],
  );

  /** What another tab chose and this one has not read: a concept further down the list, or a table. */
  const catchUp = useCallback(
    (concepts: string[]) => {
      for (const concept of concepts) {
        if (!dataRef.current) return;
        if (dataRef.current.items[concept]) void readTable(concept);
        else openNamed(concept).then((found) => (found ? readTable(concept) : undefined)).catch(() => undefined);
      }
    },
    [openNamed, readTable],
  );
  /** False once the browser refused to store: the choices of this visit are then all there is. */
  const stores = useRef(true);
  /** The choices as they are now, also those of a tab this one was not told about yet. */
  const held = useCallback((): Choices => (stores.current ? readChoices(userId, ontologyId) : choicesRef.current), [userId, ontologyId]);
  const adopt = useCallback(
    (next: Choices, own: string[] = []) => {
      const before = choicesRef.current;
      choicesRef.current = next;
      setChoices(next);
      catchUp(Object.keys(next).filter((c) => !own.includes(c) && JSON.stringify(next[c]) !== JSON.stringify(before[c])));
    },
    [catchUp],
  );
  /** Changes these concepts only (null: no choice any more), in what the browser holds now: another tab may have written. */
  const keep = useCallback(
    (changes: Record<string, Choice | null>) => {
      const next = { ...held() };
      for (const [concept, choice] of Object.entries(changes)) {
        if (choice) next[concept] = choice;
        else delete next[concept];
      }
      stores.current = writeChoices(userId, ontologyId, next);
      adopt(next, Object.keys(changes));
    },
    [userId, ontologyId, adopt, held],
  );
  // The browser tells the other tabs of a change, never the one that made it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (stores.current && (e.key === null || e.key === storageKey(userId, ontologyId))) adopt(readChoices(userId, ontologyId));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [userId, ontologyId, adopt]);
  /** Raised by every load, so a late answer never replaces a newer one. */
  const round = useRef(0);

  /** The suggestions for the tables a person chose; the pairs (`suggestionKey`) whose table is gone are returned. */
  const readChosen = useCallback(
    async (pairs: Array<{ concept: string; dataset: string }>): Promise<{ found: Record<string, DatasetSuggestion>; gone: Set<string> }> => {
      const found: Record<string, DatasetSuggestion> = {};
      const gone = new Set<string>();
      for (const part of chunks(pairs, SUGGESTIONS_MAX)) {
        let ask = part;
        while (ask.length > 0) {
          try {
            const page = await suggestMappings(ontologyId, { concepts: ask.map((c) => c.concept), choices: ask, pageSize: SUGGESTIONS_MAX });
            for (const item of page.items) if (item.suggestion) found[suggestionKey(item.concept, item.suggestion.dataset)] = item.suggestion;
            break;
          } catch (err) {
            if (!hasErrorCode(err, 'CHOICES_NOT_FOUND') && !hasErrorCode(err, 'CONCEPTS_NOT_FOUND')) throw err;
            const names = new Set([...detail(err, 'concepts'), ...detail(err, 'unknown')]);
            const tables = new Set(detail(err, 'datasets'));
            const rest = ask.filter((c) => !names.has(c.concept) && !tables.has(c.dataset));
            if (rest.length === ask.length) throw err;
            for (const c of ask) if (!rest.includes(c)) gone.add(suggestionKey(c.concept, c.dataset));
            ask = rest;
          }
        }
      }
      return { found, gone };
    },
    [ontologyId],
  );

  /** Reads everything and lays the choices over it. Rejects when that failed; true when it is what the screen shows. */
  const load = useCallback(
    async (after?: string): Promise<boolean> => {
      const mine = ++round.current;
      // The version first: a change after it makes the write stale, never wrong.
      const record = await getBusinessModel(ontologyId);
      const [business, graph, link, first] = await Promise.all([
        getBusinessOverview(ontologyId),
        getOntologyGraphOverview(ontologyId),
        getOntologyDataLink(ontologyId),
        suggestMappings(ontologyId, { pageSize: SUGGESTIONS_PAGE_SIZE }),
      ]);
      const items: Record<string, MappingSuggestion> = Object.fromEntries(first.items.map((i) => [i.concept, i]));
      const kept = Object.keys(choicesRef.current);
      const named = await suggestNamed(ontologyId, kept.filter((c) => !items[c]));
      for (const i of named) items[i.concept] = i;

      const connected = new Set(business.names.filter((_, i) => (overviewStatus(business.status[i]) ?? 'none') !== 'none'));
      const chosen = kept.flatMap((concept) => {
        const dataset = choicesRef.current[concept]?.dataset;
        return items[concept] && dataset && dataset !== items[concept].suggestion?.dataset ? [{ concept, dataset }] : [];
      });
      const { found, gone } = await readChosen(chosen);
      if (mine !== round.current) return false;

      const drop: Record<string, null> = {};
      const lost: Record<'data' | 'gone' | 'table', string[]> = { data: [], gone: [], table: [] };
      // Another tab may have chosen another table while this was read: that one was not asked about.
      const now = held();
      for (const concept of kept) {
        const choice = now[concept];
        if (!choice) continue;
        const label = items[concept] ? labelOf(items[concept], concept) : (choice.label ?? concept);
        const why = !items[concept] ? (connected.has(concept) ? 'data' : 'gone') : choice.dataset && gone.has(suggestionKey(concept, choice.dataset)) ? 'table' : null;
        if (!why) continue;
        drop[concept] = null;
        lost[why].push(label);
      }
      const joins: Join[] = graph.relationships.flatMap((r) => {
        const from = graph.datasets[r.from];
        const to = graph.datasets[r.to];
        return from && to ? [{ name: r.name, from: from.name, to: to.name }] : [];
      });
      const loaded: Loaded = {
        layerVersion: record.version,
        items,
        byDataset: found,
        joins,
        connected,
        link,
        order: [...first.items.map((i) => i.concept), ...named.map((i) => i.concept)],
        total: first.total,
        page: first.page,
        totalPages: first.totalPages,
      };
      dataRef.current = loaded;
      setData(loaded);
      setLoadError(null);
      setTableErrors({});
      keep(drop);
      // Chosen in another tab while this was read.
      catchUp(Object.keys(choicesRef.current));
      const dropped = [
        ...(lost.data.length > 0 ? [`${listOf(lost.data)} ${lost.data.length === 1 ? 'has' : 'have'} data already.`] : []),
        ...(lost.gone.length > 0 ? [`${listOf(lost.gone)} ${lost.gone.length === 1 ? 'is' : 'are'} no longer in the ontology.`] : []),
        ...(lost.table.length > 0 ? [`The table chosen for ${listOf(lost.table)} is no longer in the semantic model.`] : []),
      ];
      const text = [after, ...dropped, ...(dropped.length > 0 ? ['Your other choices are kept.'] : [])].filter(Boolean).join(' ');
      setNotice(text ? { severity: 'warning', text, refused: after !== undefined } : null);
      return true;
    },
    [ontologyId, held, keep, catchUp, readChosen],
  );

  const reload = useCallback(async () => {
    setLoadError(null);
    try {
      await load();
    } catch (err) {
      setLoadError(failure(err, 'The suggestions could not be read'));
    }
  }, [load]);

  useEffect(() => {
    if (!active) return undefined;
    void reload();
    return () => {
      round.current += 1;
    };
  }, [active, reload]);

  const fieldsRef = useRef(new Set<string>());
  /** Forgets what was read, never the choices: the graph is about to change (OSL.3). */
  const reset = useCallback(() => {
    round.current += 1;
    dataRef.current = null;
    fieldsRef.current.clear();
    setData(null);
    setFields({});
    setProblems({});
    setNotice(null);
  }, []);

  const loadMore = async () => {
    const now = dataRef.current;
    if (!now || loadingMore) return;
    const mine = round.current;
    setLoadingMore(true);
    try {
      const page = await suggestMappings(ontologyId, { page: now.page + 1, pageSize: SUGGESTIONS_PAGE_SIZE });
      if (mine === round.current) {
        patch((prev) => ({
          items: { ...Object.fromEntries(page.items.map((i) => [i.concept, i])), ...prev.items },
          order: [...new Set([...prev.order, ...page.items.map((i) => i.concept)])],
          total: page.total,
          page: page.page,
          totalPages: page.totalPages,
        }));
      }
    } catch (err) {
      setNotice({ severity: 'error', text: failure(err, 'More concepts could not be read') });
    } finally {
      setLoadingMore(false);
    }
  };

  const change = (concept: string, next: (choice: Choice) => Choice) => {
    keep({ [concept]: { ...next(choicesRef.current[concept] ?? EMPTY_CHOICE), label: labelOf(dataRef.current?.items[concept], concept) } });
    setProblems(({ [concept]: _gone, ...rest }) => rest);
  };

  const setDataset = (concept: string, dataset: string | null) => {
    change(concept, () => ({ dataset, fields: {}, relationships: {}, confirmed: false }));
    void readTable(concept);
  };
  /** A field or a join is one of a table, so the table is kept with it, also when another one is suggested later. */
  const table = (concept: string) => (dataRef.current ? datasetOf(concept, dataRef.current, choicesRef.current) : null);
  const setField = (concept: string, attribute: string, field: string | null) =>
    change(concept, (c) => ({ ...c, dataset: table(concept), fields: { ...c.fields, [attribute]: field }, confirmed: false }));
  const setRelationship = (concept: string, name: string, value: string | null) =>
    change(concept, (c) => ({ ...c, dataset: table(concept), relationships: { ...c.relationships, [name]: value }, confirmed: false }));
  const confirm = (concept: string) => {
    const now = dataRef.current;
    const view = now && viewOf(concept, now, choicesRef.current);
    const suggestion = now && suggestionFor(concept, now, choicesRef.current);
    if (view && suggestion) change(concept, (c) => confirmed(view, suggestion, c));
  };
  const takeBack = (concept: string) => change(concept, (c) => ({ ...c, confirmed: false }));

  /** The fields of a table, once; again after a failure. */
  const loadFields = useCallback(
    (dataset: string) => {
      if (fieldsRef.current.has(dataset)) return;
      fieldsRef.current.add(dataset);
      setFields((prev) => ({ ...prev, [dataset]: { names: null, error: null } }));
      getOntologyGraphDataset(ontologyId, dataset).then(
        (d) => setFields((prev) => ({ ...prev, [dataset]: { names: d.fields.map((f) => f.name), error: null } })),
        (err: unknown) => {
          fieldsRef.current.delete(dataset);
          setFields((prev) => ({ ...prev, [dataset]: { names: null, error: failure(err, 'The fields of this table could not be read') } }));
        },
      );
    },
    [ontologyId],
  );

  const views = useMemo(() => (data ? data.order.flatMap((c) => viewOf(c, data, choices) ?? []) : []), [data, choices]);
  const items = useMemo(() => toItems(views), [views]);

  /** One write of everything that is confirmed. Null when nothing was written. */
  const apply = async (): Promise<ConnectedResult | null> => {
    const now = dataRef.current;
    if (!now || applying || items.length === 0) return null;
    // A relationship to a concept that does not fit in this write would be refused.
    const sending = new Set(items.slice(0, APPLY_MAX).map((i) => i.concept));
    const target = new Map(views.flatMap((v) => v.relationships.map((r) => [`${v.concept}\n${r.name}`, r.concept] as const)));
    const sent = items.slice(0, APPLY_MAX).map((i) => ({
      ...i,
      relationships: i.relationships.filter((r) => {
        const to = target.get(`${i.concept}\n${r.name}`) as string;
        return sending.has(to) || now.connected.has(to);
      }),
    }));
    setApplying(true);
    setNotice(null);
    setProblems({});
    try {
      const done = await applyMappings(ontologyId, sent, now.layerVersion);
      const result = resultOf(done.layerVersion, sent, views, now.total);
      keep(Object.fromEntries([...sending].map((c) => [c, null])));
      return result;
    } catch (err) {
      const list = (err as { details?: { problems?: unknown } } | null)?.details?.problems;
      if (hasErrorCode(err, 'MAPPINGS_INVALID') && Array.isArray(list)) {
        const byConcept: Record<string, MappingProblem[]> = {};
        for (const p of list as MappingProblem[]) (byConcept[p.concept] ??= []).push(p);
        const names = Object.keys(byConcept).map((c) => labelOf(now.items[c], c));
        setProblems(byConcept);
        setNotice({ severity: 'error', text: `Nothing was connected. Look again at ${listOf(names.length > 4 ? [...names.slice(0, 3), countOf(names.length - 3, 'more concept')] : names)}.`, refused: true });
        return null;
      }
      const stale = isStaleLayer(err) || hasErrorCode(err, 'CONCEPT_ALREADY_CONNECTED');
      if (!stale && !gotNoAnswer(err)) {
        setNotice({ severity: 'error', text: failure(err, 'The concepts could not be connected'), refused: true });
        return null;
      }
      const said = stale
        ? 'Someone else changed this ontology, so nothing was connected. The latest state is loaded: check it, then connect again.'
        : 'Knecta did not answer, so the latest state was loaded.';
      try {
        await load(said);
      } catch {
        setNotice({ severity: 'error', text: stale ? 'Someone else changed this ontology, so nothing was connected. Reload the page: your choices are kept.' : 'Knecta did not answer. Your choices are kept: check your connection, then try again.', refused: true });
      }
      return null;
    } finally {
      setApplying(false);
    }
  };

  return {
    ontologyId,
    data,
    views,
    ready: items.length,
    loadError,
    reload,
    reset,
    notice,
    clearNotice: () => setNotice(null),
    problems,
    tableErrors,
    readTable,
    fields,
    loadFields,
    loadMore,
    loadingMore,
    openNamed,
    setDataset,
    setField,
    setRelationship,
    confirm,
    takeBack,
    applying,
    apply,
  };
}

export type ConnectData = ReturnType<typeof useConnectData>;
export type { ConceptView };
