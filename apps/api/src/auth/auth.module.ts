import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { CommonModule } from '../common/common.module';
import { AllowlistModule } from '../allowlist/allowlist.module';
import { SettingsModule } from '../settings/settings.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GoogleStrategy } from './strategies/google.strategy';
import { MicrosoftStrategy } from './strategies/microsoft.strategy';
import { JwtStrategy } from './strategies/jwt.strategy';
import { TokenCleanupTask } from './tasks/token-cleanup.task';
import { isOAuthProviderEnabled } from './sign-in-methods';
import { PasswordSettingsService } from './password/password-settings.service';
import { PasswordSignInService } from './password/password-sign-in.service';
import { PasswordHasher } from './password/password-hasher';
import { PasswordPolicy } from './password/password-policy';
import { PasswordGenerator } from './password/password-generator';
import { CredentialService } from './password/credential.service';
import { UnknownLoginAttempts } from './password/login-attempts';
import { LoginRateLimiter, LoginRateLimitGuard } from './password/login-rate-limit.guard';
import { PasswordEnabledGuard } from './password/password-enabled.guard';
import { PasswordLoginService } from './password/password-login.service';
import { PasswordAuthController } from './password/password-auth.controller';
import { PasswordChangeService } from './password/password-change.service';
import { InitialAdminPasswordBootstrap } from './password/initial-admin-bootstrap.service';

@Module({
  imports: [
    // Passport configuration
    PassportModule.register({ defaultStrategy: 'jwt' }),

    // JWT configuration
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('jwt.secret'),
        signOptions: {
          expiresIn: `${config.get<number>('jwt.accessTtlMinutes', 15)}m`,
        },
      }),
    }),

    // Common module for AdminBootstrapService
    CommonModule,

    // Allowlist module for email allowlist checks
    AllowlistModule,

    // System settings: the auth.password block (AUTH.8)
    SettingsModule,
  ],
  controllers: [AuthController, PasswordAuthController],
  providers: [
    AuthService,
    // Each OAuth strategy is registered only when its client id and secret are
    // set (epic #381: every sign-in method is optional). Its routes answer 404
    // when it is off (see the OAuth guards).
    {
      provide: 'GOOGLE_STRATEGY',
      useFactory: (config: ConfigService) =>
        isOAuthProviderEnabled(config, 'google') ? new GoogleStrategy(config) : null,
      inject: [ConfigService],
    },
    {
      provide: 'MICROSOFT_STRATEGY',
      useFactory: (config: ConfigService) =>
        isOAuthProviderEnabled(config, 'microsoft') ? new MicrosoftStrategy(config) : null,
      inject: [ConfigService],
    },
    JwtStrategy,
    TokenCleanupTask,
    PasswordSettingsService,
    // Email and password sign-in switch (#477)
    PasswordSignInService,
    // Email and password sign-in (AUTH.4)
    PasswordHasher,
    PasswordPolicy,
    PasswordGenerator,
    CredentialService,
    UnknownLoginAttempts,
    LoginRateLimiter,
    LoginRateLimitGuard,
    PasswordEnabledGuard,
    PasswordLoginService,
    PasswordChangeService,
    InitialAdminPasswordBootstrap,
  ],
  exports: [
    AuthService,
    JwtModule,
    PasswordSettingsService,
    PasswordSignInService,
    PasswordPolicy,
    PasswordGenerator,
    CredentialService,
    PasswordEnabledGuard,
  ],
})
export class AuthModule {}
