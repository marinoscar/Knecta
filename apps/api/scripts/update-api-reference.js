#!/usr/bin/env node
/**
 * Updates the vendored browser file of Scalar API Reference, the page at
 * /api/docs (#809). The npm package is not a dependency: it needs Node 22 and
 * brings about 270 packages, and only this one file is served.
 *
 *   node scripts/update-api-reference.js 1.89.0   # download that version and replace the files
 *   node scripts/update-api-reference.js          # check the files against vendor.json
 *
 * npm checks the download against the registry's integrity hash; vendor.json
 * keeps that hash and the SHA-256 of the file. Exit code 1 on any problem.
 */
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PACKAGE = '@scalar/api-reference';
const TARGET = path.join(__dirname, '..', 'vendor', 'scalar-api-reference');
const MANIFEST = path.join(TARGET, 'vendor.json');
/** Path in the package, and name in the repository. */
const FILES = [
  ['dist/browser/standalone.js', 'standalone.js'],
  ['LICENSE', 'LICENSE'],
  ['THIRD_PARTY_NOTICES', 'THIRD_PARTY_NOTICES'],
];

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function check() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  for (const [, name] of FILES) {
    const actual = sha256(path.join(TARGET, name));
    if (actual !== manifest.sha256[name]) {
      throw new Error(`${name}: SHA-256 is ${actual}, vendor.json says ${manifest.sha256[name]}`);
    }
  }
  console.log(`OK ${manifest.package} ${manifest.version}`);
}

function update(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Give an exact version, for example 1.89.0');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'api-reference-'));
  try {
    const packed = execFileSync('npm', ['pack', `${PACKAGE}@${version}`, '--ignore-scripts', '--json'], {
      cwd: work,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const { filename, integrity } = JSON.parse(packed)[0];
    execFileSync('tar', ['-xzf', path.basename(filename)], { cwd: work });
    fs.mkdirSync(TARGET, { recursive: true });
    for (const [from, name] of FILES) fs.copyFileSync(path.join(work, 'package', from), path.join(TARGET, name));

    const manifest = {
      package: PACKAGE,
      version,
      license: 'MIT',
      source: `https://registry.npmjs.org/${PACKAGE}/-/api-reference-${version}.tgz`,
      integrity,
      sha256: Object.fromEntries(FILES.map(([, name]) => [name, sha256(path.join(TARGET, name))])),
    };
    fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

try {
  if (process.argv[2]) update(process.argv[2]);
  check();
} catch (err) {
  console.error(`FAIL ${err.message}`);
  process.exit(1);
}
