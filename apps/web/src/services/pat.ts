// API functions of the personal access token endpoints (issue #153).
// Every call goes through the shared `api` client (the web JWT, envelope unwrapped).
import { api } from './api';
import type { CreatePatBody, CreatePatResponse, PersonalAccessToken } from '../types/pat';

const enc = encodeURIComponent;

export function getPersonalAccessTokens(): Promise<PersonalAccessToken[]> {
  return api.get<PersonalAccessToken[]>('/pat');
}

export function createPersonalAccessToken(body: CreatePatBody): Promise<CreatePatResponse> {
  return api.post<CreatePatResponse>('/pat', body);
}

/** Revoke an active token: it stops working at once. */
export function revokePersonalAccessToken(id: string): Promise<void> {
  return api.delete<void>(`/pat/${enc(id)}`);
}

/** Delete a revoked or expired token for good (409 while it is active). */
export function deletePersonalAccessToken(id: string): Promise<void> {
  return api.delete<void>(`/pat/${enc(id)}/permanent`);
}
