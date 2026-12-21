import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuthStatusController } from './auth-status.controller';
import { AuthStatusService } from './auth-status.service';

@Module({
  imports: [AuthModule],
  controllers: [AuthStatusController],
  providers: [AuthStatusService],
})
export class AuthStatusModule {}
