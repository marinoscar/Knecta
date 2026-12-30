/** The label of a table that is made from a query. The query itself is never shown. */
import { StatusChip } from '../../../ui';

export function FromQueryChip() {
  // A status StatusChip does not know is drawn neutral, in words only.
  return <StatusChip status="from_query" label="From a query" />;
}
