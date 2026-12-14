// Personal access tokens (issue #153): the `/api/pat` contract.

export type PatDurationUnit = 'minutes' | 'days' | 'months';

/** A token in the caller's list. Never carries the raw token or its hash. */
export interface PersonalAccessToken {
  id: string;
  name: string;
  /** `pat_` and the first 4 hex characters. */
  tokenPrefix: string;
  durationValue: number;
  durationUnit: PatDurationUnit;
  expiresAt: string;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface CreatePatBody {
  name: string;
  durationValue: number;
  durationUnit: PatDurationUnit;
}

/** The create response: the only time the raw `token` is ever returned. */
export interface CreatePatResponse {
  token: string;
  id: string;
  name: string;
  tokenPrefix: string;
  expiresAt: string;
  createdAt: string;
}

export type PatStatus = 'active' | 'expired' | 'revoked';

/** A token's status at `now`: revoked wins over expired. */
export function patStatus(token: Pick<PersonalAccessToken, 'revokedAt' | 'expiresAt'>, now: Date = new Date()): PatStatus {
  if (token.revokedAt) return 'revoked';
  if (new Date(token.expiresAt).getTime() <= now.getTime()) return 'expired';
  return 'active';
}
