const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** A size in few characters: "512 B", "38 MB", "1.4 GB". */
export function formatBytes(bytes: number): string {
  let size = bytes;
  let unit = 0;
  // 1023.95 would round to "1,024.0": it belongs to the unit above.
  while (size >= 1023.95 && unit < UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toLocaleString(undefined, { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${UNITS[unit]}`;
}
