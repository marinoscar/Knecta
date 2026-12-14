/** Marks how the request was authenticated; set by `JwtAuthGuard` for a PAT. */
export interface PatAuthCredential {
  kind: 'pat';
  tokenId: string;
}

export type AuthCredential = PatAuthCredential;

/** Every raw PAT starts with this. */
export const PAT_TOKEN_PREFIX = 'pat_';

export const PAT_CREATED_AUDIT_ACTION = 'pat:created';
export const PAT_REVOKED_AUDIT_ACTION = 'pat:revoked';
export const PAT_DELETED_AUDIT_ACTION = 'pat:deleted';
export const PAT_AUDIT_TARGET_TYPE = 'personal_access_token';
