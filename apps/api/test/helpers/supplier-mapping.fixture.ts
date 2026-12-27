/**
 * Fixtures of the matcher, the builder and the integration specs (BF.9): the
 * supplier ontology and the semantic model of
 * docs/ux/mocks/business-first-ontology/07-connect-to-data.
 */
import type { ConceptDocument, RelationshipDocument } from '../../src/ontologies/business/business.types';

type Kind = 'String' | 'Integer' | 'Decimal' | 'Date' | 'Boolean';

/** An entity concept with one value type per attribute: `{ 'Supplier number': 'String' }` → relationship `supplier_number` to `SupplierSupplierNumber`. */
export function entity(
  name: string,
  options: { synonyms?: string[]; display?: string; attributes?: Record<string, Kind>; key?: string; links?: Array<[verb: string, to: string]>; derived?: boolean } = {},
): ConceptDocument[] {
  const snake = (s: string) => s.toLowerCase().replace(/\W+/g, '_');
  const pascal = (s: string) => s.replace(/\w+/g, (w) => w[0].toUpperCase() + w.slice(1)).replace(/\W+/g, '');
  const attributes = Object.entries(options.attributes ?? {});
  const valueType = (label: string) => `${name}${pascal(label)}`;
  const relationships: RelationshipDocument[] = [
    ...attributes.map(([label]): RelationshipDocument => ({
      name: snake(label),
      roles: [{ concept: valueType(label) }],
      multiplicity: label === options.key ? 'OneToOne' : 'ManyToOne',
      verbalizes: [`{${name}} has {${valueType(label)}}`],
    })),
    ...(options.links ?? []).map(([verb, to]): RelationshipDocument => ({ name: snake(verb), roles: [{ concept: to }], verbalizes: [`{${name}} ${verb} {${to}}`] })),
  ];
  return [
    {
      name,
      type: 'EntityType',
      ...(options.key ? { identify_by: [snake(options.key)] } : {}),
      ...(options.derived ? { derived_by: ['Rule'] } : {}),
      ...(relationships.length > 0 ? { relationships } : {}),
      annotations: { 'knecta:display_name': options.display ?? name, ...(options.synonyms ? { 'knecta:synonyms': options.synonyms } : {}) },
    },
    ...attributes.map(([label, kind]): ConceptDocument => ({
      name: valueType(label),
      type: 'ValueType',
      extends: [kind],
      annotations: { 'knecta:display_name': label },
    })),
  ];
}

export interface TableOptions {
  key?: string[];
  synonyms?: string[];
  description?: string;
}
/** `fields`: name → data type, or [data type, description]. */
export const table = (name: string, fields: Record<string, string | [string, string]>, options: TableOptions = {}) => ({
  name,
  source: `erp.public.${name}`,
  ...(options.description ? { description: options.description } : {}),
  ...(options.key ? { primary_key: options.key } : {}),
  ...(options.synonyms ? { ai_context: { synonyms: options.synonyms } } : {}),
  fields: Object.entries(fields).map(([field, type]) => ({
    name: field,
    expression: { dialects: [{ dialect: 'ANSI_SQL', expression: field }] },
    ...(Array.isArray(type) ? { description: type[1] } : {}),
    ai_context: { data_type: Array.isArray(type) ? type[0] : type },
  })),
});

export const declared = (name: string, from: string, to: string, columns: string, toColumns = columns) => ({
  name,
  from,
  to,
  from_columns: columns.split(','),
  to_columns: toColumns.split(','),
});

export const model = (datasets: object[], relationships: object[] = []) => ({ semantic_model: [{ name: 'procurement', datasets, relationships }] });

export const SUPPLIER_CONCEPTS: ConceptDocument[] = [
  ...entity('Supplier', {
    synonyms: ['Vendor'],
    key: 'Supplier number',
    attributes: { 'Supplier number': 'String', Name: 'String', Country: 'String', 'Risk level': 'String' },
    links: [['holds', 'Contract'], ['is rated by', 'RiskAssessment']],
  }),
  ...entity('Contract', {
    key: 'Contract number',
    attributes: { 'Contract number': 'String', 'Start date': 'Date', 'End date': 'Date', Amount: 'Decimal' },
    links: [['covers', 'Site']],
  }),
  ...entity('PurchaseRequest', {
    display: 'Purchase request',
    key: 'Request number',
    attributes: { 'Request number': 'String', 'Requested on': 'Date', Amount: 'Decimal', Status: 'String' },
    links: [['is placed with', 'Supplier'], ['is for', 'Site']],
  }),
  ...entity('Site', { key: 'Site code', attributes: { 'Site code': 'String', City: 'String' } }),
  ...entity('RiskAssessment', { display: 'Risk assessment', key: 'Assessment number', attributes: { 'Assessment number': 'String', Score: 'Integer' } }),
  ...entity('Invoice', { key: 'Invoice number', attributes: { 'Invoice number': 'String', 'Billed amount': 'Decimal' } }),
];

export const PROCUREMENT_MODEL = model(
  [
    table(
      'vendor_master',
      { vendor_no: 'varchar', vendor_name: 'varchar', ctry_cd: ['varchar', 'ISO country code of the vendor'], created_at: 'timestamp' },
      { key: ['vendor_no'], description: 'One row per vendor' },
    ),
    table(
      'contracts',
      { contract_no: 'varchar', vendor_no: 'varchar', site_cd: 'varchar', start_dt: 'date', end_dt: 'date', contract_amt: 'numeric' },
      { key: ['contract_no'] },
    ),
    table(
      'purchase_requests',
      { request_no: 'varchar', vendor_no: 'varchar', site_cd: 'varchar', requested_on: 'date', amount: 'numeric', status: 'varchar' },
      { key: ['request_no'] },
    ),
    table('sites', { site_cd: 'varchar', city: 'varchar' }, { key: ['site_cd'] }),
    table('gl_postings', { posting_id: 'bigint', ledger: 'varchar', debit: 'numeric', credit: 'numeric' }, { key: ['posting_id'] }),
  ],
  [
    declared('contracts_to_vendor_master', 'contracts', 'vendor_master', 'vendor_no'),
    declared('contracts_to_sites', 'contracts', 'sites', 'site_cd'),
    declared('purchase_requests_to_vendor_master', 'purchase_requests', 'vendor_master', 'vendor_no'),
    declared('purchase_requests_to_sites', 'purchase_requests', 'sites', 'site_cd'),
  ],
);
