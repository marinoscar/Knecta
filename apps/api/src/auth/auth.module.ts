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
import { PasswordSettingsService } from './password/password-settings.service';
import { PasswordHasher } from './password/password-hasher';
import { PasswordPolicy } from './password/password-policy';
import { PasswordGenerator } from './password/password-generator';
import { CredentialService } from './password/credential.service';
import { UnknownLoginAttempts } from './password/login-attempts';
import { LoginRateLimiter, LoginRateLimitGuard } from './password/login-rate-limit.guard';
import { PasswordEnabledGuard } from './password/password-enabled.guard';
import { PasswordLoginService } from './password/password-login.service';
import { PasswordAuthController } from './password/password-auth.controller';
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
    GoogleStrategy,
    {
      provide: 'MICROSOFT_STRATEGY',
      useFactory: (config: ConfigService) => {
        const clientId = config.get<string>('microsoft.clientId');
        const clientSecret = config.get<string>('microsoft.clientSecret');
        if (clientId && clientSecret) {
          return new MicrosoftStrategy(config);
        }
        return null;
      },
      inject: [ConfigService],
    },
    JwtStrategy,
    TokenCleanupTask,
    PasswordSettingsService,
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
    InitialAdminPasswordBootstrap,
  ],
  exports: [
    AuthService,
    JwtModule,
    PasswordSettingsService,
    PasswordPolicy,
    PasswordGenerator,
    CredentialService,
    PasswordEnabledGuard,
  ],
})
export class AuthModule {}
