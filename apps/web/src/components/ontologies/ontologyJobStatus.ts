import type { Ontology } from '../../types';
import type { JobStatusCompactProps } from '../../ui';
import { isBuildRunning, listLine, ontologyDisplayStatus } from './build/buildText';
import { deletionDisplayStatus, deletionListLine, isOntologyDeleting } from './deletion/deletionText';

/** An ontology's status for `JobStatusCompact`: how far its build or deletion is, or what a build that ended lacks. */
export function ontologyJobStatus(ontology: Pick<Ontology, 'name' | 'status' | 'build' | 'deletion'>): JobStatusCompactProps {
  const { name, build, deletion } = ontology;
  if (isOntologyDeleting(ontology)) {
    return {
      status: deletionDisplayStatus(ontology),
      ...(deletion && {
        line: deletionListLine(deletion),
        percent: deletion.percent,
        percentLabel: `Progress of the deletion of ${name}`,
        tone: deletion.status === 'stopped' ? 'error' : null,
      }),
    };
  }
  return {
    status: ontologyDisplayStatus(ontology),
    line: build ? listLine(build) : null,
    ...(isBuildRunning(build) && { percent: build.percent, percentLabel: `Progress of the build of ${name}` }),
  };
}
