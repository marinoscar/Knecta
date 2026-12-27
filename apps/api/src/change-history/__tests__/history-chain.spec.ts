/**
 * CH.2 (#1163): random writes of a model, recorded as the recorder will do it.
 * Every version must rebuild, from the nearest full copy, to the hash, the
 * document and the rows it had.
 */
import { createHash, randomUUID } from 'crypto';
import { stableJson } from '../../semantic-models/elements/element-document';
import type { HistoryState, StateDiff } from '../change-types';
import { diffStates, rowContent } from '../diff';
import { createLineageOf, lineageKey } from '../lineage';
import { documentFromState } from '../model-state';
import { applyChangeSet, rebuild, stateHash } from '../rebuild';
import { packState, unpackState, wantsFullCopy } from '../snapshot';
import { copy, expr, field, read, row, rowsFor, salesDocument, type Stored } from './fixtures';

/** A small generator with a seed, so that a failure can be repeated. */
function random(seed: number) {
  let s = seed;
  const next = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const int = (n: number) => Math.floor(next() * n);
  return { int, pick: <T>(list: readonly T[]): T | undefined => list[int(list.length)], chance: (p: number) => next() < p };
}
type Random = ReturnType<typeof random>;

const def = (s: Stored) => s.document.semantic_model[0];
const dropRows = (s: Stored, gone: (key: string, kind: string) => boolean) => (s.rows = s.rows.filter((r) => !gone(r.key, r.kind)));
const childOf = (dataset: string) => (key: string) => key.startsWith(`${dataset}.`) || key.startsWith(`${dataset}::`);

/** What a person or a run can do to a model. Each keeps the rows in step, as `syncElements` does. */
const EDITS: ((s: Stored, r: Random, n: number) => void)[] = [
  function addDataset(s, _r, n) {
    // Few names: a removed one comes back
    const name = `d${n % 5}`;
    if (def(s).datasets.some((d: any) => d.name === name)) return;
    dropRows(s, (k, kind) => (kind === 'dataset' && k === name) || childOf(name)(k));
    def(s).datasets.push({ name, source: `v.p.${name}`, fields: [field('id'), field('x')] });
    s.rows.push(row('dataset', name), row('field', `${name}.id`), row('field', `${name}.x`));
  },
  function removeDataset(s, r) {
    if (def(s).datasets.length < 2) return;
    const [gone] = def(s).datasets.splice(r.int(def(s).datasets.length), 1);
    dropRows(s, (k, kind) => (kind === 'dataset' && k === gone.name) || childOf(gone.name)(k));
  },
  function renameDataset(s, r, n) {
    const ds: any = r.pick(def(s).datasets);
    const to = `renamed ${n % 4}.x`;
    if (!ds || s.rows.some((x) => x.kind === 'dataset' && x.key === to)) return;
    const from = ds.name;
    ds.name = to;
    for (const x of s.rows) if ((x.kind === 'dataset' && x.key === from) || childOf(from)(x.key)) x.key = to + x.key.slice(from.length);
  },
  function shuffle(s, r) {
    const lists = [def(s).datasets, def(s).metrics, def(s).relationships, ...def(s).datasets.map((d: any) => d.fields)].filter(Boolean);
    const list = r.pick(lists)!;
    if (list.length > 1) list.push(...list.splice(0, 1 + r.int(list.length - 1)));
  },
  function editField(s, r, n) {
    const f: any = r.pick((r.pick(def(s).datasets) as any)?.fields ?? []);
    if (f) f.description = `edited ${n}`;
  },
  function addField(s, _r, n) {
    const ds: any = _r.pick(def(s).datasets);
    const name = `f${n % 3}`;
    if (!ds || s.rows.some((x) => x.key === `${ds.name}.${name}`)) return;
    (ds.fields ??= []).unshift(field(name));
    s.rows.push(row('field', `${ds.name}.${name}`));
  },
  function removeField(s, r) {
    const ds: any = r.pick(def(s).datasets);
    if (!ds?.fields?.length) return;
    const [gone] = ds.fields.splice(r.int(ds.fields.length), 1);
    dropRows(s, (k, kind) => kind === 'field' && k === `${ds.name}.${gone.name}`);
  },
  function addMetric(s, r, n) {
    const ds: any = r.pick(def(s).datasets);
    const onDataset = r.chance(0.5) && ds;
    const name = `m${n % 4}`;
    const key = onDataset ? `${ds.name}::${name}` : name;
    if (s.rows.some((x) => x.kind === 'metric' && x.key === key)) return;
    ((onDataset ? ds : def(s)).metrics ??= []).push({ name, expression: expr(`COUNT(${n})`) });
    s.rows.push(row('metric', key));
  },
  function rejectOrAcceptMetric(s, r) {
    const x = r.pick(s.rows.filter((y) => y.kind === 'metric' && !y.key.includes('::')));
    if (!x) return;
    const list = (def(s).metrics ??= []);
    if (x.inModel) {
      const index = list.findIndex((m: any) => m.name === x.key);
      const [fragment] = list.splice(index, 1);
      Object.assign(x, { inModel: false, reviewStatus: 'rejected', proposal: { kind: 'metric', key: x.key, index, fragment } });
    } else {
      list.splice((x.proposal as any).index, 0, (x.proposal as any).fragment);
      Object.assign(x, { inModel: true, reviewStatus: 'accepted', proposal: null });
    }
  },
  function review(s, r) {
    for (const x of s.rows) {
      if (r.chance(0.3) && x.inModel) Object.assign(x, { reviewStatus: 'accepted', decidedAt: new Date().toISOString(), evidence: { n: r.int(9) } });
    }
  },
  function checkAgain(s, r) {
    const x = r.pick(s.rows);
    if (x) Object.assign(x, { checkStatus: r.pick(['passed', 'failed', 'inconclusive']), evidence: { n: r.int(9) } });
  },
  function domains(s, r) {
    const ds: any = r.pick(def(s).datasets);
    if (!ds) return;
    const rest = (ds.custom_extensions ?? []).filter((e: any) => !/"domain"/.test(e.data));
    ds.custom_extensions = [...rest, { vendor_name: 'COMMON', data: JSON.stringify({ knecta: { domain: r.pick(['Sales', 'People']) } }) }];
  },
  function context(s, r, n) {
    if (r.chance(0.3)) s.parts.splice(r.int(s.parts.length + 1), 1);
    else s.parts.splice(r.int(s.parts.length + 1), 0, { id: randomUUID(), kind: 'text', title: r.chance(0.5) ? '' : `file ${n}`, text: `text ${n % 3}` });
  },
  function rowsWrittenAgain(s) {
    s.rows = s.rows.map((x) => ({ ...x, id: randomUUID() }));
  },
  function rootKeys(s, _r, n) {
    s.document[`x-${n % 2}`] = n % 3 === 0 ? null : { n };
  },
  function duplicates(s, r) {
    const list = (def(s).metrics ??= []);
    const i = list.findIndex((m: any) => m.name === undefined);
    if (i >= 0) list.splice(i, 1);
    else list.splice(r.int(list.length + 1), 0, { description: 'no name' });
  },
  function relationshipsListGone(s) {
    if (def(s).relationships) {
      delete def(s).relationships;
      dropRows(s, (_k, kind) => kind === 'relationship');
    } else def(s).relationships = [];
  },
];

