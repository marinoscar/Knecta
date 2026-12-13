import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';

/**
 * Set by McpAuthGuard on `request.mcpAuth` (contract §4).
 */
export interface McpAuthContext {
  user: AuthenticatedUser; // AuthenticatedUser (as validateJwtPayload returns)
  userId: string;
  clientId: string; // OAuthClient.clientId
  oauthClientId: string; // OAuthClient.id
  clientName: string;
  grantId: string;
  scopes: string[]; // from the token
  permissions: string[]; // effective
}
