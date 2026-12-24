/**
 * The proof of a relationship between two sources of the model, as the full
 * examination runs it (#648): that of generation and of the recheck (#645),
 * with the `sampleKeys` of their settings. Nothing is stored here.
 */
import { Injectable } from '@nestjs/common';
import { resolveSemanticModelSettings } from '../../../../common/schemas/settings.schema';
import { DiscoveryService } from '../../../../discovery/discovery.service';
import type { OSIDataset } from '../../../../semantic-models/agent/osi/types';
import { proveAcrossSources, type CrossSourceProof } from '../../../../semantic-models/agent/relationships/cross-source/prove-across-sources';
import type { ProposedRelationship } from '../../../../semantic-models/agent/relationships/relationship-proposals';
import type { RunConnection, RunSource } from '../../../../semantic-models/sources/run-sources';
import { SystemSettingsService } from '../../../../settings/system-settings/system-settings.service';
import type { WatchedWarehouse } from './examination';

export interface CrossSourceProofRequest {
  relationship: ProposedRelationship;
  datasets: OSIDataset[];
  /** The sources of the model: with them a query dataset at either end is read through its query (#673, #676). */
  sources?: readonly RunSource[];
  /** Where the table of each end is. */
  from: WatchedWarehouse;
  to: WatchedWarehouse;
  /** Aborted when the examination has to stop: the proof then rejects with its reason. */
  signal: AbortSignal;
}

const connectionOf = ({ warehouse }: WatchedWarehouse): RunConnection => ({
  sourceKey: warehouse.sourceKey ?? '',
  connectionId: warehouse.connectionId,
  database: warehouse.databaseName,
});

@Injectable()
export class CrossSourceProver {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  async prove({ relationship, datasets, sources, from, to, signal }: CrossSourceProofRequest): Promise<CrossSourceProof> {
    const { crossSource } = resolveSemanticModelSettings((await this.systemSettings.getSettings())?.semanticModel);
    const at = { from: connectionOf(from), to: connectionOf(to) };
    return proveAcrossSources(
      relationship,
      at,
      {
        datasets,
        profiles: [],
        sampleKeys: crossSource.sampleKeys,
        signal,
        // #676: a dataset whose query reads several sources is read in DuckDB, one statement per dataset
        ...(sources ? { sources, queryDatasetsAcrossSources: true } : {}),
        // Each statement counts for the breaker of its own source
        schedule: (where, read) => (where === at.from ? from : to).watch(read),
      },
      this.discovery,
    );
  }
}
