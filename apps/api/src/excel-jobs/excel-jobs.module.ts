import { Module } from '@nestjs/common';
import { WorkbookProcess } from '../common/excel/workbook-process';
import { PrismaModule } from '../prisma/prisma.module';
import { ExcelJobRetentionTask } from './excel-job-retention.task';
import { ExcelJobsService } from './excel-jobs.service';

/** The jobs of the Excel workbooks (#1260). It imports no semantic model and no ontology module. */
@Module({
  imports: [PrismaModule],
  providers: [ExcelJobsService, ExcelJobRetentionTask, WorkbookProcess],
  exports: [ExcelJobsService, WorkbookProcess],
})
export class ExcelJobsModule {}
