/**
 * SMA.4 (#622): the dataset draft. Builds the evidence the describe prompt
 * reads from the fragment and the stored profile counts, and writes the
 * answer over a copy of the fragment: descriptions, display names, synonyms
 * and instructions only. Name, source, keys, expressions, data types, time
 * flags and the list of fields come from the fragment and never change.
 * Pure: no database, no logging.
 */
import { compileDenyPatterns } from '../../ontologies/value-index/deny-patterns';
import { columnKind } from '../../discovery/table-profile-sql';
import { ALL_EMPTY_DESCRIPTION, validateDescribeAnswer, type DescribeOutput } from '../agent/describe/describe-output';
import { knectaValue, setKnectaValues } from '../agent/osi/knecta-extensions';
import type { ColumnProfile, TableProfile } from '../agent/profile/table-profile';
import { datasetTable, isQueryDataset } from '../sources/dataset-source';
import { definitionOf } from '../elements/element-document';
import { storedFormula } from '../elements/metric-recheck';
import { sourceColumnOf } from '../elements/source-columns';
import { buildDatasetFacts, buildFieldFacts, fieldsOf, type FieldFactsOptions } from '../suggestions/suggestion-input';
import { clone, isObj, mergeSynonyms, setAiContext, text } from './draft-document';
import { DROP_REASONS, type Draft, type Dropped, type Fragment, type StoredEvidence } from './draft-types';

/**
 * The fragment as a table profile. `evidenceName` is the stored dataset whose
 * profile counts hold for it, or null for an unsaved dataset: its columns
 * then read as "profile unavailable".
 */
export function profileFromFragment(
  dataset: Fragment,
  opts: { doc: unknown; evidence: StoredEvidence; evidenceName: string | null; facts: FieldFactsOptions; maxFields: number },
): TableProfile {
  const { evidenceName } = opts;
  const at = datasetTable(dataset);
  const schema = at?.schema ?? '';
  const facts = buildDatasetFacts(dataset, evidenceName ? opts.evidence.dataset.get(evidenceName) : undefined);
  const primaryKey = new Set(facts.primaryKey.map((k) => k.toLowerCase()));
  const deny = compileDenyPatterns(opts.facts.denyPatterns);

  const columns = fieldsOf(dataset)
    .slice(0, opts.maxFields)
    .map((field): ColumnProfile => {
      const f = buildFieldFacts(dataset.name, field, evidenceName ? opts.evidence.field.get(`${evidenceName}.${field.name}`) : undefined, opts.facts);
      const column = sourceColumnOf(field);
      // A renamed field keeps the deny rule of the column behind it; a computed one may read a denied column
      const readsDenied = column === null ? deny.expression(storedFormula(field, null)) : deny.name(column);
      const sampleValues = readsDenied ? [] : f.sampleValues;
      const known = f.profile !== undefined || sampleValues.length > 0;
      const comment = [f.description, column === null ? `Computed as ${storedFormula(field, null)}` : ''].filter(Boolean).join(' ');
      return {
        name: field.name,
        dataType: f.dataType ?? 'unknown',
        kind: columnKind(f.dataType),
        isPrimaryKey: primaryKey.has(field.name.toLowerCase()) || f.isPrimaryKey === true,
        isNullable: true,
        comment: comment || null,
        status: known ? 'profiled' : 'inconclusive',
        distinctCount: f.profile?.distinctCount ?? null,
        emptyCount: null,
        emptyShare: f.profile?.emptyShare ?? null,
        isUnique: f.profile?.isUnique ?? null,
        allEmpty: f.profile?.allEmpty ?? null,
        min: null,
        max: null,
        dateFormat: f.profile?.dateFormat ?? null,
        sampleValues,
      };
    });

  const relationships: unknown[] = definitionOf(opts.doc)?.relationships ?? [];
  return {
    // A query dataset is named by its dataset: its query text never enters a prompt (#673)
    table: at ? `${at.schema}.${at.table}` : isQueryDataset(dataset) ? dataset.name : text(dataset.source) || dataset.name,
    schema,
    name: dataset.name,
    status: 'partial',
    comment: facts.description ?? null,
    rowCountEstimate: facts.rowCountEstimate ?? null,
    sampledRows: facts.sampledRows ?? null,
    sampleRowsLimit: 0,
    columns,
    // The joins of the model say what a key points at
    foreignKeys: (Array.isArray(relationships) ? relationships : [])
      .filter((r): r is Fragment => isObj(r) && r.from === (evidenceName ?? dataset.name) && Array.isArray(r.from_columns) && Array.isArray(r.to_columns))
      .map((r) => ({
        constraintName: String(r.name ?? ''),
        fromSchema: schema,
        fromTable: dataset.name,
        fromColumns: r.from_columns,
        toSchema: '',
        toTable: String(r.to ?? ''),
        toColumns: r.to_columns,
      })),
    declaredUniqueKeys: [],
    uniqueKeyCandidates: [],
    warehouseQueries: 0,
  };
}

