import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AllowlistModule } from '../allowlist/allowlist.module';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { SsoEnabledGuard } from './sso-enabled.guard';

@Module({
  // AuthModule: AuthService (user creation, token revocation) and the
  // password services (CredentialService, PasswordPolicy, PasswordGenerator,
  // PasswordEnabledGuard) for the administrator routes of AUTH.5.
  imports: [AuthModule, AllowlistModule],
  controllers: [UsersController],
  providers: [UsersService, SsoEnabledGuard],
  exports: [UsersService],
})
export class UsersModule {}
