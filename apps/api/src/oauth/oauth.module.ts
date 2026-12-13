import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';
import { OAuthController } from './oauth.controller';
import { WellKnownController } from './well-known.controller';
import { OAuthService } from './oauth.service';
import { OAuthClientsService } from './oauth-clients.service';
import { OAuthGrantsService } from './oauth-grants.service';
import { OAuthTokensService } from './oauth-tokens.service';
import { OAuthAuditService } from './oauth-audit.service';
import { OAuthClientsController } from './oauth-clients.controller';
import { OAuthRegistrationController } from './oauth-registration.controller';
import { OAuthRegistrationService } from './oauth-registration.service';
import { OAuthAdminClientsService } from './oauth-admin-clients.service';
import { ClientMetadataDocumentsService, SAFE_FETCH_TRANSPORT } from './client-metadata.service';
import { ClientAssertionService } from './client-assertion.service';
import { OAuthCleanupTask } from './oauth-cleanup.task';
import { OAuthPreconfiguredClientsService } from './oauth-preconfigured-clients.service';
import { nodeSafeFetchTransport } from './ssrf/safe-fetch';

/**
 * OAuth 2.1 authorization server for MCP hosted clients (epic #92).
 *
 * Grant revocation is announced in-process with EventEmitter2 as
 * OAUTH_GRANT_REVOKED_EVENT (see ./oauth-events.ts).
 */
@Module({
  imports: [AuthModule, PrismaModule, SettingsModule],
  controllers: [
    OAuthController,
    WellKnownController,
    OAuthRegistrationController,
    OAuthClientsController,
  ],
  providers: [
    OAuthService,
    OAuthClientsService,
    OAuthGrantsService,
    OAuthTokensService,
    OAuthAuditService,
    OAuthRegistrationService,
    OAuthAdminClientsService,
    ClientMetadataDocumentsService,
    ClientAssertionService,
    OAuthCleanupTask,
    OAuthPreconfiguredClientsService,
    // Document and JWKS fetches (SSRF-checked); tests replace the transport.
    { provide: SAFE_FETCH_TRANSPORT, useValue: nodeSafeFetchTransport },
  ],
  exports: [OAuthService, OAuthClientsService, OAuthGrantsService, OAuthTokensService],
})
export class OAuthModule {}
