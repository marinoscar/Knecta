/**
 * The table a component check prints (SCE.2, #1336): expected against found.
 * Written to stdout directly, so that Jest adds no stack line to each row.
 */
export function formatTable(title: string, headers: string[], rows: Array<Array<string | number>>): string {
  const cells = [headers, ...rows].map((row) => row.map(String));
  const widths = headers.map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  const line = (row: string[]) => `| ${row.map((cell, i) => cell.padEnd(widths[i])).join(' | ')} |`;
  return [title, line(cells[0]), `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`, ...cells.slice(1).map(line)].join('\n');
}

export function printTable(title: string, headers: string[], rows: Array<Array<string | number>>): void {
  process.stdout.write(`\n${formatTable(title, headers, rows)}\n`);
}
