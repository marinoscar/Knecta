/**
 * #1325: the source that a dataset of an older version read, for a restore of
 * one element and of a whole model. A model with one source names it nowhere.
 * Pure: no database, no logging.
 */
import type { ElementSide, HistoryState } from '../../change-history/change-types';
import type { ElementProposal } from '../elements/element-document';
import { isQueryDataset, setQuerySources, statedSourceKey, statedSourceKeys, type SourceRef } from '../sources/dataset-source';

type Obj = Record<string, any>;

/** The dataset of a side: the one in the model, else what is kept of a rejected one. */
export const datasetOf = (side: ElementSide | undefined): Obj | null => side?.fragment ?? (side?.row?.proposal as Partial<ElementProposal> | null | undefined)?.fragment ?? null;

export const withDataset = (side: ElementSide, fragment: Obj): ElementSide =>
  side.fragment ? { ...side, fragment } : { ...side, row: { ...side.row!, proposal: { ...(side.row!.proposal as Obj), fragment } } };

/**
 * The one source that a model with several had in an older version; null when
 * that cannot be told. With several sources every dataset names its own, so a
 * version that names no other than the first had only that one: a source is
 * added at the end and never taken away. A dataset from a query names its
 * source also in a model with one.
 */
export function onlySourceThen(target: HistoryState, sources: readonly SourceRef[]): string | null {
  if (sources.length <= 1) return null;
  const datasets = [...target.items.values()].flatMap((i) => (i.kind === 'dataset' ? (datasetOf(i.side) ?? []) : []));
  return datasets.every((d) => [statedSourceKey(d) ?? [], statedSourceKeys(d)].flat().every((key) => key === sources[0].key)) ? sources[0].key : null;
}

/** The side with `key` as the source of its query (#1325); as it is when it is not a dataset from a query, already names one, or `key` is null. */
export function withQuerySource(side: ElementSide, sources: readonly SourceRef[], key: string | null): ElementSide {
  const dataset = datasetOf(side);
  if (key === null || !dataset || !isQueryDataset(dataset, sources) || statedSourceKeys(dataset).length > 0) return side;
  const copy = structuredClone(dataset);
  setQuerySources(copy, [key]);
  return withDataset(side, copy);
}
