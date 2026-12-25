// Tests of scripts/check-doc-links.mjs on a small repository in a temporary folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import { anchorsOf, checkDocLinks, referencesOf, slug } from '../check-doc-links.mjs';

const roots = [];
const repo = (files) => {
  const root = mkdtempSync(join(tmpdir(), 'doc-links-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
};
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

describe('check-doc-links', () => {
  it('makes GitHub heading slugs', () => {
    assert.equal(slug('Long-running work'), 'long-running-work');
    assert.equal(slug('9.9 Long-running work'), '99-long-running-work');
    assert.equal(slug('The `build` object (OB.4)'), 'the-build-object-ob4');
    assert.equal(slug('[API](x.md) & **UI**: _new_'), 'api--ui-new');
    assert.equal(slug('`data_agent` rows and SOME_NAME'), 'data_agent-rows-and-some_name');
  });

  it('numbers duplicate headings and skips fenced code and comments', () => {
    const anchors = anchorsOf('# A\n## A\n### A\n```\n# no\n```\n<!--\n# hidden\n-->\nSetext\n---\n<a name="own"></a>\n');
    assert.deepEqual([...anchors].sort(), ['a', 'a-1', 'a-2', 'own', 'setext']);
  });

  it('keeps a longer fence open over a shorter one', () => {
    assert.deepEqual([...anchorsOf('````md\n```\n# no\n```\n````\n# yes\n')], ['yes']);
  });

  it('finds links, images, definitions and tags with their lines', () => {
    const refs = referencesOf(
      '[![i](a.png)](b.md "t")\n`[code](no.md)`\n[r]: c.md\n<img\n  src="d.png">\n<a href=\'e_(1).md\'>x</a> [p](f_(2).md)',
    );
    assert.deepEqual(
      refs.map((r) => [r.line, r.target]),
      [[1, 'a.png'], [1, 'b.md'], [3, 'c.md'], [5, 'd.png'], [6, 'f_(2).md'], [6, 'e_(1).md']],
    );
  });

  it('passes a repository whose links resolve', () => {
    const root = repo({
      'README.md': [
        '# Top',
        '[self](#top) [doc](docs/A%20B.md#two-1) [root](/docs/img.png) [web](https://example.com/x.md#y)',
        '![raw](https://raw.githubusercontent.com/marinoscar/knecta/main/docs/img.png)',
        '<img src="docs/img.png?raw=true" alt="">',
      ].join('\n'),
      'docs/A B.md': '## Two\n## Two\n[up](../README.md#top) [dir](../docs/)\n',
      'docs/img.png': 'x',
      'node_modules/p/README.md': '[gone](gone.md)',
      'worktrees/w/README.md': '[gone](gone.md)',
    });
    assert.deepEqual(checkDocLinks(root), { files: 2, checked: 7, problems: [] });
  });

  it('reports each miss with its file and line', () => {
    const root = repo({
      'docs/a.md': [
        '# A',
        '![shot](ux/missing.png)',
        '<img src="nothing.png">',
        '[x](b.md#nowhere) [y](c.md)',
        '![raw](https://raw.githubusercontent.com/marinoscar/knecta/main/gone.png)',
        '[out](../../issues/1) ![folder](.)',
      ].join('\n'),
      'docs/b.md': '# B\n',
    });
    assert.deepEqual(
      checkDocLinks(root).problems.map((p) => `${p.file}:${p.line}: ${p.message.split(':')[0]}`),
      [
        'docs/a.md:2: image to a file that does not exist',
        'docs/a.md:3: image to a file that does not exist',
        'docs/a.md:4: no heading for the anchor #nowhere in docs/b.md',
        'docs/a.md:4: link to a file that does not exist',
        'docs/a.md:5: image to a file that does not exist',
        'docs/a.md:6: link leaves the repository',
        'docs/a.md:6: image is a folder',
      ],
    );
  });
});
