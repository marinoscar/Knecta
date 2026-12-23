import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { LlmModule } from '../llm/llm.module';
import { OntologyDoctorModule } from '../ontologies/doctor/ontology-doctor.module';
import { SettingsModule } from '../settings/settings.module';
import { HomeController } from './home.controller';
import { HomeService } from './home.service';

@Module({
  imports: [PrismaModule, LlmModule, SettingsModule, OntologyDoctorModule],
  controllers: [HomeController],
  providers: [HomeService],
})
export class HomeModule {}
