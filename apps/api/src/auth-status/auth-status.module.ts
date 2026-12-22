import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuthStatusController } from './auth-status.controller';
import { AuthStatusService } from './auth-status.service';
import { PasswordSignInController } from './password-sign-in.controller';
import { PasswordSignInSwitchService } from './password-sign-in-switch.service';

@Module({
  imports: [AuthModule],
  controllers: [AuthStatusController, PasswordSignInController],
  providers: [AuthStatusService, PasswordSignInSwitchService],
})
export class AuthStatusModule {}
