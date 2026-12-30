/**
 * Drafts of "New semantic model" (SCE.6, #1340): an unfinished wizard of one
 * person, stored by the API so that it survives a reload and files can be
 * added before a model exists. A person sees only their own; one is deleted
 * 7 days after its last change, or when its run starts.
 */
import type { TableReference } from '../types';
import { api, ApiError } from './api';
import type { CatalogPartial, CatalogTableType } from './catalog';
import { DRAFT_LIMIT } from './errorCodes';
import type { ContextPartWrite, GenerationContext } from './semanticModelSuggestions';

/** The steps of the wizard, in order. */
export const WIZARD_STEP_KEYS = ['name', 'context', 'connections', 'tables', 'generate'] as const;
export type WizardStepKey = (typeof WIZARD_STEP_KEYS)[number];

/** How a table came into the selection, with the words of a search. Without `via` it was picked by itself. */
export interface AddedWay {
  via?: 'schema' | 'search' | 'documents';
  q?: string;
}

/** What a draft holds besides its context. */
export interface ModelDraftFields {
  name: string;
  description: string;
  step: WizardStepKey;
  connectionIds: string[];
  /** Only tables of `connectionIds`: the API refuses any other. */
  selection: (TableReference & AddedWay)[];
  /** Per chosen connection, whether the run reads its query history (#1349). One left out follows its own setting. */
  queryHistory: Record<string, boolean>;
}

export interface ModelDraft extends Omit<ModelDraftFields, 'queryHistory'> {
  /** An API before #1349 does not know it. */
  queryHistory?: Record<string, boolean>;
  id: string;
  /** Chosen connections that are left out with their tables: deleted, or the person has no access to them any more. */
  unavailableConnections?: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

/** A draft in the list: counts in place of its tables and its context. */
export interface ModelDraftSummary extends Omit<ModelDraft, 'selection' | 'queryHistory'> {
  tables: number;
  contextParts: number;
  files: number;
}

/** The context of a draft: that of a model without a version. Files that are still read are listed too. */
export type DraftContext = Omit<GenerationContext, 'semanticModelId' | 'modelVersion'>;

const BASE = '/semantic-models/drafts';
const pathOf = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

/** The person's own drafts, the last changed first. */
export async function listModelDrafts(): Promise<ModelDraftSummary[]> {
  return (await api.get<{ items: ModelDraftSummary[] }>(BASE)).items;
}

/** A new draft; with `fromRunId` it starts with the name, tables and context of that run. */
export function createModelDraft(body: Partial<ModelDraftFields> & { fromRunId?: string }): Promise<ModelDraft> {
  return api.post<ModelDraft>(BASE, body);
}

export function getModelDraft(id: string): Promise<ModelDraft> {
  return api.get<ModelDraft>(pathOf(id));
}

/** Changes what `body` names; the last write wins. */
export function updateModelDraft(id: string, body: Partial<ModelDraftFields>): Promise<ModelDraft> {
  return api.patch<ModelDraft>(pathOf(id), body);
}

export async function deleteModelDraft(id: string): Promise<void> {
  await api.delete(pathOf(id));
}

export function getDraftContext(id: string): Promise<DraftContext> {
  return api.get<DraftContext>(`${pathOf(id)}/context`);
}

/** Replaces the whole context of a draft. */
export function saveDraftContext(id: string, parts: ContextPartWrite[]): Promise<DraftContext> {
  return api.put<DraftContext>(`${pathOf(id)}/context`, { parts });
}

/** A table of the draft's connections that its documents name. */
export interface DocumentTable extends TableReference {
  connectionName: string;
  dbType: string;
  type: CatalogTableType;
  /** Sections of the documents that name it. */
  sections: number;
}

export interface DocumentTablesPage {
  items: DocumentTable[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  partial: CatalogPartial[];
  /** Words that were looked up: not how many names the documents hold. */
  namesRead: number;
  /** The documents name more tables than were looked up. */
  namesCut: boolean;
}

export function listTablesInDocuments(id: string, { page, pageSize }: { page: number; pageSize: number }, signal?: AbortSignal): Promise<DocumentTablesPage> {
  return api.get<DocumentTablesPage>(`${pathOf(id)}/tables-in-documents?page=${page}&pageSize=${pageSize}`, { signal });
}

/** Why no further draft can be made, or null for any other error. */
export function draftLimitOf(err: unknown): { maxDrafts: number; oldest: { id: string; name: string; updatedAt: string } } | null {
  if (!(err instanceof ApiError) || err.code !== DRAFT_LIMIT) return null;
  const details = err.details as Partial<{ maxDrafts: number; oldest: { id: string; name: string; updatedAt: string } }> | undefined;
  return details?.oldest ? { maxDrafts: details.maxDrafts ?? 10, oldest: details.oldest } : null;
}
