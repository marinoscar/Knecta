import { Module } from '@nestjs/common';
import { WorkbookProcess } from '../common/excel/workbook-process';
import { StructuredFileProcess } from '../common/structured-files/structured-file-process';
import { PrismaModule } from '../prisma/prisma.module';
import { ExcelJobRetentionTask } from './excel-job-retention.task';
import { ExcelJobsService } from './excel-jobs.service';

/** The jobs of the Excel workbooks (#1260) and of the files checked the same way (OSL.8). It imports no semantic model and no ontology module. */
@Module({
  imports: [PrismaModule],
  providers: [ExcelJobsService, ExcelJobRetentionTask, WorkbookProcess, StructuredFileProcess],
  exports: [ExcelJobsService, WorkbookProcess, StructuredFileProcess],
})
export class ExcelJobsModule {}
