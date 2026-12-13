import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';
import { OntologiesController } from './ontologies.controller';
import { OntologiesService } from './ontologies.service';
import { NeoOntologyService } from './neo-ontology.service';
import { JoinPathResolverService } from './join-paths/join-path-resolver.service';
import { GroundingService } from './grounding/grounding.service';
import { ValueIndexService } from './value-index/value-index.service';
import { DiscoveryModule } from '../discovery/discovery.module';

@Module({
  imports: [PrismaModule, SettingsModule, DiscoveryModule],
  controllers: [OntologiesController],
  providers: [OntologiesService, NeoOntologyService, JoinPathResolverService, GroundingService, ValueIndexService],
  exports: [OntologiesService, NeoOntologyService, JoinPathResolverService, GroundingService, ValueIndexService],
})
export class OntologiesModule {}
