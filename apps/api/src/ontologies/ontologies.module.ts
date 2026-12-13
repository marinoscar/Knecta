import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';
import { OntologiesController } from './ontologies.controller';
import { OntologiesService } from './ontologies.service';
import { NeoOntologyService } from './neo-ontology.service';
import { JoinPathResolverService } from './join-paths/join-path-resolver.service';
import { GroundingService } from './grounding/grounding.service';
import { DiscoveryModule } from '../discovery/discovery.module';
import { VerifiedQueriesController } from './verified-queries/verified-queries.controller';
import { VerifiedQueriesService } from './verified-queries/verified-queries.service';

@Module({
  imports: [PrismaModule, SettingsModule, DiscoveryModule],
  controllers: [OntologiesController, VerifiedQueriesController],
  providers: [
    OntologiesService,
    NeoOntologyService,
    JoinPathResolverService,
    GroundingService,
    VerifiedQueriesService,
  ],
  exports: [
    OntologiesService,
    NeoOntologyService,
    JoinPathResolverService,
    GroundingService,
  ],
})
export class OntologiesModule {}
