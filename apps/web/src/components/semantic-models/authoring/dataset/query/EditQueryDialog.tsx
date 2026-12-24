/** "Edit query" of a stored query dataset (#672): the query step over the dataset editor. */
import type { ModelSource } from '../modelSource';
import { QueryStep, type TestedQuery } from './QueryStep';
import { useQueryDatasetsFeature } from './useQueryDatasetsFeature';

export interface EditQueryDialogProps {
  modelId: string;
  source: ModelSource;
  datasetName: string;
  sql: string;
  onUse: (tested: TestedQuery) => void;
  onClose: () => void;
}

export function EditQueryDialog({ modelId, source, datasetName, sql, onUse, onClose }: EditQueryDialogProps) {
  const feature = useQueryDatasetsFeature();
  return <QueryStep modelId={modelId} source={source} mode="edit" datasetName={datasetName} initial={{ sql }} aiEnabled={feature.ai} onContinue={(state) => onUse(state.tested)} onClose={onClose} />;
}
