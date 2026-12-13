import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { OntologiesController } from './ontologies.controller';
import { OntologiesService } from './ontologies.service';
import { NeoOntologyService } from './neo-ontology.service';
import { OntologyGraphEventsService } from './ontology-graph-events.service';

@Module({
  imports: [PrismaModule],
  controllers: [OntologiesController],
  providers: [OntologiesService, NeoOntologyService, OntologyGraphEventsService],
  exports: [OntologiesService, NeoOntologyService, OntologyGraphEventsService],
})
export class OntologiesModule {}
