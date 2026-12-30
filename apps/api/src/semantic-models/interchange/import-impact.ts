/**
 * OSL.9 (#1512): what an import of a file takes from the ontologies of a
 * semantic model, said before a person imports it. Reads only: no ontology,
 * concept or mapping is changed.
 *
 * The answer holds names: it goes into the response of an import and into a
 * workbook's report, never into a log line, an audit row, steps or counts.
 */
import type { PersonActor } from '../../access/access-actor';
import type { AccessService } from '../../access/access.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { extractElements } from '../elements/element-document';
import { mappableNames, readImpactOfChange, type LostMapping } from '../history/restore-impact';
import type { ModelSource } from '../sources/source-rows';

/** Most concepts listed by one impact. */
export const MAX_IMPACT_CONCEPTS = 200;

/** By weight: a concept is told the first that holds for it. */
const REASONS = ['table_removed', 'table_renamed', 'field_removed', 'field_renamed'] as const;
export type ImpactReason = (typeof REASONS)[number];

export interface ImpactConcept {
  ontologyId: string;
  ontologyName: string;
  name: string;
  displayName: string;
  reason: ImpactReason;
  table: string;
  renamedTo?: string;
}

export interface ImportImpact {
  concepts: ImpactConcept[];
  verifiedQueries: number;
  ontologiesToRebuild: { id: string; name: string }[];
  /** About ontologies the person does not reach: numbers only. */
  hidden: { concepts: number; verifiedQueries: number; ontologies: number };
}

export const NO_IMPACT: ImportImpact = {
  concepts: [],
  verifiedQueries: 0,
  ontologiesToRebuild: [],
  hidden: { concepts: 0, verifiedQueries: 0, ontologies: 0 },
};

/** A rename that is known for sure: a workbook row kept the id of its element. */
export interface KnownRename {
  kind: string;
  from: string;
  to: string;
}

export interface ImportImpactTarget {
  semanticModelId: string;
  sources: readonly ModelSource[];
  /** The stored document. */
  before: unknown;
  /** The document the import would store. */
  after: unknown;
  /** By element key (`dataset`, `dataset.field`). Without one, a new name is a removal: nothing is guessed. */
  renames?: readonly KnownRename[];
}

export async function readImportImpact(
  prisma: PrismaService,
  access: AccessService,
  person: PersonActor,
  { semanticModelId, sources, before, after, renames = [] }: ImportImpactTarget,
): Promise<ImportImpact> {
  // Concept mappings are read without letter case, so a change of case is no rename
  const renamed = new Map(
    renames
      .filter((r) => (r.kind === 'dataset' || r.kind === 'field') && r.from.toLowerCase() !== r.to.toLowerCase())
      .map((r) => [r.from.toLowerCase(), r.to]),
  );
  const renamedAway = new Set(renamed.keys());
  const kept = mappableNames(after);
  const elements = extractElements(before);
  const touched = elements.flatMap((e) => {
    if (e.kind !== 'dataset' && e.kind !== 'field') return [];
    const name = e.key.toLowerCase();
    return kept.has(name) && !renamedAway.has(name) ? [] : [{ kind: e.kind, key: e.key }];
  });

  const { users, visible, outOfDate } = await readImpactOfChange(
    prisma,
    access,
    person,
    { semanticModelId, model: before, sources },
    { after, touched, renamedAway },
  );

  // Names as the model has them, whatever the letter case of a mapping
  const datasets = new Map(elements.flatMap((e) => (e.kind === 'dataset' ? [[e.key.toLowerCase(), e.name] as const] : [])));
  const whatGoes = ({ dataset, field }: LostMapping['refs'][number]): Pick<ImpactConcept, 'reason' | 'table' | 'renamedTo'> => {
    const key = dataset.toLowerCase();
    const table = datasets.get(key) ?? dataset;
    const tableNow = renamed.get(key);
    if (tableNow !== undefined) return { reason: 'table_renamed', table, renamedTo: tableNow };
    if (!kept.has(key)) return { reason: 'table_removed', table };
    const fieldNow = renamed.get(`${key}.${field.toLowerCase()}`);
    // The dataset stays, so the new key of the field starts with its name
    return fieldNow === undefined ? { reason: 'field_removed', table } : { reason: 'field_renamed', table, renamedTo: fieldNow.slice(table.length + 1) };
  };

  const reached = new Set(visible.concepts.map((c) => `${c.ontologyId}\u0000${c.name}`));
  const listed = users.lost.filter((l) => reached.has(`${l.ontologyId}\u0000${l.concept}`));
  const rows = listed.length
    ? await prisma.ontologyConcept.findMany({
        where: { ontologyId: { in: [...new Set(listed.map((l) => l.ontologyId))] }, name: { in: [...new Set(listed.map((l) => l.concept))] } },
        select: { ontologyId: true, name: true, displayName: true, ontology: { select: { name: true } } },
      })
    : [];
  const named = new Map(rows.map((r) => [`${r.ontologyId}\u0000${r.name}`, r]));
  const concepts = listed.flatMap((l): ImpactConcept[] => {
    const row = named.get(`${l.ontologyId}\u0000${l.concept}`);
    if (!row) return [];
    const [first] = l.refs.map(whatGoes).sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason));
    return [{ ontologyId: l.ontologyId, ontologyName: row.ontology.name, name: l.concept, displayName: row.displayName || l.concept, ...first }];
  });
  concepts.sort((a, b) => a.ontologyName.localeCompare(b.ontologyName) || a.displayName.localeCompare(b.displayName));

  return {
    concepts: concepts.slice(0, MAX_IMPACT_CONCEPTS),
    verifiedQueries: visible.verifiedQueries.length,
    ontologiesToRebuild: outOfDate.ontologies.map(({ id, name }) => ({ id, name })),
    hidden: { ...visible.hidden, ontologies: outOfDate.hidden },
  };
}
