import { z } from 'zod';
import { JobProgressSchema } from '../../common/jobs/job-progress.responses';
import { component, dateTime } from '../../openapi/response-schema';
import { GradingRuleInfoSchema } from '../benchmarks.responses';

export const PublicPackLicenceSchema = component(
  'PublicPackLicence',
  z.object({
    name: z.string().describe('SPDX-style name, e.g. `CC-BY-SA-4.0`.'),
    url: z.string(),
    note: z.string().describe("What the publisher's pages say, including any conflict between them."),
  }),
);

export const PublicPackSourceSchema = component(
  'PublicPackSource',
  z.object({
    publisher: z.string(),
    homepage: z.string(),
    licence: PublicPackLicenceSchema,
    verifiedOn: z.string().describe('Date (YYYY-MM-DD) the location, licence, sizes and checksums were verified.'),
  }),
);

export const PublicPackSamplingSchema = component(
  'PublicPackSampling',
  z.object({
    defaultSize: z.number().describe('Default sample size; the administrator can choose all questions instead.'),
    strata: z.literal('difficulty').describe('What the sample is stratified by.'),
  }),
);

export const ExcludedQuestionSchema = component(
  'ExcludedQuestion',
  z.object({
    sourceId: z.string(),
    reason: z.string(),
  }).describe('A question the adapter left out, and why (e.g. a write task).'),
);

export const PublicPackSchema = component(
  'PublicPack',
  z.object({
    key: z.string(),
    version: z.number(),
    title: z.string(),
    description: z.string(),
    source: PublicPackSourceSchema,
    artifacts: z.array(z.object({
      id: z.string(),
      fileName: z.string(),
      description: z.string(),
      url: z.string(),
      host: z.string(),
      sizeBytes: z.number(),
      sha256: z.string().nullable(),
      checksum: z.object({
        known: z.boolean(),
        source: z.enum(['override', 'pinned']).nullable(),
        envVar: z.string(),
      }),
      downloaded: z.boolean(),
    })),
    downloadBytes: z.number(),
    suppliedFiles: z.array(z.object({
      present: z.boolean(),
      path: z.string(),
      id: z.string(),
      fileName: z.string(),
      description: z.string(),
      howToObtain: z.string().describe('How to obtain it, shown before install.'),
    })),
    folder: z.string(),
    gradingRule: GradingRuleInfoSchema,
    hints: z.object({
      available: z.boolean(),
      description: z.string(),
    }),
    sampling: PublicPackSamplingSchema.nullable(),
    expected: z.object({
      questions: z.number(),
      usableQuestions: z.number(),
      databases: z.number(),
      tables: z.number(),
    }),
    databaseName: z.string(),
    blockers: z.array(z.string()),
    state: z.string().describe('`not_installed`, `installing`, `uninstalling`, `ready` or `failed`.'),
    progress: JobProgressSchema.nullable().describe('The steps of the latest install or uninstall; null when none was recorded.'),
    install: z.object({
      status: z.string(),
      suiteVersion: z.string(),
      databaseName: z.string().nullable(),
      connectionId: z.string().nullable(),
      dataFingerprint: z.string().nullable(),
      errorMessage: z.string().nullable(),
      adminSql: z.string().nullable(),
      installedAt: dateTime().nullable(),
      generatedStatus: z.string(),
    }).nullable(),
    installed: z.object({
      questions: z.number(),
      sourceQuestions: z.number(),
      sampleSize: z.number().nullable(),
      excluded: z.number(),
      excludedQuestions: z.array(ExcludedQuestionSchema),
      tables: z.number(),
      rows: z.number(),
      files: z.array(z.object({
        id: z.string(),
        fileName: z.string(),
        sha256: z.string(),
        checksum: z.enum(['override', 'pinned', 'supplied']),
      })),
    }).nullable(),
  }),
);

export const PublicPackInstallStartedSchema = component(
  'PublicPackInstallStarted',
  z.object({
    key: z.string(),
    status: z.string(),
    started: z.boolean().describe('False when the pack was already installed: nothing was started.'),
    sampleSize: z.number().nullable().optional().describe('Absent when nothing was started.'),
    progress: JobProgressSchema.nullable().describe('The steps of the latest install or uninstall; null when none was recorded.'),
  }),
);

export const PublicPackUninstallStartedSchema = component(
  'PublicPackUninstallStarted',
  z.object({
    key: z.string(),
    status: z.string(),
    started: z.boolean(),
    deleteFiles: z.boolean().describe('Whether the downloaded files are deleted too.'),
    progress: JobProgressSchema.nullable(),
  }),
);
