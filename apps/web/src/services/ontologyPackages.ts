/** A new ontology and semantic model from a package file (#1514): upload, check, import, each a background job. */
import type { JobProgressView } from '../types/jobProgress';
import { api } from './api';
import { errorFromResponse, readJson, uploadWithSession } from './http';
import { announceWork } from './workStarted';

export const PACKAGES_ENDPOINT = '/ontologies/packages';

export type PackagePhase = 'read' | 'check' | 'import';
export type PackageStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'stopped';

export interface PackageManifest {
  exportedAt: string;
  ontology: { name: string; layerVersion: number; concepts: number };
  semanticModel: {
    name: string;
    tables: number;
    sources: { key: string; connectionName: string; dbType: string; databaseName: string | null; tables: number }[];
  } | null;
  notIncluded: string[];
}

export interface PackageSourceName {
  name: string;
  databases: string[];
  tables: number;
  connectionName: string | null;
  dbType: string | null;
}

export interface PackageProblem {
  document: string;
  severity: string;
  code: string | null;
  message: string;
  path: string;
}

export interface PackageLinks {
  total: number;
  fit: number;
  notFitting: { concept: string; column: string; value: string; reason: string }[];
}

export interface PackageSourceResult {
  sourceKey: string;
  connectionId: string;
  connectionName: string;
  status: 'checked' | 'could_not_be_checked';
  code: string | null;
  tables: number;
  found: number;
  missing: { dataset: string; source: string }[];
  unchecked: { dataset: string; reason: string }[];
}

export interface PackageCheck {
  passed: boolean;
  checkedAt: string;
  sources: PackageSourceResult[];
  problems: PackageProblem[];
  warnings: (PackageProblem | string | { message: string })[];
  links: PackageLinks;
}

export type PackageSourceMap = Record<string, { connectionId: string; database: string | null }>;

export interface PackageChoices {
  ontologyName: string;
  modelName: string | null;
  sourceMap: PackageSourceMap;
}

export interface OntologyPackage {
  packageId: string;
  fileName: string;
  hasFile: boolean;
  phase: PackagePhase;
  status: PackageStatus;
  errorCode: string | null;
  progress: JobProgressView;
  manifest: PackageManifest | null;
  sourceNames: PackageSourceName[];
  problems: PackageProblem[];
  links: PackageLinks | null;
  choices: PackageChoices | null;
  check: PackageCheck | null;
  linksLeftOut: PackageLinks['notFitting'];
  semanticModelId: string | null;
  ontologyId: string | null;
  canContinue: boolean;
  createdAt: string;
  updatedAt: string;
}

export const getPackage = (packageId: string) => api.get<OntologyPackage>(`${PACKAGES_ENDPOINT}/${packageId}`);

export async function uploadPackage(file: File): Promise<OntologyPackage> {
  const form = new FormData();
  form.append('file', file);
  const response = await uploadWithSession(api, PACKAGES_ENDPOINT, form, () => undefined);
  if (!response.ok) throw await errorFromResponse(response);
  announceWork(PACKAGES_ENDPOINT, response.status);
  return readJson<OntologyPackage>(response);
}

export const checkPackage = (packageId: string, body: { ontologyName: string; modelName?: string; sourceMap?: PackageSourceMap }) =>
  api.post<OntologyPackage>(`${PACKAGES_ENDPOINT}/${packageId}/check`, body);
export const importPackage = (packageId: string) => api.post<OntologyPackage>(`${PACKAGES_ENDPOINT}/${packageId}/import`);
export const continuePackage = (packageId: string) => api.post<OntologyPackage>(`${PACKAGES_ENDPOINT}/${packageId}/continue`);
export const cancelPackage = (packageId: string) => api.post<OntologyPackage>(`${PACKAGES_ENDPOINT}/${packageId}/cancel`);
export const deletePackage = (packageId: string) => api.delete<void>(`${PACKAGES_ENDPOINT}/${packageId}`);
