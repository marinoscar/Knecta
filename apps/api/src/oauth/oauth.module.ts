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

/**
 * OAuth 2.1 authorization server for MCP hosted clients (epic #92).
 *
 * Grant revocation is announced in-process with EventEmitter2 as
 * OAUTH_GRANT_REVOKED_EVENT (see ./oauth-events.ts).
 */
@Module({
  imports: [AuthModule, PrismaModule, SettingsModule],
  controllers: [OAuthController, WellKnownController],
  providers: [
    OAuthService,
    OAuthClientsService,
    OAuthGrantsService,
    OAuthTokensService,
    OAuthAuditService,
  ],
  exports: [OAuthService, OAuthClientsService, OAuthGrantsService, OAuthTokensService],
})
export class OAuthModule {}
