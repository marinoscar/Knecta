import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';

/**
 * Auth context the MCP guard attaches to `request.mcpAuth` (contract §4).
 *
 * `permissions` is the effective set: the token's scopes intersected with the
 * user's current RBAC permissions.
 */
export interface McpAuthContext {
  /** AuthenticatedUser, as validateJwtPayload returns it */
  user: AuthenticatedUser;
  userId: string;
  /** OAuthClient.clientId */
  clientId: string;
  /** OAuthClient.id */
  oauthClientId: string;
  clientName: string;
  grantId: string;
  /** Scopes from the token */
  scopes: string[];
  /** Effective permissions (token scopes ∩ RBAC permissions) */
  permissions: string[];
}
