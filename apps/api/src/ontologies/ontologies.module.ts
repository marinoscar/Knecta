import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { OntologiesController } from './ontologies.controller';
import { OntologiesService } from './ontologies.service';
import { NeoOntologyService } from './neo-ontology.service';
import { JoinPathResolverService } from './join-paths/join-path-resolver.service';

@Module({
  imports: [PrismaModule],
  controllers: [OntologiesController],
  providers: [OntologiesService, NeoOntologyService, JoinPathResolverService],
  exports: [OntologiesService, NeoOntologyService, JoinPathResolverService],
})
export class OntologiesModule {}
