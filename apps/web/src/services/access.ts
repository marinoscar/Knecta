/** Who can reach a connection, a semantic model, an ontology or an LLM model (docs/specs/ACCESS-CONTROL.md). */
import type { AccessLevel, GrantLevel, ItemOwner, SharedItemType, UserListItem, UsersResponse } from '../types';
import { api } from './api';
import { getGroup } from './groups';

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

/** Gives the item to another person; administrators only. What was shared stays shared. */
export const changeOwner = (type: SharedItemType, id: string, userId: string): Promise<SharingState> => api.put<SharingState>(`${pathOf(type, id)}/owner`, { userId });

const nameOf = (user: UserListItem) => user.displayName || user.providerDisplayName || user.email;
export const personOf = (user: UserListItem): AccessSubject => ({ kind: 'user', id: user.id, name: nameOf(user), detail: user.email });

/** People by name or email, for administrators: unlike `searchSubjects` it can also find disabled ones. */
async function searchUsers(q: string, signal: AbortSignal | undefined, only: Record<string, string>): Promise<AccessSubject[]> {
  const page = await api.get<UsersResponse>(`/users?${new URLSearchParams({ search: q, page: '1', pageSize: '20', ...only })}`, { signal });
  // An invited person has no account yet
  return page.items.filter((user) => user.status !== 'invited').map(personOf);
}
export const searchPeople = (q: string, signal?: AbortSignal): Promise<AccessSubject[]> => searchUsers(q, signal, {});
export const searchActivePeople = (q: string, signal?: AbortSignal): Promise<AccessSubject[]> => searchUsers(q, signal, { isActive: 'true' });

/** One person or group by id, for administrators. `active` is false for a disabled person. */
export async function getSubject({ kind, id }: Pick<AccessSubject, 'kind' | 'id'>): Promise<{ subject: AccessSubject; active: boolean }> {
  if (kind === 'group') {
    const group = await getGroup(id);
    return { subject: { kind, id, name: group.name, detail: group.members.length }, active: true };
  }
  const user = await api.get<UserListItem>(`/users/${id}`);
  return { subject: personOf(user), active: user.isActive };
}
