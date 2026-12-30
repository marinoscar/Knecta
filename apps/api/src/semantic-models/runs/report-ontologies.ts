/**
 * The ontologies that the stored report of a regeneration run names
 * (`regeneration.outOfDateOntologies`), as the reader of the run may see them
 * (ACC.12, #1386; docs/specs/ACCESS-CONTROL.md, "Runs"). The report is stored
 * for everyone and has the ids and names of all of them, so they are left out
 * when it is read. Every answer with a run goes through here.
 */
import { isAdministrator, type PersonActor } from '../../access/access-actor';
import type { AccessService } from '../../access/access.service';

type Stored = Record<string, unknown>;
const isObject = (value: unknown): value is Stored => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The `regeneration` block of a stored report, or null: only a regeneration that completed has one. */
function regenerationOf(report: unknown): Stored | null {
  return isObject(report) && isObject(report.regeneration) ? report.regeneration : null;
}

const entriesOf = (regeneration: Stored | null): unknown[] =>
  regeneration && Array.isArray(regeneration.outOfDateOntologies) ? regeneration.outOfDateOntologies : [];

const idOf = (entry: unknown): string | null => (isObject(entry) && typeof entry.id === 'string' ? entry.id : null);

/**
 * The runs with reports that name only the ontologies the person reaches;
 * `outOfDateOntologiesHidden` counts the others, those deleted since included.
 * One query for all runs, none when no report names an ontology. Without a
 * person, or when their access cannot be read, no ontology is named.
 */
export async function withReachableReportOntologies<T extends { report?: unknown }>(
  access: Pick<AccessService, 'levelsOf'>,
  person: PersonActor | null,
  runs: readonly T[],
  onError: (error: unknown) => void = () => undefined,
): Promise<T[]> {
  const everything = person !== null && isAdministrator(person);
  const ids = [...new Set(runs.flatMap((run) => entriesOf(regenerationOf(run.report)).flatMap((entry) => idOf(entry) ?? [])))];
  let reached: ReadonlyMap<string, unknown> = new Map();
  if (person && !everything && ids.length > 0) {
    try {
      reached = await access.levelsOf(person, 'ontology', ids);
    } catch (error) {
      onError(error);
    }
  }
  return runs.map((run) => {
    const regeneration = regenerationOf(run.report);
    if (!regeneration) return run;
    const all = entriesOf(regeneration);
    const seen = everything ? all : all.filter((entry) => reached.has(idOf(entry) ?? ''));
    return {
      ...run,
      report: {
        ...(run.report as Stored),
        regeneration: { ...regeneration, outOfDateOntologies: seen, outOfDateOntologiesHidden: all.length - seen.length },
      },
    };
  });
}