/** One describe answer: what it says, and what it leaves out or invents. Null when it cannot be read. */
export function readDescribeAnswer(candidate: unknown, dataset: string, columns: string[]): { value: DescribeOutput; dropped: Dropped[] } | null {
  const checked = validateDescribeAnswer(candidate, columns);
  if (!checked.value) return null;
  const answered = new Set(checked.value.fields.map((f) => f.name));
  const known = new Set(columns.map((c) => c.toLowerCase()));
  const named: unknown[] = isObj(candidate) && Array.isArray(candidate.fields) ? candidate.fields : [];
  const unknown = named.map((f) => (isObj(f) ? text(f.name) : '')).filter((n) => n !== '' && !known.has(n.toLowerCase()));
  return {
    value: checked.value,
    dropped: [
      ...[...new Set(unknown)].map((n) => ({ what: `${dataset}.${n}`, reason: DROP_REASONS.unknownField })),
      ...columns.filter((c) => !answered.has(c)).map((c) => ({ what: `${dataset}.${c}`, reason: DROP_REASONS.notAnswered })),
    ],
  };
}

/** The fragment with the drafted texts. A text the model did not give leaves the current one. */
export function applyDescribeAnswer(fragment: Fragment, profile: TableProfile, answers: DescribeOutput[]): Draft {
  const out = clone(fragment);
  const about = answers[0].dataset;
  if (text(about.label)) {
    // The 0.1.1 dataset has no `label` key: an older top-level one moves to the Knecta extension
    delete out.label;
    setKnectaValues(out, { label: text(about.label) });
  }
  if (text(about.description)) out.description = text(about.description);
  setAiContext(out, {
    synonyms: mergeSynonyms(out, about.synonyms, out.name),
    ...(text(about.instructions) ? { instructions: text(about.instructions) } : {}),
  });

  const drafted = new Map(answers.flatMap((a) => a.fields).map((f) => [f.name.toLowerCase(), f]));
  const columns = new Map(profile.columns.map((c) => [c.name.toLowerCase(), c]));
  let described = 0;
  for (const field of fieldsOf(out)) {
    const answer = drafted.get(field.name.toLowerCase());
    if (!answer) continue;
    if (text(answer.label)) field.label = text(answer.label);
    const description = columns.get(field.name.toLowerCase())?.allEmpty ? text(field.description) || ALL_EMPTY_DESCRIPTION : text(answer.description);
    if (description) field.description = description;
    if (text(field.description)) described += 1;
    setAiContext(field, { synonyms: mergeSynonyms(field, answer.synonyms, field.name) });
  }
  const evidence = profile.columns.some((c) => c.distinctCount !== null) ? 'names, data types and the stored profile' : 'names and data types';
  return {
    fragment: out,
    reason: `Drafted from the ${evidence}. ${described} of ${fieldsOf(out).length} fields have a description.`,
  };
}

/** The data type of a field, wherever it is stored. */
export function fieldType(field: unknown): string | undefined {
  return text(knectaValue(field, 'data_type')) || undefined;
}
