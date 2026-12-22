/**
 * Step 1 of the domain suggestion (SMQ.19, #482): candidate domains from the
 * database schemas of the datasets. Deterministic, no model call.
 *
 * - Datasets in more than one schema: each schema is a candidate domain,
 *   its name turned into words (`HumanResources` -> "Human resources").
 * - A default schema (`dbo`, `public`) is never a domain when other schemas
 *   exist: it usually holds what belongs nowhere.
 * - A table that looks technical by name (logs, audit, migrations, version
 *   tables) is left unassigned.
 * - A single schema gives no domain: the schema says nothing then.
 */
import type { DomainAssignments, DomainEntry } from './domain-document';

export interface SchemaDomainDataset {
  name: string;
  schema: string | null;
  table: string | null;
}

export interface SchemaDomainResult {
  domains: DomainEntry[];
  /** One entry per dataset; `domain: null` when step 1 leaves it unassigned. */
  assignments: DomainAssignments;
  /** Dataset names that look technical (left unassigned). */
  technical: string[];
}

export const DEFAULT_SCHEMAS: ReadonlySet<string> = new Set(['dbo', 'public']);

const TECHNICAL_TABLES: ReadonlySet<string> = new Set([
  'log',
  'logs',
  'errorlog',
  'databaselog',
  'audit',
  'audit_log',
  'migrations',
  'schema_migrations',
  '__efmigrationshistory',
  'sysdiagrams',
  'buildversion',
  'awbuildversion',
  'flyway_schema_history',
]);

const TECHNICAL_SUFFIXES = ['_log', '_audit', '_history'];

export function isDefaultSchema(schema: string | null | undefined): boolean {
  return !!schema && DEFAULT_SCHEMAS.has(schema.trim().toLowerCase());
}

/**
 * A table that holds logs, audit rows, migrations or a version stamp, by
 * name. The suffix rule (`_log`, `_audit`, `_history`) applies only in a
 * default schema: `Sales.order_history` is business data.
 */
export function isTechnicalTable(schema: string | null | undefined, table: string | null | undefined): boolean {
  const t = (table ?? '').trim().toLowerCase();
  if (t === '') return false;
  if (TECHNICAL_TABLES.has(t)) return true;
  return isDefaultSchema(schema) && TECHNICAL_SUFFIXES.some((s) => t.endsWith(s));
}

/** `HumanResources` -> "Human resources", `sales_ops` -> "Sales ops", `HRData` -> "HR data". */
export function humaniseSchemaName(schema: string): string {
  const words = schema
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => (/^[A-Z0-9]{2,4}$/.test(w) && /[A-Z]/.test(w) ? w : w.toLowerCase()));
  if (words.length === 0) return schema.trim();
  const [first, ...rest] = words;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(' ');
}

export function schemaDomains(datasets: SchemaDomainDataset[]): SchemaDomainResult {
  const assignments: DomainAssignments = {};
  for (const d of datasets) assignments[d.name] = { domain: null };
  const technical = datasets.filter((d) => isTechnicalTable(d.schema, d.table)).map((d) => d.name);
  const schemas = new Set(datasets.map((d) => (d.schema ?? '').trim().toLowerCase()).filter(Boolean));
  if (schemas.size <= 1) return { domains: [], assignments, technical };

  const technicalSet = new Set(technical);
  const domains: DomainEntry[] = [];
  const byKey = new Map<string, DomainEntry>();
  for (const d of datasets) {
    const schema = (d.schema ?? '').trim();
    if (schema === '' || isDefaultSchema(schema) || technicalSet.has(d.name)) continue;
    const name = humaniseSchemaName(schema).slice(0, 60);
    let entry = byKey.get(name.toLowerCase());
    if (!entry) {
      entry = { name, description: `Tables of the ${schema} schema.`, origin: 'schema', status: 'suggested' };
      byKey.set(name.toLowerCase(), entry);
      domains.push(entry);
    }
    assignments[d.name] = { domain: entry.name, reason: `It is in the ${schema} schema.` };
  }
  return { domains, assignments, technical };
}
