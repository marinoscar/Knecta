// "Benchmark suite" chip on the Ontologies list (BM.29, #300;
// docs/specs/BENCHMARKS.md §6, docs/UX-DESIGN-SYSTEM.md §9.7e).
import SpeedIcon from '@mui/icons-material/Speed';
import { Chip, Tooltip } from '@mui/material';

import type { Ontology } from '../../types';

export const BENCHMARK_SUITE_CHIP_LABEL = 'Benchmark suite';

/**
 * Shown when a benchmark suite owns the ontology (its gold ontology or its
 * generated variant: `benchmarkSuiteKey` from `GET /api/ontologies`). Outlined,
 * with an icon, so it reads as a fact about the ontology, not as a status.
 * Nothing when no suite owns it.
 */
export function BenchmarkSuiteChip({ ontology }: { ontology: Pick<Ontology, 'benchmarkSuiteKey'> }) {
  if (!ontology.benchmarkSuiteKey) return null;
  return (
    <Tooltip title={`Owned by the benchmark suite ${ontology.benchmarkSuiteKey}`}>
      <Chip size="small" variant="outlined" icon={<SpeedIcon />} label={BENCHMARK_SUITE_CHIP_LABEL} sx={{ flexShrink: 0 }} />
    </Tooltip>
  );
}
