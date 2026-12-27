/**
 * "Your ontology" suites (BM.20, #257; docs/specs/BENCHMARKS.md §4, §8.2).
 *
 * Suite key `ontology:<ontologyId>`. The questions are the ontology's active
 * verified queries (category `verified`), the reference answers their
 * approved SQL; the data is the owner's warehouse through the ontology's
 * existing read-only connection (nothing is copied); the semantic model and
 * the ontology are the ontology's own. The suite version is a hash of the
 * selected queries (`ontologySuiteVersion`).
 *
 * - Read only: this service never writes a verified query
 *   (`test/architecture/verified-queries.spec.ts`).
 * - A switched-off ontology (not available in the Data Agent) is a valid
 *   suite: availability is not checked here, and the trial executor is the
 *   one place that runs the agent on it.
 * - Nothing here logs or audits a question, SQL or a value: ids and counts.
 */
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { hashSemanticModel, hashVerifiedExamples, isOutOfDate } from '../../semantic-models/utils/semantic-model-hash';
import { computeSemanticsFingerprint } from '../suites/semantics-fingerprint';
import type { BenchmarkQuestion } from '../suites/questions';
import { selectBenchmarkQuestions } from '../runner/select-questions';
import type { TrialSuiteTarget } from '../trials/trial-executor.service';
import {
  MIN_VERIFIED_QUERIES,
  VERIFIED_CATEGORY,
  ontologySuiteKey,
  ontologySuiteVersion,
  parseOntologySuiteKey,
  toSuiteQuestion,
} from './ontology-suite';
import { connectionOfDecision, decideQuerySource, sourceRefusal } from '../../ontologies/verified-queries/verified-query-source';
import { MODEL_SOURCES_INCLUDE, sourcesToRead } from '../../semantic-models/sources/source-rows';

/** `semantics_state` of a benchmark on an ontology suite (no factory state exists). */
export const ONTOLOGY_SUITE_SEMANTICS_STATE = 'own';

/** Why an ontology is not (yet) a runnable suite. */
export type OntologySuiteState = 'available' | 'too_few_verified_queries' | 'ontology_out_of_date';

/** One ontology in `GET /api/benchmarks/suites` (kind `ontology`). */
export interface OntologySuiteView {
  key: string;
  kind: 'ontology';
  ontologyId: string;
  title: string;
  description: string;
  /** Hash of all active verified queries now (a run of a subset has its own version). */
  version: string;
  category: typeof VERIFIED_CATEGORY;
  verifiedQueries: number;
  minVerifiedQueries: number;
  available: boolean;
  state: OntologySuiteState;
  /** Available in the Data Agent; a switched-off ontology can still be benchmarked. */
  dataAgentEnabled: boolean;
}

/** What `BenchmarksService.start` needs of an ontology suite. */
export interface OntologySuiteStart {
  suiteKey: string;
  suiteVersion: string;
  /** Set for an ontology suite. */
  ontologyId?: string;
  questions: BenchmarkQuestion[];
  semanticsState: string;
  semanticsFingerprint: string;
}

/** The question and warehouse of one trial, or why it cannot run. */
export type OntologySuiteTrial =
  | { ok: true; question: BenchmarkQuestion; target: TrialSuiteTarget }
  | { ok: false; reason: string };

interface LoadedOntology {
  id: string;
  name: string;
  description: string | null;
  status: string;
  dataAgentEnabled: boolean;
  sourceModelHash: string | null;
  semanticModel: { model: unknown } | null;
}

