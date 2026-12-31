import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { errorKind } from '../../common/utils/error-kind';
import { OntologyPackageImportService } from './ontology-package-import.service';

/** Hourly (#1514), so that an uploaded package is gone soon after a day without use. */
@Injectable()
export class OntologyPackageImportTask {
  private readonly logger = new Logger(OntologyPackageImportTask.name);

  constructor(private readonly imports: OntologyPackageImportService) {}

  @Cron('20 * * * *', { timeZone: 'UTC', name: 'ontology-package-files' })
  async handleCron(): Promise<void> {
    try {
      await this.imports.purgeFiles();
    } catch (error) {
      this.logger.error(`Could not delete the files of old packages (${errorKind(error)})`);
    }
  }
}
