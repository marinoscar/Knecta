import { Global, Module } from '@nestjs/common';
import { PatController } from './pat.controller';
import { PatService } from './pat.service';
import { PatCleanupTask } from './pat-cleanup.task';

/**
 * Global so `JwtAuthGuard`, which every module applies through `@Auth()`,
 * can resolve `PatService` in any module's scope.
 */
@Global()
@Module({
  controllers: [PatController],
  providers: [PatService, PatCleanupTask],
  exports: [PatService],
})
export class PatModule {}
