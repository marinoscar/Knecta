import { Module } from '@nestjs/common';
import { DiscoveryModule } from '../../discovery/discovery.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { SettingsModule } from '../../settings/settings.module';
import { OntologiesModule } from '../ontologies.module';
import { CatalogReader } from './catalog-reader.service';
import { DoctorExportService } from './doctor-export.service';
import { DoctorController } from './doctor.controller';
import { DoctorInputsService } from './doctor-inputs.service';
import { DoctorPipeline } from './doctor-pipeline.service';
import { DoctorReadService } from './doctor-read.service';
import { DoctorRunService } from './doctor-run.service';
import { GraphCountReader } from './graph-count-reader.service';

/**
 * The Ontology Doctor (epic #565). It reads an ontology, its semantic model
 * its graph and the catalog of the warehouse, and writes only its own reports.
 * OntologiesModule gives it the read service of the business layer.
 */
@Module({
  imports: [PrismaModule, SettingsModule, DiscoveryModule, OntologiesModule],
  controllers: [DoctorController],
  providers: [CatalogReader, GraphCountReader, DoctorInputsService, DoctorPipeline, DoctorRunService, DoctorReadService, DoctorExportService],
})
export class OntologyDoctorModule {}
