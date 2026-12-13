import { Module } from '@nestjs/common';
import { WarehouseConnectionPool } from './warehouse-connection-pool.service';

/**
 * One warehouse connection pool for the API process. Imported by the
 * connections module (evicts on update and delete) and the discovery module
 * (runs agent queries and dry runs on pooled sessions).
 */
@Module({
  providers: [WarehouseConnectionPool],
  exports: [WarehouseConnectionPool],
})
export class WarehousePoolModule {}
