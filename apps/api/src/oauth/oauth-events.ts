/**
 * In-process OAuth events (emitted with @nestjs/event-emitter's EventEmitter2).
 *
 * Subscribe with:
 *   @OnEvent(OAUTH_GRANT_REVOKED_EVENT)
 *   async handle(event: OAuthGrantRevokedEvent) { ... }
 *
 * The MCP sessions service listens to it to close the grant's sessions.
 */
export const OAUTH_GRANT_REVOKED_EVENT = 'oauth.grant.revoked';

export type OAuthGrantRevokedReason =
  | 'user_revoked'
  | 'refresh_reuse_detected'
  | 'token_revocation'
  | 'client_disabled';

export interface OAuthGrantRevokedEvent {
  grantId: string;
  userId: string;
  oauthClientId: string;
  reason: OAuthGrantRevokedReason;
}