@Injectable()
export class OwnOntologySuiteService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every ready ontology with a semantic model that is not a built-in suite's, with its active
   * verified query count; `available` from MIN_VERIFIED_QUERIES up.
   */
  async list(): Promise<OntologySuiteView[]> {
    const installs = await this.prisma.benchmarkSuiteInstall.findMany({ select: { ontologyId: true } });
    const suiteOntologies = installs.map((i) => i.ontologyId).filter((id): id is string => !!id);
    const ontologies = await this.prisma.ontology.findMany({
      where: { status: 'ready', semanticModel: { isNot: null }, ...(suiteOntologies.length ? { id: { notIn: suiteOntologies } } : {}) },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        description: true,
        dataAgentEnabled: true,
        sourceModelHash: true,
        semanticModel: { select: { model: true } },
      },
    });
    if (ontologies.length === 0) return [];
    const queries = await this.prisma.dataAgentVerifiedQuery.findMany({
      where: { ontologyId: { in: ontologies.map((o) => o.id) }, status: 'active' },
      select: { id: true, ontologyId: true, question: true, sql: true },
    });
    const byOntology = new Map<string, Array<{ id: string; question: string; sql: string }>>();
    for (const q of queries) {
      const list = byOntology.get(q.ontologyId) ?? [];
      list.push({ id: q.id, question: q.question, sql: q.sql });
      byOntology.set(q.ontologyId, list);
    }
    return ontologies.map((o) => {
      const active = byOntology.get(o.id) ?? [];
      const outOfDate = isOutOfDate(o.sourceModelHash, o.semanticModel?.model);
      const state: OntologySuiteState =
        active.length < MIN_VERIFIED_QUERIES ? 'too_few_verified_queries' : outOfDate ? 'ontology_out_of_date' : 'available';
      return {
        key: ontologySuiteKey(o.id),
        kind: 'ontology' as const,
        ontologyId: o.id,
        title: o.name,
        description: o.description ?? '',
        version: ontologySuiteVersion(active),
        category: VERIFIED_CATEGORY,
        verifiedQueries: active.length,
        minVerifiedQueries: MIN_VERIFIED_QUERIES,
        available: state === 'available',
        state,
        dataAgentEnabled: o.dataAgentEnabled,
      };
    });
  }

  /** The suite's questions (all active verified queries); 404 for an unknown key or ontology. */
  async questions(suiteKey: string): Promise<BenchmarkQuestion[]> {
    const ontology = await this.loadOntology(suiteKey);
    return (await this.activeQueries(ontology.id)).map(toSuiteQuestion);
  }

  /**
   * Checks an ontology suite can start and returns what the runner records:
   * the selected questions, the version (hash of the selection), the
   * semantics state and fingerprint. 404 unknown; 409 `SUITE_NOT_READY`
   * (ontology not ready, fewer than MIN_VERIFIED_QUERIES active queries) or
   * `ONTOLOGY_OUT_OF_DATE`; 400 `INVALID_BENCHMARK` for a bad selection.
   */
  async prepareStart(suiteKey: string, questionIds?: string[], categories?: string[]): Promise<OntologySuiteStart> {
    const ontology = await this.loadOntology(suiteKey);
    if (ontology.status !== 'ready' || !ontology.semanticModel) {
      throw new ConflictException({ code: 'SUITE_NOT_READY', message: ontology.semanticModel ? `Ontology ${ontology.id} is not ready (${ontology.status})` : `Ontology ${ontology.id} has no semantic model` });
    }
    const active = await this.activeQueries(ontology.id);
    if (active.length < MIN_VERIFIED_QUERIES) {
      throw new ConflictException({
        code: 'SUITE_NOT_READY',
        message: `Ontology ${ontology.id} has ${active.length} active verified queries; at least ${MIN_VERIFIED_QUERIES} are needed to benchmark it`,
      });
    }
    if (isOutOfDate(ontology.sourceModelHash, ontology.semanticModel.model)) {
      throw new ConflictException({
        code: 'ONTOLOGY_OUT_OF_DATE',
        message: `Ontology ${ontology.id} was not built from its current semantic model (model_changed): rebuild it first`,
      });
    }
    const questions = selectBenchmarkQuestions(active.map(toSuiteQuestion), questionIds, categories);
    const selected = new Set(questions.map((q) => q.id));
    const suiteVersion = ontologySuiteVersion(active.filter((q) => selected.has(q.id)));
    const key = ontologySuiteKey(ontology.id);
    const examples = await this.prisma.dataAgentVerifiedQuery.findMany({
      where: { ontologyId: ontology.id },
      select: { question: true, sql: true, notes: true, status: true },
    });
    return {
      suiteKey: key,
      suiteVersion,
      ontologyId: ontology.id,
      questions,
      semanticsState: ONTOLOGY_SUITE_SEMANTICS_STATE,
      semanticsFingerprint: computeSemanticsFingerprint({
        suiteKey: key,
        suiteVersion,
        modelHash: hashSemanticModel(ontology.semanticModel.model),
        examplesHash: hashVerifiedExamples(examples),
        // The owner's warehouse: nothing is copied, so no data fingerprint.
        dataFingerprint: null,
      }),
    };
  }

  /**
   * The question and warehouse of one trial. The selected queries must still
   * hash to the benchmark's version: a query edited, disabled or deleted
   * after the start makes its trials errors rather than grading against a
   * reference the benchmark did not start with.
   */
  async trial(
    benchmark: { suiteKey: string; suiteVersion: string },
    questionIds: readonly string[],
    questionId: string,
  ): Promise<OntologySuiteTrial> {
    const ontologyId = parseOntologySuiteKey(benchmark.suiteKey);
    if (!ontologyId) return { ok: false, reason: 'not an ontology suite key' };
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: { id: true, status: true, semanticModel: { select: { model: true, sources: MODEL_SOURCES_INCLUDE } } },
    });
    if (!ontology || !ontology.semanticModel) return { ok: false, reason: 'the ontology no longer exists' };
    if (ontology.status !== 'ready') return { ok: false, reason: `the ontology is ${ontology.status}` };
    const rows = await this.prisma.dataAgentVerifiedQuery.findMany({
      where: { ontologyId, status: 'active', id: { in: [...questionIds] } },
      select: { id: true, question: true, sql: true, sourceKey: true },
    });
    if (rows.length !== new Set(questionIds).size || ontologySuiteVersion(rows) !== benchmark.suiteVersion) {
      return { ok: false, reason: 'the verified queries changed since the benchmark started' };
    }
    const sources = sourcesToRead(ontology.semanticModel);
    const row = rows.find((r) => r.id === questionId);
    if (!row) return { ok: false, reason: 'the verified query is not part of the benchmark' };
    // The reference runs where the verified query runs: on the connection of its tables
    const decision = decideQuerySource(ontology.semanticModel.model, sources, row.sql, row.sourceKey);
    if (decision.status !== 'source') return { ok: false, reason: sourceRefusal(decision).message };
    const at = connectionOfDecision(decision);
    return {
      ok: true,
      question: toSuiteQuestion(row),
      target: {
        connectionId: at.connectionId,
        ontologyId: ontology.id,
        databaseName: at.databaseName,
      },
    };
  }

  private async loadOntology(suiteKey: string): Promise<LoadedOntology> {
    const id = parseOntologySuiteKey(suiteKey);
    if (!id) throw new NotFoundException(`Benchmark suite "${suiteKey}" does not exist`);
    const ontology = await this.prisma.ontology.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        description: true,
        status: true,
        dataAgentEnabled: true,
        sourceModelHash: true,
        semanticModel: { select: { model: true } },
      },
    });
    if (!ontology) throw new NotFoundException(`Benchmark suite "${suiteKey}" does not exist`);
    return ontology as LoadedOntology;
  }

  private async activeQueries(ontologyId: string) {
    return this.prisma.dataAgentVerifiedQuery.findMany({
      where: { ontologyId, status: 'active' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, question: true, sql: true },
    });
  }
}
