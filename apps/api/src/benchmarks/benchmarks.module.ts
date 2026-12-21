import { Module } from '@nestjs/common';
import { DataAgentModule } from '../data-agent/data-agent.module';
import { DiscoveryModule } from '../discovery/discovery.module';
import { SettingsModule } from '../settings/settings.module';
import { TrialExecutor } from './trials/trial-executor.service';

/**
 * Benchmarks (epic #237, docs/specs/BENCHMARKS.md). The tables, permissions
 * and settings landed first (BM.4); the trial executor (BM.8) runs one trial
 * through the product Data Agent. Jobs and endpoints are added by later
 * issues of the epic.
 */
@Module({
  imports: [DataAgentModule, DiscoveryModule, SettingsModule],
  providers: [TrialExecutor],
  exports: [TrialExecutor],
})
export class BenchmarksModule {}
