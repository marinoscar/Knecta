/** Groups of people that items are shared with (docs/specs/ACCESS-CONTROL.md, "Groups"). */
import { api } from './api';

export interface GroupRow {
  id: string;
  name: string;
  description: string | null;
  memberCount: number;
  /** The first few. */
  members: { id: string; displayName: string | null }[];
  /** How many items are shared with the group. */
  grantCount: number;
}

export interface GroupMember {
  id: string;
  displayName: string | null;
  email: string;
  role: string | null;
  isActive: boolean;
}

export interface GroupDetail {
  id: string;
  name: string;
  description: string | null;
  members: GroupMember[];
}

export interface GroupsPage {
  items: GroupRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** The limits of the API. */
export const GROUP_NAME_MAX = 80;
export const GROUP_DESCRIPTION_MAX = 300;
export const GROUP_MEMBERS_MAX = 500;

export function getGroups({ q, page, pageSize }: { q?: string; page: number; pageSize: number }, signal?: AbortSignal): Promise<GroupsPage> {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (q) params.set('q', q);
  return api.get<GroupsPage>(`/groups?${params}`, { signal });
}

export const getGroup = (id: string): Promise<GroupDetail> => api.get<GroupDetail>(`/groups/${id}`);

export const createGroup = (group: { name: string; description: string | null; memberIds: string[] }): Promise<GroupRow> => api.post<GroupRow>('/groups', group);

export const updateGroup = (id: string, change: { name?: string; description?: string | null }): Promise<GroupRow> => api.patch<GroupRow>(`/groups/${id}`, change);

/** Replaces the whole list of members. */
export const setGroupMembers = (id: string, memberIds: string[]): Promise<GroupRow> => api.put<GroupRow>(`/groups/${id}/members`, { memberIds });

export async function deleteGroup(id: string): Promise<void> {
  await api.delete<void>(`/groups/${id}`);
}