interface Recorded {
  hash: string;
  document: string;
  rows: string;
  copy: Buffer | null;
  diff: StateDiff;
}

const rowsText = (state: HistoryState) =>
  stableJson(Object.fromEntries([...state.items.values()].filter((i) => i.side.row).map((i) => [`${i.kind}:${i.key}`, rowContent(i.side.row)])));

describe('a chain of versions', () => {
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))('every version of 60 random writes rebuilds exactly (seed %i)', async (seed) => {
    const r = random(seed * 7919);
    const stored: Stored = { document: salesDocument(), rows: rowsFor(salesDocument()), parts: [] };
    let state = read(stored);
    const versions: Recorded[] = [
      { hash: stateHash(state), document: stableJson(stored.document), rows: rowsText(state), copy: (await packState(state)).data, diff: { items: [], order: null, summary: { counts: {}, labels: [] } } },
    ];
    const removed = new Map<string, string>();
    let fallbacks = 0;
    for (let n = 1; n <= 60; n++) {
      for (let e = 0; e <= r.int(3); e++) r.pick(EDITS)!(stored, r, r.int(50));
      const after = read(stored, state, removed);
      // Each item has a lineage of its own, and the document is still whole
      expect(new Set(after.items.keys()).size).toBe(after.items.size);
      expect(stableJson(documentFromState(after))).toBe(stableJson(stored.document));
      const diff = diffStates(state, after);
      const hash = stateHash(after);
      const exact = stateHash(applyChangeSet(state, copy(diff.items), copy(diff.order))) === hash;
      if (!exact) fallbacks++;
      for (const item of diff.items) if (item.change === 'removed') removed.set(lineageKey(item), item.lineageId);
      versions.push({
        hash,
        document: stableJson(stored.document),
        rows: rowsText(after),
        copy: !exact || wantsFullCopy(n + 1, 'element_edited', 25) ? (await packState(after)).data : null,
        diff: copy(diff),
      });
      state = after;
    }
    for (let v = 0; v < versions.length; v++) {
      let start = v;
      while (!versions[start].copy) start--;
      const rebuilt = rebuild(await unpackState(versions[start].copy!), versions.slice(start + 1, v + 1).map((x) => x.diff));
      expect(stateHash(rebuilt)).toBe(versions[v].hash);
      expect(stableJson(documentFromState(rebuilt))).toBe(versions[v].document);
      expect(rowsText(rebuilt)).toBe(versions[v].rows);
    }
    // The change sets say it all: a full copy is the exception, not how exactness is reached
    expect(fallbacks).toBeLessThanOrEqual(3);
  });
});

