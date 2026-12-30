/** Who can reach a connection, a semantic model, an ontology or an LLM model (docs/specs/ACCESS-CONTROL.md). */
import type { AccessLevel, GrantLevel, ItemOwner, SharedItemType } from '../types';
import { api } from './api';

export interface AccessSubject {
  kind: 'user' | 'group';
  id: string;
  name: string;
  /** The email of a person, the number of members of a group. */
  detail: string | number;
}

export interface AccessGrant {
  id: string;
  subject: AccessSubject;
  level: GrantLevel;
}

export interface SharingState {
  owner: ItemOwner | null;
  myLevel: AccessLevel;
  canShare: boolean;
  /** Only for an LLM model. True: everyone may use it, whatever its grants say. */
  isDefault?: boolean;
  /** Only with level `owner`, as the two below. */
  everyone?: GrantLevel | null;
  everyoneGrantId?: string | null;
  grants?: AccessGrant[];
}

export type SubjectRef = { kind: 'everyone' } | { kind: 'user' | 'group'; id: string };

const PATH: Record<SharedItemType, string> = { connection: 'connections', semantic_model: 'semantic-models', ontology: 'ontologies', ai_model: 'llm/models' };
const pathOf = (type: SharedItemType, id: string) => `/${PATH[type]}/${id}/access`;

export const getSharing = (type: SharedItemType, id: string): Promise<SharingState> => api.get<SharingState>(pathOf(type, id));

/** Shares, or changes the level of who already has access. Answers the new state. */
export const putGrant = (type: SharedItemType, id: string, subject: SubjectRef, level: GrantLevel): Promise<SharingState> =>
  api.put<SharingState>(pathOf(type, id), { subject, level });

export async function deleteGrant(type: SharedItemType, id: string, grantId: string): Promise<void> {
  await api.delete<void>(`${pathOf(type, id)}/${grantId}`);
}

/** The search needs this many characters. */
export const SUBJECT_MIN_CHARS = 2;

/** Active people and groups whose name or email contains the text; at most 20. */
export const searchSubjects = (q: string, signal?: AbortSignal): Promise<AccessSubject[]> =>
  api.get<AccessSubject[]>(`/access/subjects?${new URLSearchParams({ q, limit: '20' })}`, { signal });
