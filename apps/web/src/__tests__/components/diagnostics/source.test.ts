// The repo's rule for the screens of #520 and #971: colours come from the theme.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = resolve(__dirname, '../../..');
const files = [
  ...readdirSync(resolve(src, 'components/diagnostics')).map((name) => `components/diagnostics/${name}`),
  ...readdirSync(resolve(src, 'components/answers')).map((name) => `components/answers/${name}`),
  'pages/admin/AnswerPage.tsx',
  'pages/admin/AnswersPage.tsx',
  'pages/OntologyAnswerPage.tsx',
  'components/admin/DiagnosticsSettingsForm.tsx',
];

describe('diagnostics and answers source', () => {
  it.each(files)('uses no hex colours in %s', (file) => {
    const code = readFileSync(resolve(src, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      // Issue numbers in comments after code are not colours.
      .replace(/\/\/ .*$/gm, '');
    expect(code.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)).toBeNull();
  });
});
