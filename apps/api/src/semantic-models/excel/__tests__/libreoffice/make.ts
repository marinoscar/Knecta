/**
 * Makes the .xlsx files of this folder again. Needs LibreOffice with its
 * Python bridge (`soffice`, `python3 -c "import uno"`) and `xvfb-run`. Run it from `apps/api`:
 *
 *   npx ts-node -T src/semantic-models/excel/__tests__/libreoffice/make.ts
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { writeWorkbook } from '../../../../common/excel/workbook-writer';
import { exportInput } from './shop.document';

async function main() {
  const work = mkdtempSync(join(tmpdir(), 'libreoffice-'));
  try {
    const source = join(work, 'export.xlsx');
    writeFileSync(source, await writeWorkbook(exportInput()));
    execFileSync('xvfb-run', ['-a', 'python3', '-I', join(__dirname, 'edit.py'), source, __dirname, work], { stdio: 'inherit' });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

void main();
