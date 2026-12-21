/**
 * Web worker of the Overview layout (BO.12): the cluster layout of a few
 * thousand dots runs off the main thread. Message in: `{ overview, aspect }`;
 * message out: the `OverviewLayout`.
 */
import { computeOverviewLayout } from './overviewLayout';
import type { BusinessOverview } from '../../../services/businessOntology';

interface WorkerScope {
  onmessage: ((event: MessageEvent<{ overview: BusinessOverview; aspect: number }>) => void) | null;
  postMessage: (message: unknown) => void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  const { overview, aspect } = event.data;
  scope.postMessage(computeOverviewLayout(overview, aspect));
};