describe('the state hash', () => {
  it('is the sha256 of the stable JSON of the whole state, whatever the order of the items', () => {
    const state = read({ document: salesDocument(), rows: rowsFor(salesDocument()), parts: [{ id: null, kind: 'text', title: '', text: 'x' }] });
    const items = Object.fromEntries(
      [...state.items].map(([id, { kind, key, parentLineageId, side }]) => [id, { kind, key, parentLineageId, content: { fragment: side.fragment, row: rowContent(side.row) } }]),
    );
    const whole = createHash('sha256').update(stableJson({ items, order: state.order })).digest('hex');
    expect(stateHash(state)).toBe(`sha256:${whole}`);
    expect(stateHash({ ...state, items: new Map([...state.items].reverse()) })).toBe(stateHash(state));
    expect(stateHash(state, new Map())).toBe(stateHash(state));
  });

  it('survives a full copy', async () => {
    const state = read({ document: salesDocument(), rows: rowsFor(salesDocument()), parts: [] });
    const { data, rawBytes } = await packState(state);
    expect(rawBytes).toBeGreaterThan(data.length);
    const back = await unpackState(data);
    expect(back).toEqual(state);
    expect(stateHash(back)).toBe(stateHash(state));
  });

  it('refuses a full copy it cannot read', async () => {
    await expect(unpackState(Buffer.from('not gzip'))).rejects.toMatchObject({ reason: 'snapshot_unreadable' });
    const { gzipSync } = jest.requireActual<typeof import('zlib')>('zlib');
    await expect(unpackState(gzipSync('{"format":99,"items":[],"order":{}}'))).rejects.toMatchObject({ reason: 'snapshot_unreadable' });
  });
});

describe('lineage', () => {
  const state = (items: [string, string, string, string | null, string | null][]): HistoryState => ({
    items: new Map(items.map(([id, kind, key, elementId, parentLineageId]) => [id, { kind: kind as any, key, elementId, parentLineageId, side: { fragment: {}, row: null } }])),
    order: {},
  });
  const entry = (kind: string, key: string, elementId: string | null = null, parentLineageId: string | null = null) => ({ kind: kind as any, key, elementId, parentLineageId });
  const give = (previous: HistoryState | null, entries: ReturnType<typeof entry>[], removed?: Map<string, string>) => {
    let n = 0;
    const lineageOf = createLineageOf({ previous, entries, removed, newId: () => `new${++n}` });
    return entries.map(lineageOf);
  };

  it('follows the row through a rename, also when another element takes its key', () => {
    const previous = state([['A', 'metric', 'a', 'row1', null]]);
    expect(give(previous, [entry('metric', 'a', 'row2'), entry('metric', 'b', 'row1')])).toEqual(['new1', 'A']);
  });

  it('follows the key when the row was written again, and never gives one lineage twice', () => {
    const previous = state([['A', 'metric', 'a', 'row1', null], ['T1', 'context', 'Text', null, null], ['T2', 'context', 'Text', null, null]]);
    const parts = [entry('context', 'Text'), entry('context', 'Text'), entry('context', 'Text')];
    expect(give(previous, [entry('metric', 'a', 'row9'), ...parts])).toEqual(['A', 'T1', 'T2', 'new1']);
  });

  it('gives a removed element its lineage back, unless that element lives under another key', () => {
    const removed = new Map([[lineageKey(entry('metric', 'a')), 'A'], [lineageKey(entry('metric', 'c')), 'B']]);
    expect(give(state([['B', 'metric', 'b', 'row1', null]]), [entry('metric', 'a', 'row2'), entry('metric', 'c', 'row3')], removed)).toEqual(['A', 'new1']);
    expect(give(state([]), [entry('field', 'a', 'row2')], removed)).toEqual(['new1']);
  });

  it('tells business relationships of one name apart by their concept', () => {
    const previous = state([['R1', 'concept_relationship', 'has', 'x', 'C1'], ['R2', 'concept_relationship', 'has', 'y', 'C2']]);
    expect(give(previous, [entry('concept_relationship', 'has', 'z', 'C2'), entry('concept_relationship', 'has', 'w', 'C1')])).toEqual(['R2', 'R1']);
  });
});
