#!/usr/bin/env node
// Checks the Markdown files of the repository: every embedded image exists and every
// relative link resolves, anchors included (GitHub heading slugs). No network, no dependency.
//
//   node scripts/check-doc-links.mjs          exit 0, or 1 with one `file:line: message` per miss
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'worktrees', '.git', 'dist', 'build', 'coverage']);
// A raw link to this repository's main branch is a path of the repository.
const OWN_RAW = /^https:\/\/raw\.githubusercontent\.com\/marinoscar\/knecta\/(?:refs\/heads\/)?main\//i;

/** Every Markdown file of the repository, relative to `root`. */
export function markdownFiles(root) {
  let found;
  try {
    found = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', '*.md'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\0');
  } catch {
    const walk = (dir) =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : walk(join(dir, e.name));
        return e.name.endsWith('.md') ? [relative(root, join(dir, e.name)).split(sep).join('/')] : [];
      });
    found = walk(root);
  }
  return found
    .filter((f) => f && !f.split('/').some((part) => SKIP_DIRS.has(part)) && existsSync(join(root, f)))
    .sort();
}

/** The lines of a document with fenced code and HTML comments blanked; line numbers are kept. */
function proseLines(text) {
  const withoutComments = [];
  let fence = null;
  let comment = false;
  for (const raw of text.split(/\r?\n/)) {
    const marker = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      withoutComments.push('');
      continue;
    }
    if (marker && !comment && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1];
      withoutComments.push('');
      continue;
    }
    let line = raw;
    if (comment) {
      const end = line.indexOf('-->');
      if (end < 0) {
        withoutComments.push('');
        continue;
      }
      comment = false;
      line = line.slice(end + 3);
    }
    // A comment marker inside a code span is text
    line = line.replace(/(`+)(?:(?!\1).)*\1|<!--.*?-->/g, (m) => (m.startsWith('<!--') ? '' : m));
    const open = line.replace(/(`+)(?:(?!\1).)*\1/g, (m) => ' '.repeat(m.length)).indexOf('<!--');
    if (open >= 0) {
      comment = true;
      line = line.slice(0, open);
    }
    withoutComments.push(line);
  }
  return withoutComments;
}

