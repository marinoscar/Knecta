import { Module } from '@nestjs/common';
import { CatalogListingCache } from './catalog-listing-cache.service';

/**
 * One catalog cache for the API process. Imported by the connections module
 * (evicts on update and delete) and the catalog module (reads through it).
 */
@Module({
  providers: [CatalogListingCache],
  exports: [CatalogListingCache],
})
export class CatalogCacheModule {}
