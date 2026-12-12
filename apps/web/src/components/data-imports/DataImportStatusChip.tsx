import type { DataImportStatus } from '../../types';
import { STATUS_COLOR, StatusChip, statusLabel, type StatusColor } from '../../ui';

/**
 * A data import's status. A thin wrapper over the shared `StatusChip`, so an
 * import's status looks the same as every other status in the app.
 */
const STATUSES: DataImportStatus[] = ['draft', 'pending', 'importing', 'ready', 'partial', 'failed'];

const STATUS_CONFIG = Object.fromEntries(
  STATUSES.map((status) => [status, { label: statusLabel(status), color: STATUS_COLOR[status] }]),
) as Record<DataImportStatus, { label: string; color: StatusColor }>;

interface DataImportStatusChipProps {
  status: DataImportStatus;
  size?: 'small' | 'medium';
}

export function DataImportStatusChip({ status, size = 'small' }: DataImportStatusChipProps) {
  return <StatusChip status={status} size={size} />;
}

export { STATUS_CONFIG as DATA_IMPORT_STATUS_CONFIG };
