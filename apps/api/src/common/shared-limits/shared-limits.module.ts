import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PostgresSharedLimitStore } from './postgres-shared-limit-store';
import { bindSharedLimitStore, SharedLimitStore } from './shared-limit-store';
import { SharedLimitsCleanupTask } from './shared-limits-cleanup.task';

/** The store of request limits, unknown-email lockouts and one-time proofs (#1406). */
@Global()
@Module({
  imports: [PrismaModule],
  providers: [
    { provide: SharedLimitStore, useClass: PostgresSharedLimitStore },
    // The limiters are fields of services, so they find the store through this binding.
    {
      provide: 'SHARED_LIMITS_BINDING',
      inject: [SharedLimitStore],
      useFactory: (store: SharedLimitStore) => {
        bindSharedLimitStore(store);
        return true;
      },
    },
    SharedLimitsCleanupTask,
  ],
  exports: [SharedLimitStore],
})
export class SharedLimitsModule {}
