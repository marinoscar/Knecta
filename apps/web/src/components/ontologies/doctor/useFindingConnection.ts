import { useEffect } from 'react';
import type { DoctorFinding } from '../../../services/ontologyDoctor';
import { evidenceText } from './findingText';
import type { TreatmentContext } from './treatmentLinks';

/**
 * The connection a finding names by its source key (#648); null when it names
 * none, or its name is not known. Only a finding of a model with several
 * connections names one, so for one connection nothing is read.
 */
export function useFindingConnection(finding: Pick<DoctorFinding, 'evidence'>, { sources }: Pick<TreatmentContext, 'sources'>): TreatmentContext['connection'] {
  const key = evidenceText(finding.evidence, 'sourceKey');
  const load = sources?.load;
  useEffect(() => {
    if (key) void load?.();
  }, [key, load]);
  const source = key ? sources?.sources?.find((s) => s.key === key) : undefined;
  return source && sources ? { id: source.connectionId, name: sources.nameOf(source.key), sourceKey: source.key } : null;
}
