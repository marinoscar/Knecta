/**
 * What is checked of a package without any connection (OSL.11): each document
 * by the checks of its import, and the data links of `mapping.json` against the
 * semantic model of the package. None is taken as it says. Pure.
 */
import { judgeMappings, MAX_NOT_FITTING, type NotFittingLink } from '../business/data-links';
import { takeExportFacts } from '../business/file-facts';
import { validateBusinessModel } from '../business/business-validator';
import type { ConceptDocument, ConceptMapping, OntologyDocument } from '../business/business.types';
import { MAX_SCHEMA_PROBLEMS } from '../../semantic-models/agent/osi/ossie-schema-validator';
import { planSources } from '../../semantic-models/interchange/file-sources';
import { readRequestDocument } from '../../semantic-models/interchange/import-checks';
import { checkDocument } from '../../semantic-models/interchange/import-document';
import type { PackageContent } from './package-read';

export interface PackageProblem {
  document: 'semantic_model' | 'ontology' | 'mapping';
  severity: 'error' | 'warning';
  code: string | null;
  message: string;
  /** JSON Pointer or path into the document; '' when unknown. */
  path: string;
}

export interface PackageLinks {
  total: number;
  /** Of these, those the semantic model of the package has. */
  fit: number;
  notFitting: NotFittingLink[];
}

/** A name a person maps to a connection: a key of `sourceMap`. */
export interface PackageSourceName {
  name: string;
  databases: string[];
  tables: number;
  /** Of the source of the manifest with that key or database; null when none says. */
  connectionName: string | null;
  dbType: string | null;
}

export interface PackageInspection {
  problems: PackageProblem[];
  sourceNames: PackageSourceName[];
  links: PackageLinks;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The ontology document without what it says about its export. */
export const ontologyOf = (content: PackageContent) => takeExportFacts(content.ontology).document as Record<string, unknown>;

export function mappingsOf(content: PackageContent): ConceptMapping[] {
  const list = content.mapping?.concept_mappings;
  return Array.isArray(list) ? (list as ConceptMapping[]) : [];
}

/** The data links of the package against a semantic model. */
export function packageLinks(content: PackageContent, semanticModel: unknown): PackageLinks {
  const concepts = ontologyOf(content).concepts;
  const { links } = judgeMappings({
    mappings: mappingsOf(content).filter(isObject) as unknown as ConceptMapping[],
    semanticModel,
    concepts: Array.isArray(concepts) ? (concepts as ConceptDocument[]) : [],
  });
  const notFitting = links.flatMap(({ concept, column, value, reason }) => (reason === null ? [] : [{ concept, column, value, reason }]));
  return { total: links.length, fit: links.length - notFitting.length, notFitting: notFitting.slice(0, MAX_NOT_FITTING) };
}

export async function inspectPackage(content: PackageContent): Promise<PackageInspection> {
  const problems: PackageProblem[] = [];
  let sourceNames: PackageSourceName[] = [];
  let model: unknown = null;

  if (content.semanticModel) {
    const read = readRequestDocument({ document: content.semanticModel });
    const own = read.document ? checkDocument(read.document) : null;
    for (const p of own ? own.errors : read.problems) {
      problems.push({ document: 'semantic_model', severity: 'error', code: p.code ?? null, message: p.message, path: p.pointer });
    }
    if (own && own.errors.length === 0) {
      model = own.checked.document;
      const known = content.manifest.semanticModel!.sources;
      sourceNames = planSources(model, {}).names.map(({ name, databases, datasets }) => {
        const lower = name.toLowerCase();
        const source = known.find((s) => s.key.toLowerCase() === lower) ?? known.find((s) => s.databaseName?.toLowerCase() === lower);
        return { name, databases, tables: datasets.length, connectionName: source?.connectionName ?? null, dbType: source?.dbType ?? null };
      });
    }
  }

  const ontology = ontologyOf(content);
  const { problems: found } = await validateBusinessModel({ ontology: ontology as unknown as OntologyDocument }, 'yielding');
  for (const p of found.filter((x) => x.severity === 'error')) {
    problems.push({ document: 'ontology', severity: 'error', code: p.code, message: p.message, path: p.path });
  }
  if (content.mapping && !Array.isArray(content.mapping.concept_mappings)) {
    problems.push({ document: 'mapping', severity: 'error', code: 'shape', message: 'The mapping document has no list of concept mappings', path: '/concept_mappings' });
  }
  const links = model && problems.length === 0 ? packageLinks(content, model) : { total: 0, fit: 0, notFitting: [] };
  return { problems: problems.slice(0, MAX_SCHEMA_PROBLEMS), sourceNames, links };
}
