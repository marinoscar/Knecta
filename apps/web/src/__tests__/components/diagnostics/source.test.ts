// The repo's rule for the new screens of #520: colours come from the theme.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = resolve(__dirname, '../../..');
const files = [
  ...readdirSync(resolve(src, 'components/diagnostics')).map((name) => `components/diagnostics/${name}`),
  'pages/admin/DiagnosticsPage.tsx',
  'components/admin/DiagnosticsSettingsForm.tsx',
];

describe('diagnostics source', () => {
  it.each(files)('uses no hex colours in %s', (file) => {
    const code = readFileSync(resolve(src, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      // Issue numbers in comments after code are not colours.
      .replace(/\/\/ .*$/gm, '');
    expect(code.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)).toBeNull();
  });
});
