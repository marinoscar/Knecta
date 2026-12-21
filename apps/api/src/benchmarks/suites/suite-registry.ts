/**
 * Registry of the benchmark suites this deployment carries (BM.3, #240;
 * docs/specs/BENCHMARKS.md §4.1).
 *
 * Lists the built-in packs and loads one: questions parsed with the question
 * schema, counts per category, reference SQL, verified examples, labelled
 * value phrases and the DDL. Pack files are read from the pack's own
 * directory, so the same code works from `src` (ts-node, Jest) and from
 * `dist` (production; `nest-cli.json` copies the `.sql` and `.yaml` assets).
 */
import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { BUILT_IN_PACKS } from '../packs';
import { countByCategory, parseQuestionsYaml } from './questions';
import { parseVerifiedQueriesYaml } from './verified-queries';
import { parseValuePhrasesYaml } from './value-phrases';
import type { BenchmarkPackManifest, LoadedSuite, SuiteSummary } from './suite.types';

/** Absolute path of one of a pack's files. */
export function packFilePath(manifest: BenchmarkPackManifest, file: keyof BenchmarkPackManifest['files']): string {
  return path.join(manifest.dir, manifest.files[file]);
}

/**
 * The text of one of a pack's files: built in memory for a generated pack
 * (`buildFiles`), read from the pack directory otherwise.
 */
export function readPackFile(manifest: BenchmarkPackManifest, file: keyof BenchmarkPackManifest['files']): { full: string; text: string } {
  const full = packFilePath(manifest, file);
  if (manifest.buildFiles) {
    return { full: `${manifest.key}:${manifest.files[file]} (generated)`, text: manifest.buildFiles()[file] };
  }
  try {
    return { full, text: fs.readFileSync(full, 'utf8') };
  } catch (err) {
    throw new Error(`Suite ${manifest.key}: cannot read ${full}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Read and validate every file of a pack. */
export function loadPack(manifest: BenchmarkPackManifest): LoadedSuite {
  const read = (file: keyof BenchmarkPackManifest['files']) => readPackFile(manifest, file);

  const q = read('questions');
  const questions = parseQuestionsYaml(q.text);
  const vq = read('verifiedQueries');
  const vp = read('valuePhrases');

  const referenceSql: Record<string, string> = {};
  for (const question of questions) {
    if (question.referenceSql) referenceSql[question.id] = question.referenceSql.trim();
  }

  return {
    manifest,
    questions,
    categories: countByCategory(questions),
    referenceSql,
    verifiedQueries: parseVerifiedQueriesYaml(vq.text, vq.full),
    valuePhrases: parseValuePhrasesYaml(vp.text, vp.full),
    schemaSql: read('schema').text,
    schemaDump: read('schemaDump').text,
  };
}

/** Optional provider token to replace the built-in packs (tests). */
export const SUITE_PACKS = Symbol('SUITE_PACKS');

@Injectable()
export class SuiteRegistry {
  private readonly packs: ReadonlyMap<string, BenchmarkPackManifest>;
  private readonly loaded = new Map<string, LoadedSuite>();

  constructor(@Optional() @Inject(SUITE_PACKS) packs?: readonly BenchmarkPackManifest[]) {
    this.packs = new Map((packs ?? BUILT_IN_PACKS).map((p) => [p.key, p]));
  }

  /** Every suite, in registration order. */
  list(): SuiteSummary[] {
    return [...this.packs.values()].map((p) => ({
      key: p.key,
      version: p.version,
      title: p.title,
      description: p.description,
      kind: 'built_in',
      counts: p.counts,
      changelog: p.changelog,
    }));
  }

  has(key: string): boolean {
    return this.packs.has(key);
  }

  /** The manifest of a suite; 404 for an unknown key. */
  getManifest(key: string): BenchmarkPackManifest {
    const pack = this.packs.get(key);
    if (!pack) throw new NotFoundException(`Benchmark suite "${key}" does not exist`);
    return pack;
  }

  /** A suite with its files read and validated (cached; pack files never change at run time). */
  load(key: string): LoadedSuite {
    const cached = this.loaded.get(key);
    if (cached) return cached;
    const suite = loadPack(this.getManifest(key));
    this.loaded.set(key, suite);
    return suite;
  }
}