const withoutCode = (line) => line.replace(/(`+)(?:(?!\1).)*\1/g, (m) => ' '.repeat(m.length));

/** The slug GitHub gives a heading, before the -1, -2 of duplicates. */
export function slug(heading) {
  return heading
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g, '$1')
    .split(/(`[^`]*`)/)
    .map((part) =>
      part.startsWith('`')
        ? part.slice(1, -1)
        : part
            .replace(/<\/?[a-zA-Z][^>]*>/g, '')
            .replace(/(^|[^\p{L}\p{N}])_+([^_]+?)_+(?![\p{L}\p{N}])/gu, '$1$2'),
    )
    .join('')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/** Every anchor of a document: its heading slugs and its explicit `id` or `name`. */
export function anchorsOf(text) {
  const anchors = new Set();
  const seen = new Map();
  const add = (heading) => {
    const base = slug(heading);
    let next = base;
    while (seen.has(next)) {
      seen.set(base, seen.get(base) + 1);
      next = `${base}-${seen.get(base)}`;
    }
    seen.set(next, 0);
    anchors.add(next);
  };
  const lines = proseLines(text);
  lines.forEach((line, i) => {
    const atx = /^ {0,3}#{1,6}(?:\s+(.*?))?(?:\s+#+)?\s*$/.exec(line);
    if (atx) add(atx[1] ?? '');
    else if (/^ {0,3}(=+|-+)\s*$/.test(line) && i > 0 && /^ {0,3}[^\s#>|*+\-=]/.test(lines[i - 1])) add(lines[i - 1]);
    for (const m of withoutCode(line).matchAll(/<[a-zA-Z][^>]*?\s(?:id|name)=["']([^"']+)["']/g)) anchors.add(m[1]);
  });
  return anchors;
}

/** The destination that starts at `from`, just after `](`. */
function destination(line, from) {
  let i = from;
  while (line[i] === ' ') i++;
  if (line[i] === '<') {
    const end = line.indexOf('>', i);
    return end < 0 ? null : line.slice(i + 1, end);
  }
  let depth = 0;
  const start = i;
  for (; i < line.length; i++) {
    if (line[i] === '(') depth++;
    else if (line[i] === ')') {
      if (depth === 0) return line.slice(start, i);
      depth--;
    } else if (/\s/.test(line[i])) {
      // Only a title may follow
      return /^\s+(?:"[^"]*"|'[^']*'|\([^)]*\))?\s*\)/.test(line.slice(i)) ? line.slice(start, i) : null;
    }
  }
  return null;
}

/** Links and embedded images of a document: `{ line, target, image }`. */
export function referencesOf(text) {
  const lines = proseLines(text).map(withoutCode);
  const refs = [];
  lines.forEach((line, i) => {
    const push = (target, image) => {
      if (target) refs.push({ line: i + 1, target, image });
    };
    const open = [];
    for (let at = 0; at < line.length; at++) {
      if (line[at] === '\\') at++;
      else if (line[at] === '[') open.push(line[at - 1] === '!');
      else if (line[at] === ']') {
        const image = open.pop() ?? false;
        if (line[at + 1] === '(') push(destination(line, at + 2), image);
      }
    }
    const definition = /^ {0,3}\[[^\]^][^\]]*\]:\s*<?([^\s>]+)>?/.exec(line);
    if (definition) push(definition[1], false);
  });
  const all = lines.join('\n');
  for (const tag of all.matchAll(/<(img|source|a|video)\b[^>]*>/gi)) {
    const start = all.slice(0, tag.index).split('\n').length;
    for (const attr of tag[0].matchAll(/\s(src|href|srcset|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      const value = attr[2] ?? attr[3] ?? attr[4] ?? '';
      const name = attr[1].toLowerCase();
      const targets = name === 'srcset' ? value.split(',').map((s) => s.trim().split(/\s+/)[0]) : [value];
      const line = start + tag[0].slice(0, attr.index).split('\n').length - 1;
      for (const target of targets) if (target) refs.push({ line, target, image: name !== 'href' });
    }
  }
  return refs.sort((a, b) => a.line - b.line);
}

const decode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * Where a reference of `file` points inside the repository: `{ path, anchor }`, `path`
 * relative to the root; null for a reference to another site.
 */
export function resolveTarget(root, file, target) {
  const own = OWN_RAW.test(target);
  let rest = own ? `/${target.replace(OWN_RAW, '')}` : target;
  if (!own && (/^[a-z][a-z0-9+.-]*:/i.test(rest) || rest.startsWith('//'))) return null;
  const hash = rest.indexOf('#');
  const anchor = hash < 0 ? '' : decode(rest.slice(hash + 1));
  rest = decode((hash < 0 ? rest : rest.slice(0, hash)).split('?')[0]);
  let absolute;
  if (rest.startsWith('/')) absolute = join(root, rest);
  else absolute = rest ? resolve(root, dirname(file), rest) : resolve(root, file);
  return { path: relative(root, absolute).split(sep).join('/'), anchor };
}

/** Every miss of the repository at `root`, as `{ file, line, message }`. */
export function checkDocLinks(root) {
  const files = markdownFiles(root);
  const anchors = new Map();
  const anchorsFor = (path) => {
    if (!anchors.has(path)) anchors.set(path, anchorsOf(readFileSync(join(root, path), 'utf8')));
    return anchors.get(path);
  };
  const problems = [];
  let count = 0;
  for (const file of files) {
    for (const ref of referencesOf(readFileSync(join(root, file), 'utf8'))) {
      const to = resolveTarget(root, file, ref.target);
      if (!to) continue;
      count++;
      const miss = (message) => problems.push({ file, line: ref.line, message });
      const what = ref.image ? 'image' : 'link';
      if (to.path === '..' || to.path.startsWith('../')) miss(`${what} leaves the repository: ${ref.target}`);
      else if (!existsSync(join(root, to.path))) miss(`${what} to a file that does not exist: ${ref.target}`);
      else if (ref.image && statSync(join(root, to.path)).isDirectory()) miss(`image is a folder: ${ref.target}`);
      else if (to.anchor && to.path.endsWith('.md') && !anchorsFor(to.path).has(to.anchor))
        miss(`no heading for the anchor #${to.anchor} in ${to.path}`);
    }
  }
  return { files: files.length, checked: count, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { files, checked, problems } = checkDocLinks(root);
  for (const p of problems) console.error(`${p.file}:${p.line}: ${p.message}`);
  console.log(
    `${problems.length ? 'FAIL' : 'OK'}: ${files} Markdown files, ${checked} local links and images, ${problems.length} broken`,
  );
  process.exit(problems.length ? 1 : 0);
}
