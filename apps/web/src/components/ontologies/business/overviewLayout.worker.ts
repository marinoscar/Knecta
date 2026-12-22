/**
 * Web worker of the Overview layout (BO.12, #512): the layout of a few
 * thousand concepts runs off the main thread. Message in:
 * `{ overview, aspect, options: { arrange, show } }` (`show` decides the cell
 * each concept reserves); message out: the `OverviewLayout`.
 */
import { computeOverviewLayout } from './overviewLayout';
import type { OverviewLayoutOptions } from './overviewLayout';
import type { BusinessOverview } from '../../../services/businessOntology';

export interface OverviewLayoutRequest {
  overview: BusinessOverview;
  aspect: number;
  options?: OverviewLayoutOptions;
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<OverviewLayoutRequest>) => void) | null;
  postMessage: (message: unknown) => void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  const { overview, aspect, options } = event.data;
  scope.postMessage(computeOverviewLayout(overview, aspect, options));
};
