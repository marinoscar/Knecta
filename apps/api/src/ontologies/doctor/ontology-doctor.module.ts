import { Module } from '@nestjs/common';
import { DiscoveryModule } from '../../discovery/discovery.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { SettingsModule } from '../../settings/settings.module';
import { OntologiesModule } from '../ontologies.module';
import { CatalogReader } from './catalog-reader.service';
import { DoctorAcknowledgementService } from './doctor-acknowledgement.service';
import { DoctorAlertService } from './doctor-alert.service';
import { doctorClockProvider } from './doctor-clock';
import { DoctorExportService } from './doctor-export.service';
import { DoctorController } from './doctor.controller';
import { DoctorInputsService } from './doctor-inputs.service';
import { DoctorPipeline } from './doctor-pipeline.service';
import { DoctorReadService } from './doctor-read.service';
import { DoctorRunService } from './doctor-run.service';
import { DoctorScheduleService } from './doctor-schedule.service';
import { DoctorScheduleTask } from './doctor-schedule.task';
import { DoctorTriggerService } from './doctor-trigger.service';
import { GraphCountReader } from './graph-count-reader.service';
import { CrossSourceProverUnavailable, CrossSourceRelationshipProver } from './checks/full/cross-source-prover';

/**
 * The Ontology Doctor (epic #565). It reads an ontology, its semantic model,
 * its graph and the catalog of the warehouse, and writes only its own reports.
 * OntologiesModule gives it the read service of the business layer. What it
 * checks after a change reaches it as events. DoctorReadService is exported for
 * two readers: the Data Agent reads the open breaking findings (OD.17), and home
 * shows the ontologies that need treatment (OD.14).
 */
@Module({
  imports: [PrismaModule, SettingsModule, DiscoveryModule, NotificationsModule, OntologiesModule],
  controllers: [DoctorController],
  providers: [
    CatalogReader,
    GraphCountReader,
    DoctorInputsService,
    DoctorPipeline,
    DoctorRunService,
    DoctorReadService,
    DoctorScheduleService,
    DoctorScheduleTask,
    DoctorTriggerService,
    DoctorExportService,
    DoctorAcknowledgementService,
    DoctorAlertService,
    // #645: provide the proof across connections here
    { provide: CrossSourceRelationshipProver, useClass: CrossSourceProverUnavailable },
    doctorClockProvider,
  ],
  exports: [DoctorReadService],
})
export class OntologyDoctorModule {}
