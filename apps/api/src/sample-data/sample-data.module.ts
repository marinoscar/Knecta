import { Module } from '@nestjs/common';
import { ConnectionsModule } from '../connections/connections.module';
import { OntologiesModule } from '../ontologies/ontologies.module';
import { SemanticModelsModule } from '../semantic-models/semantic-models.module';
import { SampleDataController } from './sample-data.controller';
import { SampleDataService } from './sample-data.service';

/** The sample data an administrator installs to try Knecta (#1007). */
@Module({
  imports: [ConnectionsModule, SemanticModelsModule, OntologiesModule],
  controllers: [SampleDataController],
  providers: [SampleDataService],
})
export class SampleDataModule {}
